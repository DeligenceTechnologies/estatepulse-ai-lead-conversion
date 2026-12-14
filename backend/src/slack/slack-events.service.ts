import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IntegrationConnection } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { verifySlackSignature } from '@/common/utils/crypto';
import { ProviderClient } from '@/integrations/adapters/provider-client';
import { slackPost } from '@/integrations/adapters/slack/slack-api';
import { channelAssistantOn } from '@/integrations/adapters/slack/slack-alert-settings';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.adapter';
import { ConnectionsService } from '@/integrations/connections/connections.service';
import { NangoError, NangoService } from '@/integrations/nango/nango.service';
import { SlackAssistantService, type SlackBlockActions } from './assistant/slack-assistant.service';
import { SlackLinkService, type SlackUserChange } from './assistant/slack-link.service';

/** How long an event id is remembered, so a redelivered event is handled once. */
const EVENT_DEDUPE_TTL_SECONDS = 60 * 60;

const UNINSTALLED_REASON = 'The RealtyVA app was removed from this Slack workspace. Reconnect to add it back.';
const REAUTH_REASON = 'Slack stopped accepting RealtyVA’s access. Reconnect to continue.';

/** Slack's outer envelope for the Events API (https://docs.slack.dev/apis/events-api). */
export interface SlackEnvelope {
  type?: string;
  challenge?: string;
  team_id?: string;
  api_app_id?: string;
  event_id?: string;
  /** The event happened in a channel shared with another company (Slack Connect). */
  is_ext_shared_channel?: boolean;
  event?: SlackEvent;
}

interface SlackEvent {
  type?: string;
  subtype?: string;
  /** A Slack user id; in user_change, the whole user object. */
  user?: string | SlackUserChange;
  bot_id?: string;
  channel?: string;
  channel_type?: string;
  text?: string;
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
 * Handled here: the app being removed from a workspace (the connection is
 * parked as "reconnect"), a linked member changing or being deactivated in
 * Slack (user_change), and @mentions in channels (the bot answers only in
 * direct messages, so it says so privately). Direct messages and Approve/Cancel
 * clicks go to the assistant (SlackAssistantService).
 */
@Injectable()
export class SlackEventsService {
  private readonly logger = new Logger('SlackEvents');
  private readonly signingSecret: string | null;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
    private readonly connections: ConnectionsService,
    private readonly assistant: SlackAssistantService,
    private readonly links: SlackLinkService,
  ) {
    this.signingSecret = config.get<string>('SLACK_SIGNING_SECRET')?.trim() || null;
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
          await this.onMention(teamId, event, envelope.is_ext_shared_channel === true);
          return;
        case 'message':
          if (event.channel_type === 'im') await this.onDirectMessage(teamId, event);
          return;
        case 'user_change':
          // A linked member deactivated in Slack loses the link; a new email or name is only shown.
          if (event.user && typeof event.user === 'object') await this.links.onSlackUserChanged(teamId, event.user);
          return;
        default:
          return;
      }
    } catch (error) {
      this.logger.error(`Slack ${event.type} event ${eventId} failed: ${(error as Error).message}`);
    }
  }

  /** Button clicks. The assistant's Approve and Cancel buttons are handled; a link button needs nothing. Never throws. */
  async handleInteraction(payload: unknown): Promise<void> {
    if (typeof payload !== 'string' || !payload) return;
    let parsed: SlackBlockActions;
    try {
      parsed = JSON.parse(payload) as SlackBlockActions;
    } catch {
      this.logger.warn('Ignored a Slack interaction whose payload is not JSON');
      return;
    }
    if (parsed.type !== 'block_actions' || !parsed.team?.id) return;
    try {
      const row = await this.connectionFor(parsed.team.id);
      if (row) await this.assistant.onBlockActions(row, parsed);
    } catch (error) {
      this.logger.error(`Slack button click failed: ${(error as Error).message}`);
    }
  }

  /**
   * An @mention in a channel. With the office's "assistant in channels" switch on, the assistant
   * answers in a thread there. Off (the default), office data is never posted where people
   * without access could read it: the person gets a private note to message the bot directly.
   * A channel shared with another company (Slack Connect) gets that note even with the switch on:
   * people outside the office would read the answers.
   */
  private async onMention(teamId: string, event: SlackEvent, sharedWithOtherCompany: boolean): Promise<void> {
    if (event.bot_id || event.subtype || typeof event.user !== 'string' || !event.channel) return;
    const user = event.user;
    const row = await this.connectionFor(teamId);
    if (!row) return;
    if (channelAssistantOn(row.settings) && !sharedWithOtherCompany) {
      await this.assistant.onMention(row, teamId, { user, channel: event.channel, text: event.text, ts: event.ts, thread_ts: event.thread_ts });
      return;
    }
    await this.post(row, 'chat.postEphemeral', {
      channel: event.channel,
      user,
      ...(event.thread_ts ? { thread_ts: event.thread_ts } : {}),
      text: sharedWithOtherCompany
        ? 'This channel is shared with another company, so I don’t answer here: your office’s lead details stay private. Find RealtyVA under Apps in the sidebar and send me a message there.'
        : 'I only chat in direct messages, so your office’s lead details stay private. Find RealtyVA under Apps in the sidebar and send me a message there.',
    });
  }

  /** A DM to the bot: the assistant answers a linked member, and offers anyone else the link. */
  private async onDirectMessage(teamId: string, event: SlackEvent): Promise<void> {
    if (event.bot_id || event.subtype || typeof event.user !== 'string' || !event.channel) return;
    const row = await this.connectionFor(teamId);
    if (!row) return;
    await this.assistant.onDirectMessage(row, teamId, { user: event.user, channel: event.channel, text: event.text, ts: event.ts, thread_ts: event.thread_ts });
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
