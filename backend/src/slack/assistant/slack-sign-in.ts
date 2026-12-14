/**
 * Sign in with Slack (OpenID Connect), used only to learn which Slack account the person signed in to
 * RealtyVA controls: Slack proves it, never the browser. The same Slack app as the bot install, with
 * the user scopes openid, email and profile; the token is thrown away after the check.
 * https://docs.slack.dev/authentication/sign-in-with-slack/
 */

export const SLACK_OIDC_AUTHORIZE_URL = 'https://slack.com/openid/connect/authorize';
export const SLACK_OIDC_TOKEN_URL = 'https://slack.com/api/openid.connect.token';
const SLACK_REVOKE_URL = 'https://slack.com/api/auth.revoke';
const SLACK_ISSUER = 'https://slack.com';
const SCOPES = 'openid email profile';
/** Clock drift allowed when reading the id_token's expiry. */
const SKEW_SECONDS = 60;
const TIMEOUT_MS = 10_000;

/** The Slack account Slack vouched for. */
export interface SlackIdentity {
  teamId: string;
  slackUserId: string;
  /** Lower-cased; null when Slack did not share one. */
  email: string | null;
  emailVerified: boolean;
  name: string | null;
  teamName: string | null;
}

/** Why a sign-in could not be read; each maps to a message on the app's page. */
export class SlackSignInError extends Error {
  constructor(readonly reason: 'exchange_failed' | 'invalid_token') {
    super(reason);
  }
}

export function authorizeUrl(p: { clientId: string; redirectUri: string; state: string; nonce: string; teamId: string }): string {
  const url = new URL(SLACK_OIDC_AUTHORIZE_URL);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('client_id', p.clientId);
  url.searchParams.set('redirect_uri', p.redirectUri);
  url.searchParams.set('state', p.state);
  url.searchParams.set('nonce', p.nonce);
  // Opens the office's workspace in Slack's sign-in. Only a hint: the team in the id_token is checked.
  url.searchParams.set('team', p.teamId);
  return url.toString();
}

/**
 * Trades the one-time code for Slack's id_token, server to server with the app's secret, and reads
 * who signed in. The id_token comes straight from Slack's token endpoint over TLS, so its issuer,
 * audience, expiry and nonce are checked and the TLS connection stands in for the signature
 * (OpenID Connect Core 3.1.3.7, item 6).
 */
export async function exchangeCode(
  p: { clientId: string; clientSecret: string; redirectUri: string; code: string; nonce: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SlackIdentity & { accessToken: string | null }> {
  let body: { ok?: boolean; error?: string; id_token?: string; access_token?: string };
  try {
    const res = await fetchImpl(SLACK_OIDC_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: p.clientId,
        client_secret: p.clientSecret,
        code: p.code,
        redirect_uri: p.redirectUri,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = (await res.json()) as typeof body;
  } catch {
    throw new SlackSignInError('exchange_failed');
  }
  if (!body.ok || typeof body.id_token !== 'string') throw new SlackSignInError('exchange_failed');
  return { ...readIdToken(body.id_token, { clientId: p.clientId, nonce: p.nonce }), accessToken: body.access_token ?? null };
}

/** The id_token's claims, after the checks a client must make (https://docs.slack.dev/reference/methods/openid.connect.token). */
export function readIdToken(idToken: string, expect: { clientId: string; nonce: string }, now = Date.now()): SlackIdentity {
  const parts = idToken.split('.');
  if (parts.length !== 3) throw new SlackSignInError('invalid_token');
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new SlackSignInError('invalid_token');
  }
  const aud = claims.aud;
  const audOk = aud === expect.clientId || (Array.isArray(aud) && aud.includes(expect.clientId));
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  const teamId = str(claims['https://slack.com/team_id']);
  const slackUserId = str(claims['https://slack.com/user_id']) ?? str(claims.sub);
  if (claims.iss !== SLACK_ISSUER || !audOk || exp * 1000 < now - SKEW_SECONDS * 1000 || claims.nonce !== expect.nonce || !teamId || !slackUserId) {
    throw new SlackSignInError('invalid_token');
  }
  const email = str(claims.email)?.toLowerCase() ?? null;
  return {
    teamId,
    slackUserId,
    email,
    emailVerified: Boolean(email) && claims.email_verified === true,
    name: str(claims.name),
    teamName: str(claims['https://slack.com/team_name']),
  };
}

/** Best effort: the sign-in's user token is never used again. */
export async function revokeToken(accessToken: string, fetchImpl: typeof fetch = fetch): Promise<void> {
  await fetchImpl(SLACK_REVOKE_URL, { method: 'POST', headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => undefined);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** What Sign in with Slack needs from the server's settings. */
export interface SignInConfig {
  clientId: string;
  clientSecret: string;
  /** Registered in the Slack app's Redirect URLs. Slack takes https only. */
  redirectUri: string;
  /** Where the browser goes back to after Slack. */
  appUrl: string;
}

/** The route Slack sends the browser back to, at the API's root (root-routes.ts). */
export const SIGN_IN_CALLBACK_PATH = 'slack/sign-in/callback';

/**
 * Null when Sign in with Slack cannot run here: the Slack app's id and secret (SLACK_CLIENT_ID /
 * SLACK_CLIENT_SECRET, the same app as the bot install), the API's public https address
 * (PUBLIC_API_URL) and the app's address (APP_URL) are all needed.
 */
export function signInConfig(config: { get<T = unknown>(key: string): T | undefined }): SignInConfig | null {
  const read = (k: string) => {
    const v = config.get<string>(k);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  };
  const clientId = read('SLACK_CLIENT_ID');
  const clientSecret = read('SLACK_CLIENT_SECRET');
  const api = read('PUBLIC_API_URL')?.replace(/\/+$/, '');
  const appUrl = read('APP_URL')?.replace(/\/+$/, '');
  if (!clientId || !clientSecret || !api?.startsWith('https://') || !appUrl) return null;
  return { clientId, clientSecret, redirectUri: `${api}/${SIGN_IN_CALLBACK_PATH}`, appUrl };
}
