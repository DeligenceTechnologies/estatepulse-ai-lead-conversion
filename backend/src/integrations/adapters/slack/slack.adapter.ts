import { Injectable, Logger } from '@nestjs/common';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { NangoError } from '../../nango/nango.service';
import {
  ConnectionRefused,
  type AccountIdentity,
  type AdapterContext,
  type AdapterSetup,
  type IntegrationAdapter,
  type SetupResource,
  type SetupState,
} from '../adapter.interface';
import {
  SLACK_ALERTS,
  SLACK_ALERT_KINDS,
  channelAssistantOn,
  describeAlertSettings,
  isSlackChannelId,
  readAlertSettings,
  type SlackAlertKind,
  type SlackChannelRef,
} from './slack-alert-settings';
import { slackGet, type SlackResponse } from './slack-api';
import { SLACK_PROVIDER } from './slack.constants';

export { SLACK_PROVIDER } from './slack.constants';

/**
 * The bot scopes RealtyVA asks for. Must equal `oauth_config.scopes.bot` in
 * docs/slack/slack-app-manifest.dev.yaml: Slack shows these on the consent screen.
 */
export const SLACK_BOT_SCOPES = [
  'app_mentions:read',
  'assistant:write',
  'channels:read',
  'chat:write',
  'chat:write.public',
  'groups:read',
  'im:history',
  'im:write',
  'users:read',
  'users:read.email',
] as const;

/** https://docs.slack.dev/reference/methods/auth.test (called with the bot token). */
interface AuthTest extends SlackResponse {
  url?: string;
  team?: string;
  team_id?: string;
  /** The bot's own user id. */
  user_id?: string;
  bot_id?: string;
  is_enterprise_install?: boolean;
}

/** https://docs.slack.dev/reference/methods/conversations.list */
interface ConversationsList extends SlackResponse {
  channels?: { id: string; name?: string; is_private?: boolean; is_member?: boolean; is_archived?: boolean }[];
  response_metadata?: { next_cursor?: string };
}

/** conversations.list pages read for the channel picker: 5 × 200 channels. */
const CHANNEL_PAGES = 5;
const CHANNEL_PAGE_SIZE = 200;

/**
 * Slack as the office's team chat, connected through Nango.
 *
 * Nango runs Slack's OAuth consent and keeps the bot token; RealtyVA never
 * stores it and calls Slack only through Nango's proxy. The workspace's team
 * id is kept as `externalAccountId`: Slack's events (sent straight to
 * /webhooks/slack/events, not through Nango) carry it, and it is how an event
 * finds its office. So a workspace belongs to one office, and an office has one
 * workspace; anything else is refused at connect time.
 */
@Injectable()
export class SlackAdapter implements IntegrationAdapter {
  private readonly logger = new Logger(SlackAdapter.name);

  readonly provider = SLACK_PROVIDER;
  readonly displayName = 'Slack';
  readonly description = 'Lead alerts in your Slack channels, and a direct-message chat with the RealtyVA assistant.';
  readonly features = [
    'Connect your office Slack workspace with Slack sign-in',
    'Lead alerts posted to the channels you choose: replies, hot leads, meetings, missed transfers',
    'Agents get alerts about their own leads as a direct message',
    'A daily summary in the channel of your choice',
    'Agents chat with the RealtyVA assistant in a Slack direct message, with Approve and Cancel buttons',
    'The Slack access token is stored encrypted and is never shown',
  ];
  readonly capabilities = ['messaging'] as const;
  readonly fallbackCategories = ['communication'];
  readonly requiredScopes = SLACK_BOT_SCOPES;
  readonly leadSourceProvider = null;

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Which alert goes to which channel, and whether agents get their own alerts
   * as DMs. Not required to connect, but nothing is posted to a channel until
   * the owner picks one, so the row asks for it.
   */
  readonly setup: AdapterSetup = {
    resourceKinds: ['channels', 'alerts'],

    state: (settings): SetupState => {
      const alerts = readAlertSettings(settings);
      if (!alerts.saved) return { complete: false, missing: 'Choose which Slack channels get RealtyVA alerts.', summary: null };
      return { complete: true, missing: null, summary: `${describeAlertSettings(alerts)}${channelAssistantOn(settings) ? ' · assistant in channels' : ''}` };
    },

    listResources: async (ctx, kind): Promise<SetupResource[]> => {
      if (kind === 'alerts') {
        return SLACK_ALERTS.map((a) => ({ id: a.kind, name: a.label, detail: { description: a.description, dm: a.dm } }));
      }
      if (kind !== 'channels') throw new AppError('VALIDATION_ERROR', `Slack has no "${kind}" to list.`);
      return (await this.channels(ctx)).map((c) => ({ id: c.id, name: c.name, detail: { private: c.private } }));
    },

    /**
     * Two screens save here: the alerts screen ({ channels, dmAgents }) and the card's
     * "assistant in channels" switch ({ channelAssistant }). Each changes only its own part.
     */
    saveSettings: async (ctx, input) => {
      const out: Record<string, unknown> = { ...ctx.settings };
      if ('channels' in input || 'dmAgents' in input) out.alerts = await this.alertSettings(ctx, input);
      if ('channelAssistant' in input) {
        if (typeof input.channelAssistant !== 'boolean') throw new AppError('VALIDATION_ERROR', 'Turn the assistant in channels on or off.');
        out.channelAssistant = { on: input.channelAssistant, by: ctx.actorId, at: new Date().toISOString() };
      }
      return out;
    },
  };

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    let auth: AuthTest;
    try {
      auth = await slackGet<AuthTest>(ctx.client, 'auth.test');
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') throw error;
      // Without the team id no Slack event could reach this office: refuse rather than link it unnamed.
      this.logger.warn(`Could not read the Slack workspace: ${(error as Error).message}`);
      throw new ConnectionRefused('SLACK_UNREACHABLE', 'Could not reach Slack to confirm the workspace. Try connecting again.');
    }

    const teamId = auth.team_id?.trim();
    if (auth.is_enterprise_install || !teamId) {
      throw new ConnectionRefused(
        'SLACK_ENTERPRISE_UNSUPPORTED',
        'Organization-wide Enterprise Grid installs are not supported yet. Add RealtyVA to a single Slack workspace.',
      );
    }
    await this.assertAvailable(ctx, teamId);

    return {
      accountName: auth.team?.trim() || `Slack workspace ${teamId}`,
      accountEmail: null,
      externalAccountId: teamId,
      metadata: { teamId, teamUrl: auth.url ?? null, botUserId: auth.user_id ?? null, botId: auth.bot_id ?? null },
    };
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      await slackGet<AuthTest>(ctx.client, 'auth.test');
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  /** The alerts screen's choice, checked against the channels Slack lists now. */
  private async alertSettings(ctx: AdapterContext, input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const requested = isRecord(input.channels) ? input.channels : {};
    const unknown = Object.keys(requested).find((k) => !(SLACK_ALERT_KINDS as readonly string[]).includes(k));
    if (unknown) throw new AppError('VALIDATION_ERROR', `Unknown Slack alert "${unknown.slice(0, 40)}".`);

    const wanted = Object.entries(requested).filter(([, id]) => id !== null && id !== undefined && id !== '');
    const channels: Partial<Record<SlackAlertKind, SlackChannelRef>> = {};
    if (wanted.length) {
      // Only channels the bot can post to: public ones, and private ones it was invited to.
      const available = new Map((await this.channels(ctx)).map((c) => [c.id, c]));
      for (const [kind, id] of wanted) {
        if (!isSlackChannelId(id)) throw new AppError('VALIDATION_ERROR', 'Choose a Slack channel from the list.');
        const channel = available.get(id);
        if (!channel) {
          throw new AppError('VALIDATION_ERROR', 'That Slack channel is gone or private. For a private channel, invite RealtyVA to it first, then refresh the list.');
        }
        channels[kind as SlackAlertKind] = { id: channel.id, name: channel.name };
      }
    }
    return { channels, dmAgents: input.dmAgents !== false };
  }

  /**
   * Channels the bot can post to, sorted by name: every public channel
   * (chat:write.public) and the private ones it was invited to (Slack lists
   * only those). Archived channels are left out.
   */
  private async channels(ctx: AdapterContext): Promise<{ id: string; name: string; private: boolean }[]> {
    const out: { id: string; name: string; private: boolean }[] = [];
    let cursor = '';
    for (let page = 0; page < CHANNEL_PAGES; page += 1) {
      const res = await slackGet<ConversationsList>(ctx.client, 'conversations.list', {
        types: 'public_channel,private_channel',
        exclude_archived: 'true',
        limit: CHANNEL_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      });
      for (const c of res.channels ?? []) {
        if (!c.id || c.is_archived || (c.is_private && !c.is_member)) continue;
        out.push({ id: c.id, name: c.name ?? c.id, private: Boolean(c.is_private) });
      }
      cursor = res.response_metadata?.next_cursor?.trim() ?? '';
      if (!cursor) break;
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * One workspace per office, one office per workspace. Rows of this same
   * Nango connection (a reconnect) and closed ones do not count.
   */
  private async assertAvailable(ctx: AdapterContext, teamId: string): Promise<void> {
    const others = await this.prisma.integrationConnection.findMany({
      where: {
        provider: SLACK_PROVIDER,
        status: { not: 'disconnected' },
        nangoConnectionId: { not: ctx.client.nangoConnectionId },
        OR: [{ externalAccountId: teamId }, { orgId: ctx.orgId }],
      },
      select: { orgId: true, externalAccountId: true, accountName: true },
    });

    if (others.some((o) => o.externalAccountId === teamId && o.orgId !== ctx.orgId)) {
      throw new ConnectionRefused(
        'SLACK_WORKSPACE_IN_USE',
        'This Slack workspace is already connected to another RealtyVA office. A workspace can belong to one office only.',
      );
    }
    if (others.some((o) => o.externalAccountId === teamId)) {
      throw new ConnectionRefused('SLACK_WORKSPACE_ALREADY_CONNECTED', 'This Slack workspace is already connected. Use Reconnect on it instead of connecting it again.');
    }
    const current = others.find((o) => o.orgId === ctx.orgId);
    if (current) {
      const name = current.accountName ? ` (${current.accountName})` : '';
      throw new ConnectionRefused('SLACK_ONE_WORKSPACE', `Your office already has a Slack workspace connected${name}. Disconnect it first to connect another one.`);
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
