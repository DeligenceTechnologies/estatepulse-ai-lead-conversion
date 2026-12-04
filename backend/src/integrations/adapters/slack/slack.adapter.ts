import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';
import { NangoError } from '../../nango/nango.service';
import { ConnectionRefused, type AccountIdentity, type AdapterContext, type IntegrationAdapter } from '../adapter.interface';
import { slackGet, type SlackResponse } from './slack-api';

/** Nango's catalog name for Slack (OAuth 2, bot token). */
export const SLACK_PROVIDER = 'slack';

/**
 * The bot scopes RealtyVA asks for. Must equal `oauth_config.scopes.bot` in
 * docs/slack/slack-app-manifest.dev.yaml: Slack shows these on the consent screen.
 */
export const SLACK_BOT_SCOPES = [
  'app_mentions:read',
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
    'Coming next: lead alerts posted to the channels you choose',
    'Coming next: agents chat with the RealtyVA assistant in a Slack direct message',
    'The bot token is kept by Nango, never stored by RealtyVA',
  ];
  readonly capabilities = ['messaging'] as const;
  readonly fallbackCategories = ['communication'];
  readonly requiredScopes = SLACK_BOT_SCOPES;
  readonly leadSourceProvider = null;

  constructor(private readonly prisma: PrismaService) {}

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
