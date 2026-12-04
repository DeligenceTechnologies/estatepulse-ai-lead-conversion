import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError, type Job } from 'bullmq';
import { AssistantOrchestrator } from '@/assistant/assistant-orchestrator.service';
import { AssistantService } from '@/assistant/assistant.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { TenantContext } from '@/common/prisma/tenant-context';
import { RedisService } from '@/common/service/redis.service';
import { ProviderClient } from '@/integrations/adapters/provider-client';
import { slackPost, type SlackResponse } from '@/integrations/adapters/slack/slack-api';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.constants';
import { NangoService } from '@/integrations/nango/nango.service';
import { SLACK_ASSISTANT_QUEUE, SlackAssistantJob } from '@/queue/queue.constants';
import { effectivePermissions } from '@/role/permissions';
import { context, decidedBlocks } from './slack-format';
import { SlackTurnSink } from './slack-turn.sink';

/** A Slack DM chat continues one assistant chat until it has been quiet this long; then a new chat starts. */
export const SLACK_CHAT_IDLE_SECONDS = 8 * 60 * 60;

/** Sent as the "screen" the user is on, so answers suit a Slack DM. */
export const SLACK_SCREEN = 'Slack direct message: keep answers short, use plain lists, no tables. The user cannot see the RealtyVA screen.';

/** What a card says once its click was handled, by the action's status after it. */
const DECIDED_NOTE: Record<string, string> = {
  executed: '✅ Approved',
  executing: '✅ Approved, running',
  rejected: '✖️ Canceled',
  expired: '⌛ Expired: nothing was changed',
  failed: '⚠️ Approved, but it did not go through',
  proposed: '⏳ Still waiting',
  none: '⚠️ Not done',
};

export interface SlackTurnJobData {
  orgId: string;
  /** The office's Slack IntegrationConnection row. */
  connectionId: string;
  teamId: string;
  /** The linked RealtyVA user. */
  userId: string;
  slackUserId: string;
  /** The DM channel. */
  channel: string;
  /** Message: what they wrote, and the Slack thread it was in, if any. */
  text?: string;
  threadTs?: string;
  /** Decide: the card's action, the click, and the message holding the card. */
  actionId?: string;
  decision?: 'confirm' | 'reject';
  cardTs?: string;
  cardBlocks?: Record<string, unknown>[];
}

interface Posted extends SlackResponse {
  ts?: string;
}

/**
 * Runs the assistant for a linked agent's Slack DM, exactly as the app runs it (same tools,
 * permissions, limits, budget and approvals), and answers in the DM: a "Working on it" message
 * first, updated with the answer when the turn ends. An Approve or Cancel click runs decide().
 * Never retried: a turn may already have done things, and the person can simply ask again.
 */
@Processor(SLACK_ASSISTANT_QUEUE, { autorun: false })
export class SlackTurnWorker extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(SlackTurnWorker.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
    private readonly redis: RedisService,
    private readonly assistant: AssistantService,
    private readonly orchestrator: AssistantOrchestrator,
    private readonly config: ConfigService,
  ) {
    super();
    this.appUrl = this.config.get<string>('APP_URL')?.replace(/\/+$/, '') || undefined;
  }

  onApplicationBootstrap(): void {
    if (this.config.get<boolean>('SLACK_WORKER_ENABLED') === false) {
      this.logger.log('Slack assistant worker is off on this instance (SLACK_WORKER_ENABLED=false)');
      return;
    }
    this.worker.concurrency = 4;
    void this.worker.run().catch((error) => this.logger.error(`Slack assistant worker stopped: ${(error as Error).message}`));
    this.logger.log('Slack assistant worker started');
  }

  async process(job: Job<SlackTurnJobData>): Promise<void> {
    const d = job.data;
    const row = await this.prisma.integrationConnection.findFirst({
      where: { id: d.connectionId, orgId: d.orgId, provider: SLACK_PROVIDER, status: 'connected', externalAccountId: d.teamId },
      select: { providerConfigKey: true, nangoConnectionId: true },
    });
    if (!row) return;
    const client = new ProviderClient(this.nango, row.providerConfigKey, row.nangoConnectionId);
    const post = async (text: string, blocks?: Record<string, unknown>[]) =>
      (await slackPost<Posted>(client, 'chat.postMessage', { channel: d.channel, text, ...(blocks ? { blocks } : {}), ...(d.threadTs ? { thread_ts: d.threadTs } : {}) }, { retries: 0 })).ts;

    const auth = await this.authFor(d.orgId, d.userId);
    const refusal = auth ? await this.refusal(auth) : 'Your RealtyVA account is not active, so I can’t answer here.';
    if (refusal) {
      if (job.name === SlackAssistantJob.Decide) await this.markCard(client, d, `⚠️ ${refusal}`);
      await post(refusal);
      return;
    }

    if (job.name === SlackAssistantJob.Decide) {
      // The buttons go at once, so a second click has nothing to press.
      await this.markCard(client, d, d.decision === 'confirm' ? '⏳ Approving…' : '✖️ Canceled');
    } else if (job.name !== SlackAssistantJob.Message) {
      throw new UnrecoverableError(`Unknown Slack assistant job "${job.name}"`);
    }

    const ts = await post('Working on it…', [context('_Working on it…_')]);
    if (!ts) return;
    const update = async (text: string, blocks: Record<string, unknown>[]) => {
      await slackPost(client, 'chat.update', { channel: d.channel, ts, text, blocks }, { retries: 0 });
    };
    const chatKey = `slack-chat:${d.teamId}:${d.slackUserId}`;
    const threadId = await this.redis.client.get(chatKey).catch(() => null);
    const sink = new SlackTurnSink(update, this.appUrl, threadId);

    await TenantContext.run(d.orgId, async () => {
      try {
        if (job.name === SlackAssistantJob.Decide) {
          await this.assistant.decide(auth!, d.actionId!, d.decision!, sink);
        } else {
          await this.message(auth!, d.text!, threadId, sink);
        }
      } catch (error) {
        sink.fail(this.orchestrator.describe(error).message);
      }
    });

    if (sink.threadId) await this.redis.client.set(chatKey, sink.threadId, 'EX', SLACK_CHAT_IDLE_SECONDS).catch(() => undefined);
    if (job.name === SlackAssistantJob.Decide) await this.markCard(client, d, DECIDED_NOTE[sink.statusOf(d.actionId!) ?? 'none']);
    await sink.finish();
  }

  /** A message in the current Slack chat; a chat that was deleted in the app or is full starts a new one. */
  private async message(auth: AuthContext, text: string, threadId: string | null, sink: SlackTurnSink): Promise<void> {
    try {
      await this.assistant.send(auth, { text, threadId: threadId ?? undefined, screen: SLACK_SCREEN }, sink);
    } catch (error) {
      const stale = threadId && error instanceof AppError && (error.code === 'NOT_FOUND' || error.code === 'ASSISTANT_THREAD_FULL');
      if (!stale) throw error;
      sink.threadId = null;
      await this.assistant.send(auth, { text, screen: SLACK_SCREEN }, sink);
    }
  }

  /** Why this person cannot use the assistant here, in their words; null when they can. */
  private async refusal(auth: AuthContext): Promise<string | null> {
    const status = await TenantContext.run(auth.organizationId, () => this.assistant.status(auth));
    if (!status.allowed) return 'Your role in RealtyVA doesn’t include the assistant. An admin can give it to you in Roles.';
    if (!status.included) return 'Ask RealtyVA isn’t part of your office’s plan.';
    if (!status.enabled) return 'Your office has turned the assistant off. An owner can turn it on in Settings > Ask RealtyVA.';
    return null;
  }

  /** The user as a signed-in request would see them now; null once they are inactive or gone. */
  private async authFor(orgId: string, userId: string): Promise<AuthContext | null> {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, orgId, status: 'active', organization: { status: 'active' } },
      select: { roles: { select: { role: { select: { id: true, isSystem: true, permissions: true } } } } },
    });
    if (!user) return null;
    const roles = user.roles.map(({ role }) => role);
    return { userId, organizationId: orgId, sessionId: 'slack', roleIds: roles.map((r) => r.id), permissions: effectivePermissions(roles) };
  }

  /** Replaces the card's buttons with what happened to it. */
  private async markCard(client: ProviderClient, d: SlackTurnJobData, note: string): Promise<void> {
    if (!d.cardTs || !d.cardBlocks || !d.actionId) return;
    await slackPost(client, 'chat.update', { channel: d.channel, ts: d.cardTs, text: note, blocks: decidedBlocks(d.cardBlocks, d.actionId, note) }, { retries: 0 }).catch(
      (error) => this.logger.warn(`Could not update a Slack card: ${(error as Error).message}`),
    );
  }
}
