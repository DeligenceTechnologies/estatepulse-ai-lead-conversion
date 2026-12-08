import { NangoError } from '../../nango/nango.service';
import type { ProviderClient } from '../provider-client';

/** Slack answers most failures with HTTP 200 and `{ ok: false, error }`, so every answer is checked here. */
export interface SlackResponse {
  ok: boolean;
  error?: string;
  /** The scope a `missing_scope` error asks for. */
  needed?: string;
}

/** Errors that mean the grant is gone or too narrow: only a reconnect fixes them. */
const REAUTH_ERRORS = new Set([
  'invalid_auth',
  'not_authed',
  'account_inactive',
  'token_revoked',
  'token_expired',
  'missing_scope',
  'team_access_not_granted',
  'org_login_required',
]);

type Params = Record<string, string | number>;

/** A Slack Web API method called with GET (reads like auth.test, conversations.list). */
export async function slackGet<T extends SlackResponse>(client: ProviderClient, method: string, params?: Params): Promise<T> {
  return checked(method, await client.get<T>(`/${method}`, params));
}

/**
 * A Slack Web API method called with a JSON body. `retries: 0` for a post that
 * must not appear twice (a message): Nango would repeat it after a lost answer.
 */
export async function slackPost<T extends SlackResponse>(client: ProviderClient, method: string, body: Record<string, unknown>, opts: { retries?: number } = {}): Promise<T> {
  return checked(method, await client.post<T>(`/${method}`, body, opts));
}

function checked<T extends SlackResponse>(method: string, res: T): T {
  if (res && typeof res === 'object' && res.ok === true) return res;
  const code = typeof res?.error === 'string' ? res.error.slice(0, 64) : 'unknown_error';
  const needed = typeof res?.needed === 'string' ? `, needs ${res.needed.slice(0, 64)}` : '';
  const message = `Slack refused ${method} (${code}${needed})`;
  if (REAUTH_ERRORS.has(code)) return fail(new NangoError('REAUTH', message, 401, null, code));
  if (code === 'ratelimited') return fail(new NangoError('RATE_LIMITED', message, 429));
  return fail(new NangoError('REJECTED', message, 200, null, code));
}

function fail(error: NangoError): never {
  throw error;
}
