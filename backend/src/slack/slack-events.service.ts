import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IntegrationConnection } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { verifySlackSignature } from '@/common/utils/crypto';
import { ProviderClient } from '@/integrations/adapters/provider-client';
import { slackPost } from '@/integrations/adapters/slack/slack-api';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.adapter';
import { ConnectionsService } from '@/integrations/connections/connections.service';
import { NangoError, NangoService } from '@/integrations/nango/nango.service';

/** How long an event id is remembered, so a redelivered event is handled once. */
const EVENT_DEDUPE_TTL_SECONDS = 60 * 60;

/** A person who sends several DMs in a row gets the "coming soon" note once in this window. */
const DM_NOTE_COOLDOWN_SECONDS = 10 * 60;

const UNINSTALLED_REASON = 'The RealtyVA app was removed from this Slack workspace. Reconnect to add it back.';
const REAUTH_REASON = 'Slack stopped accepting RealtyVA’s access. Reconnect to continue.';

/** Slack's outer envelope for the Events API (https://docs.slack.dev/apis/events-api). */
export interface SlackEnvelope {
  type?: string;
  challenge?: string;
  team_id?: string;
  api_app_id?: string;
  event_id?: string;
  event?: SlackEvent;
}

interface SlackEvent {
  type?: string;
  subtype?: string;
  user?: string;
  bot_id?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  tokens?: { oauth?: string[]; bot?: string[] };
}

export type SlackVerdict = 'ok' | 'invalid_signature' | 'not_configured';

/**
 * Slack's Events API and interactivity, received straight from Slack (not
 * through Nango: free self-hosted Nango does not forward webhooks, and Slack
 * must be answered within 3 seconds). Every request is checked against the
 * app's signing secret before anything in it is read. The office is found by
 * the workspace's team id, which the Slack adapter stored at connect time.
 *
 * Phase 1 handles: the app being removed from a workspace (the connection is
 * parked as "reconnect"), @mentions in channels (the bot answers only in
 * direct messages, so it says so privately), and direct messages, which get a
 * "coming soon" note until the assistant answers them in Phase 3.
 */
@Injectable()
export class SlackEventsService {
  private readonly logger = new Logger('SlackEvents');
  private readonly signingSecret: string | null;
  private readonly appUrl: string | null;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
    private readonly connections: ConnectionsService,
  ) {
    this.signingSecret = config.get<string>('SLACK_SIGNING_SECRET')?.trim() || null;
    this.appUrl = config.get<string>('APP_URL')?.replace(/\/+$/, '') || null;
  }

  verify(rawBody: Buffer | undefined, headers: Record<string, unknown>): SlackVerdict {
    if (!this.signingSecret) return 'not_configured';
    const ok = verifySlackSignature({
      signingSecret: this.signingSecret,
      signature: header(headers, 'x-slack-signature'),
      timestamp: header(headers, 'x-slack-request-timestamp'),
      rawBody,
    });
    return ok ? 'ok' : 'invalid_signature';
  }

  /** Runs after Slack was already answered: never throws. */
  async handleEvent(envelope: SlackEnvelope): Promise<void> {
    const { event, event_id: eventId, team_id: teamId } = envelope;
    if (envelope.type !== 'event_callback' || !event || !eventId || !teamId) return;
    if (!(await this.once(`slack-event:${eventId.slice(0, 64)}`, EVENT_DEDUPE_TTL_SECONDS))) return;

    try {
      switch (event.type) {
        case 'app_uninstalled':
          await this.accessLost(teamId, UNINSTALLED_REASON);
          return;
        case 'tokens_revoked':
          // Only the bot token matters: RealtyVA never uses a user token.
          if (event.tokens?.bot?.length) await this.accessLost(teamId, UNINSTALLED_REASON);
          return;
        case 'app_mention':
          await this.onMention(teamId, event);
          return;
        case 'message':
          if (event.channel_type === 'im') await this.onDirectMessage(teamId, event);
          return;
        default:
          return;
      }
    } catch (error) {
      this.logger.error(`Slack ${event.type} event ${eventId} failed: ${(error as Error).message}`);
    }
  }

  /** Button clicks and dialogs. Nothing sends them yet (approval buttons come in Phase 3). */
  async handleInteraction(payload: unknown): Promise<void> {
    if (typeof payload !== 'string' || !payload) return;
    try {
      const parsed = JSON.parse(payload) as { type?: string };
      this.logger.debug(`Ignored a Slack ${parsed.type ?? 'unknown'} interaction`);
    } catch {
      this.logger.warn('Ignored a Slack interaction whose payload is not JSON');
    }
  }

  /**
   * The bot answers only in direct messages, so office data is never posted
   * where people without access could read it. A mention gets a private reply
   * (visible only to the person who mentioned it) saying so.
   */
  private async onMention(teamId: string, event: SlackEvent): Promise<void> {
    if (event.bot_id || event.subtype || !event.user || !event.channel) return;
    const row = await this.connectionFor(teamId);
    if (!row) return;
    await this.post(row, 'chat.postEphemeral', {
      channel: event.channel,
      user: event.user,
      ...(event.thread_ts ? { thread_ts: event.thread_ts } : {}),
      text: 'I only chat in direct messages, so your office’s lead details stay private. Find RealtyVA under Apps in the sidebar and send me a message there.',
    });
  }

  /**
   * Until the assistant answers in Slack (Phase 3), a direct message gets a
   * short note so the bot does not look broken. The bot's own messages and
   * edits are skipped, so it never answers itself.
   */
  private async onDirectMessage(teamId: string, event: SlackEvent): Promise<void> {
    if (event.bot_id || event.subtype || !event.user || !event.channel) return;
    const row = await this.connectionFor(teamId);
    if (!row) return;
    if (!(await this.once(`slack-dm-note:${teamId}:${event.user}`, DM_NOTE_COOLDOWN_SECONDS))) return;
    const where = this.appUrl ? `on your <${this.appUrl}/|RealtyVA home page>` : 'on your RealtyVA home page';
    await this.post(row, 'chat.postMessage', {
      channel: event.channel,
      ...(event.thread_ts ? { thread_ts: event.thread_ts } : {}),
      text: `Hi! Chatting with me here in Slack is coming soon. Until then, you can ask the RealtyVA assistant ${where}.`,
    });
  }

  /** Posts as the bot. A token Slack no longer accepts parks the connection as "reconnect". */
  private async post(row: IntegrationConnection, method: string, body: Record<string, unknown>): Promise<void> {
    const client = new ProviderClient(this.nango, row.providerConfigKey, row.nangoConnectionId);
    try {
      await slackPost(client, method, body, { retries: 0 });
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') {
        await this.connections.markReauthRequired(row.nangoConnectionId, REAUTH_REASON);
        return;
      }
      throw error;
    }
  }

  /** The app is gone from the workspace: every office row for it shows "reconnect". */
  private async accessLost(teamId: string, reason: string): Promise<void> {
    const rows = await this.prisma.integrationConnection.findMany({
      where: { provider: SLACK_PROVIDER, externalAccountId: teamId, status: { in: ['connected', 'error'] } },
      select: { nangoConnectionId: true },
    });
    for (const row of rows) await this.connections.markReauthRequired(row.nangoConnectionId, reason);
    if (rows.length) this.logger.log(`Slack workspace ${teamId}: access lost on ${rows.length} connection(s)`);
  }

  /** The office's working Slack connection for a workspace, if any. */
  private connectionFor(teamId: string): Promise<IntegrationConnection | null> {
    return this.prisma.integrationConnection.findFirst({
      where: { provider: SLACK_PROVIDER, externalAccountId: teamId, status: 'connected' },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** True the first time `key` is seen within `ttlSeconds`. If Redis is down the answer is true. */
  private async once(key: string, ttlSeconds: number): Promise<boolean> {
    try {
      return (await this.redis.client.set(key, '1', 'EX', ttlSeconds, 'NX')) === 'OK';
    } catch (error) {
      this.logger.warn(`Could not check Redis key ${key}: ${(error as Error).message}`);
      return true;
    }
  }
}

function header(headers: Record<string, unknown>, name: string): string | undefined {
  const v = headers[name];
  return typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : undefined;
}
