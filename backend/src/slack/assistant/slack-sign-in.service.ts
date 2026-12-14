import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.constants';
import { LINK_TTL_SECONDS, offerKey, sameEmail, SlackLinkService, type SlackAccountView } from './slack-link.service';
import { authorizeUrl, exchangeCode, revokeToken, signInConfig, SlackSignInError, type SignInConfig } from './slack-sign-in';

/** A Sign in with Slack started by a signed-in user, waiting for Slack to send the browser back. */
interface PendingSignIn {
  userId: string;
  orgId: string;
  connectionId: string;
  teamId: string;
  nonce: string;
  /** Started from the bot's link: Slack must say it is that same Slack member. */
  expectSlackUserId?: string;
  offerKey?: string;
}

/** The Slack account Slack vouched for, waiting for the user who started the sign-in to confirm. */
interface VerifiedSignIn {
  userId: string;
  orgId: string;
  connectionId: string;
  teamId: string;
  slackUserId: string;
  slackEmail: string | null;
  emailVerified: boolean;
  slackName: string | null;
  offerKey?: string;
}

/** Why the app's page shows an error after Slack, as a code in its address. */
export type SignInFailure = 'expired' | 'canceled' | 'failed' | 'wrong_workspace' | 'other_account' | 'unavailable';

export interface SignInResult {
  workspace: string;
  slack: SlackAccountView;
  realtyvaEmail: string;
  /** Slack's verified email is the user's RealtyVA email: linked without a question. */
  sameEmail: boolean;
  /** Already linked to this user. */
  linked: boolean;
  /** Linked to another RealtyVA user: refused. */
  linkedToOther: boolean;
  /** The user's own link to another Slack account in this workspace, which this replaces. */
  replaces: SlackAccountView | null;
}

/**
 * Links a Slack account to the signed-in RealtyVA user through Sign in with Slack (OpenID Connect),
 * whatever its email. Each step is bound to the one before:
 *
 * 1. start: the signed-in user gets Slack's sign-in address with a one-time state (30 minutes)
 *    naming them, their office's workspace and a nonce.
 * 2. callback: Slack sends the browser back with a code. The state is used up, the code is traded
 *    server to server for Slack's id_token, and its workspace must be the office's. Nothing is
 *    linked yet: the browser goes to the app with a one-time result id.
 * 3. result/confirm: only the same signed-in user can read and confirm that result. A different
 *    email needs their explicit yes; then the link is written (SlackLinkService.link).
 *
 * So a sign-in started by someone else, or a forwarded link, can never attach another person's
 * Slack account, and nothing the browser says about the Slack account is trusted.
 */
@Injectable()
export class SlackSignInService {
  private readonly logger = new Logger(SlackSignInService.name);
  private readonly cfg: SignInConfig | null;
  /** Calls to Slack; replaced in tests. */
  fetchImpl: typeof fetch = (input, init) => fetch(input, init);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly links: SlackLinkService,
    config: ConfigService,
  ) {
    this.cfg = signInConfig(config);
  }

  /** Slack's sign-in address for the signed-in user; from the bot's link, `linkToken` names the Slack member. */
  async start(auth: AuthContext, linkToken?: string): Promise<{ url: string }> {
    const cfg = this.config();
    await this.links.activeUser(auth);
    let pending: Omit<PendingSignIn, 'nonce'>;
    if (linkToken) {
      const offer = await this.links.readOffer(auth, linkToken);
      await this.links.connection(offer.orgId, offer.connectionId, offer.teamId);
      pending = {
        userId: auth.userId,
        orgId: offer.orgId,
        connectionId: offer.connectionId,
        teamId: offer.teamId,
        expectSlackUserId: offer.slackUserId,
        offerKey: offerKey(linkToken),
      };
    } else {
      const row = await this.prisma.integrationConnection.findFirst({
        where: { orgId: auth.organizationId, provider: SLACK_PROVIDER, status: 'connected', externalAccountId: { not: null } },
        orderBy: { createdAt: 'desc' },
        select: { id: true, externalAccountId: true },
      });
      if (!row?.externalAccountId) {
        throw new AppError('SLACK_NOT_CONNECTED', 'Your office has not connected Slack yet. An admin can connect it in Integrations.', undefined, 409);
      }
      pending = { userId: auth.userId, orgId: auth.organizationId, connectionId: row.id, teamId: row.externalAccountId };
    }
    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(16).toString('base64url');
    await this.redis.client.set(stateKey(state), JSON.stringify({ ...pending, nonce } satisfies PendingSignIn), 'EX', LINK_TTL_SECONDS);
    return { url: authorizeUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state, nonce, teamId: pending.teamId }) };
  }

  /**
   * Where Slack sends the browser back. Never throws: the answer is the app page to send the
   * browser to, with a one-time result id or an error code. Null when this server cannot say where
   * the app is.
   */
  async callback(q: { code?: string; state?: string; error?: string }): Promise<string | null> {
    if (!this.cfg) return null;
    const back = (params: Record<string, string>) => `${this.cfg!.appUrl}/slack/connect?${new URLSearchParams(params).toString()}`;
    const fail = (error: SignInFailure) => back({ error });
    try {
      const raw = q.state ? await this.redis.client.getdel(stateKey(q.state)) : null;
      if (!raw) return fail('expired');
      const pending = JSON.parse(raw) as PendingSignIn;
      if (q.error || !q.code) return fail(q.error === 'access_denied' ? 'canceled' : 'failed');

      const identity = await exchangeCode(
        { clientId: this.cfg.clientId, clientSecret: this.cfg.clientSecret, redirectUri: this.cfg.redirectUri, code: q.code, nonce: pending.nonce },
        this.fetchImpl,
      );
      if (identity.accessToken) void revokeToken(identity.accessToken, this.fetchImpl);
      if (identity.teamId !== pending.teamId) {
        this.logger.warn(`Slack sign-in for user ${pending.userId} came from workspace ${identity.teamId}, not the office's ${pending.teamId}`);
        return fail('wrong_workspace');
      }
      if (pending.expectSlackUserId && identity.slackUserId !== pending.expectSlackUserId) {
        this.logger.warn(`Slack sign-in for user ${pending.userId} was not the Slack member the bot's link was for`);
        return fail('other_account');
      }

      const id = randomBytes(24).toString('base64url');
      const verified: VerifiedSignIn = {
        userId: pending.userId,
        orgId: pending.orgId,
        connectionId: pending.connectionId,
        teamId: identity.teamId,
        slackUserId: identity.slackUserId,
        slackEmail: identity.email,
        emailVerified: identity.emailVerified,
        slackName: identity.name,
        ...(pending.offerKey ? { offerKey: pending.offerKey } : {}),
      };
      await this.redis.client.set(resultKey(id), JSON.stringify(verified), 'EX', LINK_TTL_SECONDS);
      return back({ result: id });
    } catch (error) {
      this.logger.warn(`Slack sign-in callback failed: ${error instanceof SlackSignInError ? error.reason : (error as Error).message}`);
      return fail('failed');
    }
  }

  /** What the app shows after Slack, for the user who started the sign-in only. */
  async result(auth: AuthContext, id: string): Promise<SignInResult> {
    const v = await this.readResult(auth, id);
    const connection = await this.links.connection(v.orgId, v.connectionId, v.teamId);
    const user = await this.links.activeUser(auth);
    const links = await this.prisma.slackUserLink.findMany({
      where: { teamId: v.teamId, OR: [{ slackUserId: v.slackUserId }, { userId: auth.userId }] },
      select: { userId: true, slackUserId: true, slackEmail: true, slackName: true },
    });
    const forThis = links.find((l) => l.slackUserId === v.slackUserId);
    const own = links.find((l) => l.userId === auth.userId && l.slackUserId !== v.slackUserId);
    return {
      workspace: connection.accountName ?? 'your Slack workspace',
      slack: { email: v.slackEmail, name: v.slackName },
      realtyvaEmail: user.email,
      sameEmail: v.emailVerified && sameEmail(v.slackEmail, user.email),
      linked: forThis?.userId === auth.userId,
      linkedToOther: Boolean(forThis && forThis.userId !== auth.userId),
      replaces: own ? { email: own.slackEmail, name: own.slackName } : null,
    };
  }

  /** Links the Slack account Slack vouched for. A different email needs `confirmDifferentEmail`. */
  async confirm(auth: AuthContext, id: string, confirmDifferentEmail: boolean): Promise<{ workspace: string }> {
    const v = await this.readResult(auth, id);
    await this.links.connection(v.orgId, v.connectionId, v.teamId);
    const user = await this.links.activeUser(auth);
    if (!(v.emailVerified && sameEmail(v.slackEmail, user.email)) && !confirmDifferentEmail) {
      throw new AppError('SLACK_CONFIRM_REQUIRED', 'This Slack account uses a different email than your RealtyVA account. Confirm that you want to link it.', undefined, 400);
    }
    await this.links.assertFree(v.teamId, v.slackUserId, auth.userId);
    if (!(await this.links.claim(resultKey(id)))) throw expired();
    if (v.offerKey) await this.links.claim(v.offerKey).catch(() => false);
    return this.links.link(auth, {
      connectionId: v.connectionId,
      teamId: v.teamId,
      slackUserId: v.slackUserId,
      slackEmail: v.slackEmail,
      slackName: v.slackName,
      method: 'slack_sign_in',
    });
  }

  private async readResult(auth: AuthContext, id: string): Promise<VerifiedSignIn> {
    const raw = await this.redis.client.get(resultKey(id));
    if (!raw) throw expired();
    const v = JSON.parse(raw) as VerifiedSignIn;
    // Bound to the person who started it: someone else's browser, or account, gets nothing.
    if (v.userId !== auth.userId || v.orgId !== auth.organizationId) {
      throw new AppError('SLACK_LINK_NOT_YOURS', 'This Slack sign-in was started from another RealtyVA account. Sign in as yourself and connect Slack again.', undefined, 403);
    }
    return v;
  }

  private config(): SignInConfig {
    if (!this.cfg) {
      throw new AppError('SLACK_SIGN_IN_UNAVAILABLE', 'Linking with Slack sign-in is not set up on this server yet. Ask your administrator.', undefined, 503);
    }
    return this.cfg;
  }
}

const stateKey = (state: string) => `slack-sign-in:${sha256Hex(state).slice(0, 40)}`;
const resultKey = (id: string) => `slack-verified:${sha256Hex(id).slice(0, 40)}`;
const expired = () => new AppError('SLACK_LINK_EXPIRED', 'This Slack sign-in has expired or was already used. Connect Slack again.', undefined, 410);
