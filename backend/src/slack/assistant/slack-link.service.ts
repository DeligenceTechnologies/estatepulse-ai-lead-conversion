import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import { ProviderClient } from '@/integrations/adapters/provider-client';
import { slackGet, type SlackResponse } from '@/integrations/adapters/slack/slack-api';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.constants';
import { NangoService } from '@/integrations/nango/nango.service';
import { fullName } from '@/lead/lead-scope';
import { SlackQueue } from '@/queue/slack/slack.queue';

/** How long the link the bot sends stays valid. */
const LINK_TTL_SECONDS = 30 * 60;

interface LinkOffer {
  orgId: string;
  connectionId: string;
  teamId: string;
  slackUserId: string;
}

interface UsersInfo extends SlackResponse {
  user?: { deleted?: boolean; is_bot?: boolean; profile?: { email?: string } };
}

/**
 * Links a Slack member to their RealtyVA account, so the assistant answers them in a DM as that
 * user. The bot sends a one-time link (30 minutes) in the DM; it works only for someone signed in
 * to the office that owns the workspace, and only when the Slack account's email is their RealtyVA
 * sign-in email. So a link forwarded to a colleague cannot hand them someone else's assistant.
 */
@Injectable()
export class SlackLinkService {
  private readonly logger = new Logger(SlackLinkService.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly nango: NangoService,
    private readonly queue: SlackQueue,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.replace(/\/+$/, '') || undefined;
  }

  /** The RealtyVA user behind a Slack member of this office's workspace, while they are active. */
  async userFor(orgId: string, teamId: string, slackUserId: string): Promise<string | null> {
    const link = await this.prisma.slackUserLink.findFirst({
      where: { orgId, teamId, slackUserId, user: { orgId, status: 'active' } },
      select: { userId: true },
    });
    return link?.userId ?? null;
  }

  /** A one-time page link for the member to click while signed in; null when the app's address is unknown. */
  async offer(offer: LinkOffer): Promise<string | null> {
    if (!this.appUrl) return null;
    const token = randomBytes(24).toString('base64url');
    await this.redis.client.set(key(token), JSON.stringify(offer), 'EX', LINK_TTL_SECONDS);
    return `${this.appUrl}/slack/link?token=${encodeURIComponent(token)}`;
  }

  /** What the link page shows before the click. */
  async preview(auth: AuthContext, token: string): Promise<{ workspace: string; linked: boolean }> {
    const offer = await this.read(auth, token);
    const connection = await this.connection(offer);
    const linked = await this.prisma.slackUserLink.findFirst({
      where: { teamId: offer.teamId, slackUserId: offer.slackUserId, userId: auth.userId },
      select: { id: true },
    });
    return { workspace: connection.accountName ?? 'your Slack workspace', linked: Boolean(linked) };
  }

  async confirm(auth: AuthContext, token: string): Promise<{ workspace: string }> {
    const offer = await this.read(auth, token);
    const connection = await this.connection(offer);

    const [user, slackEmail] = await Promise.all([
      this.prisma.user.findFirst({ where: { id: auth.userId, orgId: auth.organizationId, status: 'active' }, select: { email: true, firstName: true, lastName: true } }),
      this.slackEmail(connection, offer.slackUserId),
    ]);
    if (!user) throw new AppError('FORBIDDEN', 'Your account is not active.');
    if (!slackEmail || slackEmail !== user.email.trim().toLowerCase()) {
      throw new AppError(
        'SLACK_EMAIL_MISMATCH',
        'This Slack account’s email is not the email you sign in to RealtyVA with. Link it from the Slack account that uses your RealtyVA email.',
        undefined,
        403,
      );
    }

    await this.prisma.$transaction([
      // One Slack account per user per workspace, and one user per Slack account.
      this.prisma.slackUserLink.deleteMany({
        where: { OR: [{ teamId: offer.teamId, slackUserId: offer.slackUserId }, { teamId: offer.teamId, userId: auth.userId }] },
      }),
      this.prisma.slackUserLink.create({
        data: { orgId: auth.organizationId, userId: auth.userId, teamId: offer.teamId, slackUserId: offer.slackUserId },
      }),
    ]);
    await this.redis.client.del(key(token)).catch(() => undefined);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'slack.user_linked',
      entityType: 'user',
      entityId: auth.userId,
      payload: { teamId: offer.teamId },
    });

    const name = fullName(user.firstName, user.lastName) || 'there';
    await this.queue
      .enqueue(
        {
          kind: 'linked',
          orgId: auth.organizationId,
          connectionId: offer.connectionId,
          to: { channel: offer.slackUserId },
          text: `You’re linked, ${name}. Ask me anything about your leads, calls and meetings, right here. When I want to change something, I’ll show you what first, with Approve and Cancel buttons.`,
        },
        { dedupeKey: `slack-linked:${offer.teamId}:${offer.slackUserId}:${auth.userId}` },
      )
      .catch((error) => this.logger.warn(`Could not queue the Slack welcome for user ${auth.userId}: ${(error as Error).message}`));
    return { workspace: connection.accountName ?? 'your Slack workspace' };
  }

  private async read(auth: AuthContext, token: string): Promise<LinkOffer> {
    const raw = await this.redis.client.get(key(token));
    if (!raw) throw new AppError('SLACK_LINK_EXPIRED', 'This link has expired or was already used. Send the RealtyVA app a message in Slack to get a new one.', undefined, 410);
    const offer = JSON.parse(raw) as LinkOffer;
    if (offer.orgId !== auth.organizationId) {
      throw new AppError('SLACK_LINK_OTHER_OFFICE', 'This Slack workspace is connected to a different RealtyVA office than the one you are signed in to.', undefined, 403);
    }
    return offer;
  }

  private async connection(offer: LinkOffer) {
    const row = await this.prisma.integrationConnection.findFirst({
      where: { id: offer.connectionId, orgId: offer.orgId, provider: SLACK_PROVIDER, status: 'connected', externalAccountId: offer.teamId },
      select: { accountName: true, providerConfigKey: true, nangoConnectionId: true },
    });
    if (!row) throw new AppError('SLACK_NOT_CONNECTED', 'Slack is no longer connected to your office. An admin can reconnect it in Integrations.', undefined, 409);
    return row;
  }

  /** The Slack member's email, lower-cased; null for a deactivated member, a bot, or no email. */
  private async slackEmail(connection: { providerConfigKey: string; nangoConnectionId: string }, slackUserId: string): Promise<string | null> {
    const client = new ProviderClient(this.nango, connection.providerConfigKey, connection.nangoConnectionId);
    let res: UsersInfo;
    try {
      res = await slackGet<UsersInfo>(client, 'users.info', { user: slackUserId });
    } catch (error) {
      this.logger.warn(`Slack users.info for a link failed: ${(error as Error).message}`);
      throw new AppError('SLACK_UNREACHABLE', 'Could not reach Slack to check your account. Try again in a minute.', undefined, 502);
    }
    if (!res.user || res.user.deleted || res.user.is_bot) return null;
    return res.user.profile?.email?.trim().toLowerCase() || null;
  }
}

const key = (token: string) => `slack-link:${sha256Hex(token).slice(0, 40)}`;
