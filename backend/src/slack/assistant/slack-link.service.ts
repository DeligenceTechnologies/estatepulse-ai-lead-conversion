import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type SlackLinkMethod } from '@prisma/client';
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
import { signInConfig } from './slack-sign-in';

/** How long the link the bot sends, and a Slack sign-in waiting to be confirmed, stay valid. */
export const LINK_TTL_SECONDS = 30 * 60;

/** What the bot's one-time link stands for: a Slack member of an office's workspace. */
export interface LinkOffer {
  orgId: string;
  connectionId: string;
  teamId: string;
  slackUserId: string;
}

/** A Slack account as the person is shown it. */
export interface SlackAccountView {
  email: string | null;
  name: string | null;
}

/** What the bot's link page shows before the click. */
export interface LinkPreview {
  workspace: string;
  /** This Slack account is already linked to the signed-in user. */
  linked: boolean;
  /** The Slack account's email is the user's RealtyVA email: one click links it. */
  sameEmail: boolean;
  slack: SlackAccountView;
  realtyvaEmail: string;
  /** Linked to another RealtyVA user: nothing here can change that. */
  linkedToOther: boolean;
  /** The user's own link to another Slack account in this workspace, which linking replaces. */
  replaces: SlackAccountView | null;
  /** Sign in with Slack is set up on this server (needed when the emails differ). */
  signIn: boolean;
}

/** What gets linked, after Slack proved the Slack account is the signed-in user's. */
export interface LinkInput {
  connectionId: string;
  teamId: string;
  slackUserId: string;
  slackEmail: string | null;
  slackName: string | null;
  method: SlackLinkMethod;
}

interface UsersInfo extends SlackResponse {
  user?: { deleted?: boolean; is_bot?: boolean; real_name?: string; profile?: { email?: string; real_name?: string; display_name?: string } };
}

/** Slack's user object in a user_change event (https://docs.slack.dev/reference/events/user_change). */
export interface SlackUserChange {
  id?: string;
  deleted?: boolean;
  real_name?: string;
  profile?: { email?: string; real_name?: string; display_name?: string };
}

/**
 * Links a Slack member to their RealtyVA account, so the assistant answers them in a DM as that
 * user and their own alerts reach that DM. The link is keyed by Slack user id + workspace, never
 * by email, and is only ever made by the signed-in user themselves after Slack proved the account
 * is theirs, one of two ways:
 *
 * - The bot's one-time link (30 minutes) from a DM, when the Slack account's email is the user's
 *   RealtyVA email (this file).
 * - Sign in with Slack in the same browser, for any email, after the user confirms a different
 *   one (SlackSignInService). A forwarded link alone can never link someone else's Slack account.
 *
 * A Slack account linked to another user is never moved silently: they or an admin unlink it first.
 */
@Injectable()
export class SlackLinkService {
  private readonly logger = new Logger(SlackLinkService.name);
  private readonly appUrl?: string;
  private readonly signIn: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly nango: NangoService,
    private readonly queue: SlackQueue,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.replace(/\/+$/, '') || undefined;
    this.signIn = signInConfig(config) !== null;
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
    await this.redis.client.set(offerKey(token), JSON.stringify(offer), 'EX', LINK_TTL_SECONDS);
    return `${this.appUrl}/slack/link?token=${encodeURIComponent(token)}`;
  }

  /** What the link page shows before the click. */
  async preview(auth: AuthContext, token: string): Promise<LinkPreview> {
    const offer = await this.readOffer(auth, token);
    const connection = await this.connection(offer.orgId, offer.connectionId, offer.teamId);
    const [user, slack, links] = await Promise.all([
      this.activeUser(auth),
      this.slackProfile(connection, offer.slackUserId),
      this.prisma.slackUserLink.findMany({
        where: { teamId: offer.teamId, OR: [{ slackUserId: offer.slackUserId }, { userId: auth.userId }] },
        select: { userId: true, slackUserId: true, slackEmail: true, slackName: true },
      }),
    ]);
    const forThis = links.find((l) => l.slackUserId === offer.slackUserId);
    const own = links.find((l) => l.userId === auth.userId && l.slackUserId !== offer.slackUserId);
    return {
      workspace: workspaceName(connection.accountName),
      linked: forThis?.userId === auth.userId,
      sameEmail: sameEmail(slack.email, user.email),
      slack: { email: slack.email, name: slack.name },
      realtyvaEmail: user.email,
      linkedToOther: Boolean(forThis && forThis.userId !== auth.userId),
      replaces: own ? { email: own.slackEmail, name: own.slackName } : null,
      signIn: this.signIn,
    };
  }

  /**
   * The one-click link from the bot's DM, for a Slack account whose email is the user's RealtyVA
   * email. Another email is linked through Sign in with Slack instead (the page offers it).
   */
  async confirm(auth: AuthContext, token: string): Promise<{ workspace: string }> {
    const offer = await this.readOffer(auth, token);
    const connection = await this.connection(offer.orgId, offer.connectionId, offer.teamId);
    const [user, slack] = await Promise.all([this.activeUser(auth), this.slackProfile(connection, offer.slackUserId)]);
    if (!slack.active) {
      throw new AppError('SLACK_ACCOUNT_UNAVAILABLE', 'This Slack account is deactivated or is a bot, so it cannot be linked.', undefined, 409);
    }
    if (!sameEmail(slack.email, user.email)) {
      throw new AppError(
        'SLACK_EMAIL_DIFFERENT',
        'Your Slack account uses a different email than your RealtyVA account. Confirm it’s you with Slack to link it.',
        undefined,
        409,
      );
    }
    await this.assertFree(offer.teamId, offer.slackUserId, auth.userId);
    if (!(await this.claim(offerKey(token)))) throw expired();
    return this.link(auth, {
      connectionId: offer.connectionId,
      teamId: offer.teamId,
      slackUserId: offer.slackUserId,
      slackEmail: slack.email,
      slackName: slack.name,
      method: 'email_match',
    });
  }

  /**
   * Writes the link for the signed-in user. Their own earlier link to another Slack account in the
   * workspace is replaced; a Slack account linked to anyone else is refused, never moved.
   */
  async link(auth: AuthContext, input: LinkInput): Promise<{ workspace: string }> {
    const connection = await this.connection(auth.organizationId, input.connectionId, input.teamId);
    const user = await this.activeUser(auth);
    let replaced: string[] = [];
    try {
      replaced = await this.prisma.$transaction(async (tx) => {
        const taken = await tx.slackUserLink.findUnique({
          where: { teamId_slackUserId: { teamId: input.teamId, slackUserId: input.slackUserId } },
          select: { userId: true },
        });
        if (taken && taken.userId !== auth.userId) throw linkedElsewhere();
        const earlier = await tx.slackUserLink.findMany({
          where: { userId: auth.userId, teamId: input.teamId, NOT: { slackUserId: input.slackUserId } },
          select: { id: true, slackUserId: true },
        });
        if (earlier.length) await tx.slackUserLink.deleteMany({ where: { id: { in: earlier.map((l) => l.id) } } });
        const data = { slackEmail: input.slackEmail, slackName: clip(input.slackName, 255), method: input.method };
        if (taken) {
          await tx.slackUserLink.update({ where: { teamId_slackUserId: { teamId: input.teamId, slackUserId: input.slackUserId } }, data });
        } else {
          await tx.slackUserLink.create({
            data: { orgId: auth.organizationId, userId: auth.userId, teamId: input.teamId, slackUserId: input.slackUserId, ...data },
          });
        }
        return earlier.map((l) => l.slackUserId);
      });
    } catch (error) {
      // Two people finishing at once: the unique (team, Slack user) index decides, and the loser is told.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw linkedElsewhere();
      throw error;
    }

    await this.forgetChats(input.teamId, [input.slackUserId, ...replaced]);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'slack.user_linked',
      entityType: 'user',
      entityId: auth.userId,
      payload: {
        teamId: input.teamId,
        slackUserId: input.slackUserId,
        method: input.method,
        emailMatched: sameEmail(input.slackEmail, user.email),
        ...(replaced.length ? { replacedSlackUserIds: replaced } : {}),
      },
    });
    this.logger.log(`User ${auth.userId} linked Slack member ${input.slackUserId} in ${input.teamId} (${input.method})`);

    const name = fullName(user.firstName, user.lastName) || 'there';
    await this.queue
      .enqueue(
        {
          kind: 'linked',
          orgId: auth.organizationId,
          connectionId: input.connectionId,
          to: { channel: input.slackUserId },
          text: `You’re linked, ${name}. Ask me anything about your leads, calls and meetings, right here. When I want to change something, I’ll show you what first, with Approve and Cancel buttons.`,
        },
        { dedupeKey: `slack-linked:${input.teamId}:${input.slackUserId}:${auth.userId}` },
      )
      .catch((error) => this.logger.warn(`Could not queue the Slack welcome for user ${auth.userId}: ${(error as Error).message}`));
    return { workspace: workspaceName(connection.accountName) };
  }

  /** The signed-in user's Slack: the office's workspace, if any, and their own link to it. */
  async status(auth: AuthContext) {
    const row = await this.officeConnection(auth.organizationId);
    const teamId = row?.externalAccountId ?? null;
    if (!row || !teamId) return { workspace: null, link: null, signIn: this.signIn };
    const link = await this.prisma.slackUserLink.findFirst({
      where: { orgId: auth.organizationId, userId: auth.userId, teamId },
      select: { slackUserId: true, slackEmail: true, slackName: true, method: true, createdAt: true },
    });
    const meta = (row.metadata ?? {}) as { teamUrl?: unknown; botUserId?: unknown };
    return {
      workspace: {
        teamId,
        name: workspaceName(row.accountName),
        connected: row.status === 'connected',
        url: typeof meta.teamUrl === 'string' ? meta.teamUrl : null,
        botUserId: typeof meta.botUserId === 'string' ? meta.botUserId : null,
      },
      link: link
        ? { slackUserId: link.slackUserId, slackEmail: link.slackEmail, slackName: link.slackName, method: link.method, linkedAt: link.createdAt }
        : null,
      signIn: this.signIn,
    };
  }

  /** The signed-in user removes their own link. */
  async unlinkSelf(auth: AuthContext): Promise<{ unlinked: boolean }> {
    return { unlinked: await this.remove(auth.organizationId, auth.userId, { actorType: 'user', actorId: auth.userId, by: 'self' }) };
  }

  /** An admin removes a member's link (offboarding, a wrong account). Admins can unlink, never link. */
  async unlinkMember(auth: AuthContext, userId: string): Promise<{ unlinked: boolean }> {
    const member = await this.prisma.user.findFirst({ where: { id: userId, orgId: auth.organizationId }, select: { id: true } });
    if (!member) throw new AppError('NOT_FOUND', 'No such team member.', undefined, 404);
    return { unlinked: await this.remove(auth.organizationId, userId, { actorType: 'user', actorId: auth.userId, by: 'admin' }) };
  }

  /** Who in the office linked a Slack account to the office's workspace, for admins. */
  async members(auth: AuthContext) {
    const row = await this.officeConnection(auth.organizationId);
    if (!row?.externalAccountId) return { members: [] };
    const links = await this.prisma.slackUserLink.findMany({
      where: { orgId: auth.organizationId, teamId: row.externalAccountId, user: { orgId: auth.organizationId } },
      orderBy: { createdAt: 'asc' },
      select: {
        userId: true,
        slackUserId: true,
        slackEmail: true,
        slackName: true,
        method: true,
        createdAt: true,
        user: { select: { firstName: true, lastName: true, email: true, status: true } },
      },
    });
    return {
      members: links.map((l) => ({
        userId: l.userId,
        name: fullName(l.user.firstName, l.user.lastName, l.user.email),
        email: l.user.email,
        active: l.user.status === 'active',
        slackUserId: l.slackUserId,
        slackEmail: l.slackEmail,
        slackName: l.slackName,
        sameEmail: sameEmail(l.slackEmail, l.user.email),
        method: l.method,
        linkedAt: l.createdAt,
      })),
    };
  }

  /**
   * Slack's user_change: a member removed from the workspace (deactivated) loses their link; a new
   * email or name only updates what RealtyVA shows. Who they are stays their Slack user id.
   */
  async onSlackUserChanged(teamId: string, user: SlackUserChange): Promise<void> {
    if (!user.id) return;
    const links = await this.prisma.slackUserLink.findMany({ where: { teamId, slackUserId: user.id }, select: { orgId: true, userId: true } });
    if (!links.length) return;
    if (user.deleted) {
      for (const l of links) await this.remove(l.orgId, l.userId, { actorType: 'system', actorId: null, by: 'slack_deactivated' }, teamId);
      return;
    }
    const email = user.profile?.email?.trim().toLowerCase() || null;
    const name = clip(user.profile?.real_name?.trim() || user.real_name?.trim() || user.profile?.display_name?.trim() || null, 255);
    await this.prisma.slackUserLink.updateMany({ where: { teamId, slackUserId: user.id }, data: { ...(email ? { slackEmail: email } : {}), ...(name ? { slackName: name } : {}) } });
  }

  /** A bot link the signed-in user may use: fresh, and for their office. Not used up. */
  async readOffer(auth: AuthContext, token: string): Promise<LinkOffer> {
    const raw = await this.redis.client.get(offerKey(token));
    if (!raw) throw expired();
    const offer = JSON.parse(raw) as LinkOffer;
    if (offer.orgId !== auth.organizationId) {
      throw new AppError('SLACK_LINK_OTHER_OFFICE', 'This Slack workspace is connected to a different RealtyVA office than the one you are signed in to.', undefined, 403);
    }
    return offer;
  }

  /** Uses up a one-time key: true for exactly one caller, however many race for it. */
  async claim(key: string): Promise<boolean> {
    return (await this.redis.client.getdel(key)) !== null;
  }

  /** Refuses a Slack account already linked to someone else, before anything is used up. */
  async assertFree(teamId: string, slackUserId: string, userId: string): Promise<void> {
    const taken = await this.prisma.slackUserLink.findUnique({ where: { teamId_slackUserId: { teamId, slackUserId } }, select: { userId: true } });
    if (taken && taken.userId !== userId) throw linkedElsewhere();
  }

  /** The office's Slack connection the link is for, still working and still this workspace. */
  async connection(orgId: string, connectionId: string, teamId: string) {
    const row = await this.prisma.integrationConnection.findFirst({
      where: { id: connectionId, orgId, provider: SLACK_PROVIDER, status: 'connected', externalAccountId: teamId },
      select: { accountName: true, providerConfigKey: true, nangoConnectionId: true },
    });
    if (!row) throw new AppError('SLACK_NOT_CONNECTED', 'Slack is no longer connected to your office. An admin can reconnect it in Integrations.', undefined, 409);
    return row;
  }

  /** The office's Slack connection: the working one, else one waiting for a reconnect. */
  private async officeConnection(orgId: string) {
    const select = { status: true, accountName: true, externalAccountId: true, metadata: true } as const;
    return (
      (await this.prisma.integrationConnection.findFirst({ where: { orgId, provider: SLACK_PROVIDER, status: 'connected' }, orderBy: { createdAt: 'desc' }, select })) ??
      (await this.prisma.integrationConnection.findFirst({
        where: { orgId, provider: SLACK_PROVIDER, status: { in: ['reauth_required', 'error'] } },
        orderBy: { createdAt: 'desc' },
        select,
      }))
    );
  }

  /** The signed-in user, while active in their office. */
  async activeUser(auth: AuthContext) {
    const user = await this.prisma.user.findFirst({
      where: { id: auth.userId, orgId: auth.organizationId, status: 'active' },
      select: { email: true, firstName: true, lastName: true },
    });
    if (!user) throw new AppError('FORBIDDEN', 'Your account is not active.', undefined, 403);
    return { ...user, email: user.email.trim().toLowerCase() };
  }

  private async remove(
    orgId: string,
    userId: string,
    who: { actorType: 'user' | 'system'; actorId: string | null; by: 'self' | 'admin' | 'slack_deactivated' },
    teamId?: string,
  ): Promise<boolean> {
    const links = await this.prisma.slackUserLink.findMany({ where: { orgId, userId, ...(teamId ? { teamId } : {}) }, select: { id: true, teamId: true, slackUserId: true } });
    if (!links.length) return false;
    await this.prisma.slackUserLink.deleteMany({ where: { id: { in: links.map((l) => l.id) } } });
    for (const l of links) {
      await this.forgetChats(l.teamId, [l.slackUserId]);
      this.audit.quietly({
        orgId,
        actorType: who.actorType,
        actorId: who.actorId,
        action: 'slack.user_unlinked',
        entityType: 'user',
        entityId: userId,
        payload: { teamId: l.teamId, slackUserId: l.slackUserId, by: who.by },
      });
    }
    this.logger.log(`Slack link removed for user ${userId} (${who.by})`);
    return true;
  }

  /** A Slack account that changes hands starts a fresh DM chat, and gets the link offer again at once. */
  private async forgetChats(teamId: string, slackUserIds: string[]): Promise<void> {
    const keys = slackUserIds.flatMap((id) => [`slack-chat:${teamId}:${id}`, `slack-link-offer:${teamId}:${id}`]);
    if (keys.length) await this.redis.client.del(...keys).catch(() => undefined);
  }

  /** The Slack member's email (lower-cased) and name, through the office's bot; inactive for a deactivated member or a bot. */
  private async slackProfile(connection: { providerConfigKey: string; nangoConnectionId: string }, slackUserId: string) {
    const client = new ProviderClient(this.nango, connection.providerConfigKey, connection.nangoConnectionId);
    let res: UsersInfo;
    try {
      res = await slackGet<UsersInfo>(client, 'users.info', { user: slackUserId });
    } catch (error) {
      this.logger.warn(`Slack users.info for a link failed: ${(error as Error).message}`);
      throw new AppError('SLACK_UNREACHABLE', 'Could not reach Slack to check your account. Try again in a minute.', undefined, 502);
    }
    const u = res.user;
    const active = Boolean(u && !u.deleted && !u.is_bot);
    return {
      active,
      email: active ? u?.profile?.email?.trim().toLowerCase() || null : null,
      name: clip(u?.profile?.real_name?.trim() || u?.real_name?.trim() || u?.profile?.display_name?.trim() || null, 255),
    };
  }
}

/** Both known and equal, case aside. */
export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = a?.trim().toLowerCase();
  return Boolean(x) && x === b?.trim().toLowerCase();
}

export const offerKey = (token: string) => `slack-link:${sha256Hex(token).slice(0, 40)}`;

const workspaceName = (name: string | null) => name ?? 'your Slack workspace';
const clip = (s: string | null, max: number) => (s ? s.slice(0, max) : null);
const expired = () =>
  new AppError('SLACK_LINK_EXPIRED', 'This link has expired or was already used. Send the RealtyVA app a message in Slack to get a new one.', undefined, 410);
const linkedElsewhere = () =>
  new AppError(
    'SLACK_ACCOUNT_LINKED_ELSEWHERE',
    'This Slack account is already linked to another RealtyVA user. If it’s yours, ask an admin to unlink it in Integrations → Slack, then try again.',
    undefined,
    409,
  );
