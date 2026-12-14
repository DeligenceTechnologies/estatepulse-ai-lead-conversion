import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError, type Job } from 'bullmq';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import type { NangoEnv } from '@/common/utils/interface';
import { ProviderClient } from '@/integrations/adapters/provider-client';
import { slackGet, slackPost, type SlackResponse } from '@/integrations/adapters/slack/slack-api';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.constants';
import { ConnectionsService } from '@/integrations/connections/connections.service';
import { NangoError, NangoService } from '@/integrations/nango/nango.service';
import { SLACK_QUEUE, SlackJob } from '@/queue/queue.constants';
import type { SlackPostJobData } from '@/queue/slack/slack.types';

/** An agent's Slack user id is looked up by email once a day; "no such user" is re-checked after an hour. */
const USER_TTL_SECONDS = 24 * 60 * 60;
const NO_USER_TTL_SECONDS = 60 * 60;
const NO_USER = '-';

interface LookupByEmail extends SlackResponse {
  user?: { id?: string; deleted?: boolean; is_bot?: boolean };
}

/**
 * Posts queued Slack alerts as the office's bot, through Nango's proxy. An
 * agent's DM goes to the Slack account they linked; without a link, to the
 * member with their RealtyVA email (users.lookupByEmail); an agent not in the
 * workspace is skipped. Slack's limit is about one message a second
 * per channel, so posting is paced, and a rate-limit answer retries later.
 */
@Processor(SLACK_QUEUE, { autorun: false, limiter: { max: 5, duration: 1_000 } })
export class SlackPostWorker extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(SlackPostWorker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
    private readonly connections: ConnectionsService,
    private readonly redis: RedisService,
    private readonly config: ConfigService<NangoEnv, true>,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    if (!this.config.get('SLACK_WORKER_ENABLED', { infer: true })) {
      this.logger.log('Slack worker is off on this instance (SLACK_WORKER_ENABLED=false)');
      return;
    }
    this.worker.concurrency = 2;
    void this.worker.run().catch((error) => this.logger.error(`Slack worker stopped: ${(error as Error).message}`));
    this.logger.log('Slack worker started');
  }

  async process(job: Job<SlackPostJobData>): Promise<'posted' | 'skipped'> {
    if (job.name !== SlackJob.Post) throw new UnrecoverableError(`Unknown Slack job "${job.name}"`);
    const { orgId, connectionId, to, text, blocks } = job.data;

    const row = await this.prisma.integrationConnection.findFirst({
      where: { id: connectionId, orgId, provider: SLACK_PROVIDER },
      select: { status: true, providerConfigKey: true, nangoConnectionId: true, externalAccountId: true },
    });
    // Disconnected or waiting for a reconnect since it was queued: nothing to post with.
    if (!row || row.status !== 'connected') return 'skipped';
    const client = new ProviderClient(this.nango, row.providerConfigKey, row.nangoConnectionId);

    try {
      const channel = 'channel' in to ? to.channel : await this.agentDm(client, orgId, row.externalAccountId, to);
      if (!channel) return 'skipped';
      const thread = 'channel' in to && to.threadTs ? { thread_ts: to.threadTs } : {};
      // Never retried by Nango: a lost answer would post the alert twice.
      if ('channel' in to && to.ephemeralTo) {
        await slackPost(client, 'chat.postEphemeral', { channel, user: to.ephemeralTo, text, ...(blocks ? { blocks } : {}), ...thread }, { retries: 0 });
      } else {
        await slackPost(client, 'chat.postMessage', { channel, text, ...(blocks ? { blocks } : {}), ...thread, unfurl_links: false, unfurl_media: false }, { retries: 0 });
      }
      return 'posted';
    } catch (error) {
      if (!(error instanceof NangoError)) throw error;
      if (error.kind === 'REAUTH') {
        await this.connections.markReauthRequired(row.nangoConnectionId, 'Slack stopped accepting RealtyVA’s access. Reconnect to continue.');
        throw new UnrecoverableError(error.message);
      }
      // Slack said no (channel gone or archived, bot removed from it): a retry gets the same answer.
      if (error.kind === 'REJECTED') throw new UnrecoverableError(error.message);
      // Rate limited, or Slack or Nango unreachable: the queue retries with a growing pause.
      throw error;
    }
  }

  /**
   * Where an agent's own alert goes: the Slack account they linked (whatever its email), else the
   * workspace member with their RealtyVA email, for agents who have not linked one yet.
   */
  private async agentDm(client: ProviderClient, orgId: string, teamId: string | null, to: { userId: string; email: string }): Promise<string | null> {
    if (!teamId) return null;
    const link = await this.prisma.slackUserLink.findFirst({ where: { orgId, userId: to.userId, teamId }, select: { slackUserId: true } });
    if (link) return link.slackUserId;
    return this.slackUserId(client, teamId, to.email);
  }

  /** The agent's Slack user id in this workspace, or null when no member has that email. */
  private async slackUserId(client: ProviderClient, teamId: string, email: string): Promise<string | null> {
    const key = `slack-user:${teamId}:${sha256Hex(email.trim().toLowerCase()).slice(0, 32)}`;
    const cached = await this.redis.client.get(key).catch(() => null);
    if (cached) return cached === NO_USER ? null : cached;

    let id: string | null = null;
    try {
      const res = await slackGet<LookupByEmail>(client, 'users.lookupByEmail', { email: email.trim() });
      id = res.user?.id && !res.user.deleted && !res.user.is_bot ? res.user.id : null;
    } catch (error) {
      if (!(error instanceof NangoError && error.kind === 'REJECTED' && error.detail === 'users_not_found')) throw error;
    }
    await this.redis.client.set(key, id ?? NO_USER, 'EX', id ? USER_TTL_SECONDS : NO_USER_TTL_SECONDS).catch(() => undefined);
    return id;
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<SlackPostJobData>, result: 'posted' | 'skipped'): void {
    const where = 'channel' in job.data.to ? `channel ${job.data.to.channel}` : `agent ${job.data.to.userId}`;
    if (result === 'posted') this.logger.log(`Posted ${job.data.kind} Slack alert to ${where} (job ${job.id})`);
    else this.logger.debug(`Skipped ${job.data.kind} Slack alert to ${where} (job ${job.id})`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<SlackPostJobData> | undefined, error: Error): void {
    if (!job) return;
    const final = error instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    const message = `${job.data.kind} Slack alert (job ${job.id}) failed on attempt ${job.attemptsMade}: ${error.message}`;
    if (final) this.logger.error(`${message}; giving up`);
    else this.logger.warn(`${message}; will retry`);
  }

  @OnWorkerEvent('error')
  onError(error: Error): void {
    this.logger.error(`Slack worker error: ${error.message}`);
  }
}
