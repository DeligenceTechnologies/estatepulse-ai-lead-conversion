/**
 * The single place the backend is called for auth, and the single place its
 * error responses are decoded.
 *
 * Session model (matches the backend's /auth module):
 *  - The access token is short-lived and lives ONLY in memory. It is never
 *    written to localStorage, so an XSS bug cannot lift a long-lived credential.
 *  - The refresh token is an httpOnly cookie the browser sends to /auth/refresh.
 *    JavaScript never sees it.
 *  - A reload has no access token, so it restores the session by calling
 *    /auth/refresh. A small localStorage hint (`ep_session`) says whether there
 *    is a session worth restoring, so a visitor who never signed in gets the
 *    login page at once instead of a spinner and a failed request.
 *
 * The backend rotates the refresh token on every use and treats a replayed old
 * token as theft (every session of the user is revoked). So refreshes must never
 * overlap: within a tab they share one in-flight promise, and across tabs they
 * are serialised with the Web Locks API; the winning tab shares the new access
 * token with the others over a BroadcastChannel.
 */

import { clearAccountCache } from './accountCache';

const BASE = import.meta.env.VITE_API_URL ?? '';

/** Present while a session may be restorable; holds the "keep me signed in" choice. */
const SESSION_KEY = 'ep_session';

/** Fired on the window whenever the session is dropped. */
export const SESSION_ENDED_EVENT = 'ep:session-ended';

/** Refresh this long before the access token expires. */
const REFRESH_AHEAD_MS = 60_000;

/** Used when a token arrives without an expiry (tests, or a malformed response). */
const DEFAULT_ACCESS_TTL_MS = 15 * 60_000;

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'BAD_REQUEST'
  | 'INVALID_CREDENTIALS'
  | 'LOGIN_LOCKED'
  | 'ACCOUNT_INACTIVE'
  | 'UNAUTHENTICATED'
  | 'TOKEN_EXPIRED'
  | 'SESSION_EXPIRED'
  | 'SESSION_REVOKED'
  | 'REFRESH_TOKEN_MISSING'
  | 'REFRESH_TOKEN_INVALID'
  | 'REFRESH_TOKEN_REUSED'
  | 'REFRESH_TOKEN_RACE'
  | 'EMAIL_TAKEN'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'PASSWORD_RESET_INVALID'
  | 'PASSWORD_RESET_UNAVAILABLE'
  | 'EMAIL_NOT_VERIFIED'
  | 'EMAIL_VERIFICATION_INVALID'
  | 'SIGNUP_CLAIM_INVALID'
  | 'INTERNAL'
  | 'NETWORK'
  // Billing (/billing and plan limits anywhere). The server's message is shown.
  | 'PLAN_LIMIT_REACHED'
  | 'PLAN_UPGRADE_REQUIRED'
  | 'BILLING_NOT_CONFIGURED'
  | 'BILLING_PRICE_MISMATCH'
  | 'PAYMENT_FAILED'
  | 'SUBSCRIPTION_EXISTS'
  | 'SUBSCRIPTION_PENDING'
  | 'ASSISTANT_UNAVAILABLE'
  // The free trial ended: every change is refused until RealtyVA gives more time.
  | 'ACCESS_ENDED'
  // Integrations (Nango). 5xx ones carry words written for people ("Calendly has not been set up yet").
  | 'INTEGRATION_NOT_CONFIGURED'
  | 'INTEGRATION_UNAVAILABLE'
  | 'INTEGRATION_REQUEST_REJECTED'
  | 'INTEGRATION_UNSUPPORTED'
  | 'NANGO_NOT_CONFIGURED'
  | 'AI_PERSONAL_KEYS_UNAVAILABLE'
  | 'AI_KEY_CHECK_UNAVAILABLE';

/**
 * Which application shell a user gets. The backend has free-form roles; the
 * system role (Owner) gets the owner shell, every other role the agent shell.
 */
export type Role = 'owner' | 'agent';

export interface AuthUser {
  id: string;
  email: string;
  firstName: string | null;
  lastName: string | null;
  phone?: string | null;
  status?: string;
  timezone?: string;
  lastLoginAt?: string | null;
}

export interface AuthOrganization {
  id: string;
  name: string;
  status?: string;
}

export interface AuthRole {
  id: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: string[];
}

/** GET /auth/me */
export interface MeResponse extends AuthUser {
  organization: AuthOrganization;
  /** Every role the user holds. */
  roles: AuthRole[];
  /** Effective permissions: the union of every role's; all of them with the system role. */
  permissions: string[];
  /** 'agent' while an Owner who also takes leads is seeing the app as an agent: roles and permissions above are then the agent's. */
  viewAs?: 'agent' | null;
  /** Holds the Owner role and another role: the profile menu offers "View as". */
  canSwitchView?: boolean;
}

export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresAt: string;
  refreshTokenExpiresAt: string;
}

/** POST /auth/login and /auth/register */
export interface AuthSessionResponse extends AuthTokens {
  user: AuthUser;
}

/** Sign-up when the server requires email verification: no session until the link is opened. */
export interface VerificationPendingResponse {
  verificationRequired: true;
  email: string;
  /** Kept by the tab that signed up, which asks with it whether the emailed link was opened (POST /auth/signup-claim). */
  claim?: string;
}

/** POST /auth/signup-claim: `verified` once the address is confirmed. Never a session: the owner signs in. */
export type SignupClaimResponse = { verified: false } | { verified: true; email: string };

/** POST /auth/verify-email: the address is confirmed. No session starts: the owner signs in. */
export interface VerifyEmailResponse {
  verified: true;
  email: string;
}

export interface RegisterInput {
  organizationName: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  password: string;
  /** The office's IANA time zone (reports, calendars). Outreach follows each lead's own zone. */
  timezone?: string;
}

export interface ChangePasswordInput {
  oldPassword: string;
  newPassword: string;
  confirmPassword: string;
}

export interface ResetPasswordInput {
  token: string;
  newPassword: string;
  confirmPassword: string;
}

export interface ErrorDetail {
  path: string;
  message: string;
}

export class ApiError extends Error {
  code: ErrorCode;
  status: number;
  details?: ErrorDetail[];

  constructor(code: ErrorCode, message: string, status: number, details?: ErrorDetail[]) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

/** What a customer reads when a request never reached us (offline, a dropped connection). */
export const NETWORK_MESSAGE = "We couldn't reach RealtyVA. Check your connection and try again.";

/**
 * NETWORK is ours, not the server's — the backend being unreachable is a
 * different problem from it rejecting the request, and the login form says so.
 */
const MESSAGES: Record<ErrorCode, string> = {
  VALIDATION_ERROR: 'Please check the highlighted fields and try again.',
  BAD_REQUEST: 'That request could not be completed.',
  INVALID_CREDENTIALS: 'That email and password combination is not correct.',
  LOGIN_LOCKED: 'Too many wrong passwords for this account. Try again in 15 minutes, or use Forgot password to set a new one.',
  // Switched off by the member's own office (Team › Deactivate) or by RealtyVA staff (a suspension, emailed why).
  ACCOUNT_INACTIVE: 'This account is turned off. Ask your office owner to reactivate it, or check your email for a message from RealtyVA.',
  UNAUTHENTICATED: 'Please sign in to continue.',
  TOKEN_EXPIRED: 'Your session has expired. Please sign in again.',
  SESSION_EXPIRED: 'Your session has expired. Please sign in again.',
  SESSION_REVOKED: 'You were signed out. Please sign in again.',
  REFRESH_TOKEN_MISSING: 'Please sign in to continue.',
  REFRESH_TOKEN_INVALID: 'Your session is no longer valid. Please sign in again.',
  REFRESH_TOKEN_REUSED: 'For your security you were signed out everywhere. Please sign in again.',
  REFRESH_TOKEN_RACE: 'Please try again.',
  EMAIL_TAKEN: 'An account with that email already exists.',
  FORBIDDEN: 'You do not have permission to do that.',
  NOT_FOUND: 'That page or resource does not exist.',
  CONFLICT: 'That conflicts with something that already exists.',
  RATE_LIMITED: 'Too many attempts in a short time. Please wait a few minutes and try again.',
  UPSTREAM_ERROR: 'A connected service (Telnyx, Calendly or your CRM) did not respond in time. Please try again in a moment.',
  PASSWORD_RESET_INVALID: 'This password reset link is invalid or has expired. Request a new one.',
  PASSWORD_RESET_UNAVAILABLE: 'Password reset by email is not available. Ask your administrator to reset your password.',
  EMAIL_NOT_VERIFIED: 'Confirm your email to sign in. We sent a link when you signed up.',
  EMAIL_VERIFICATION_INVALID: 'This verification link is invalid or has expired. Request a new one.',
  SIGNUP_CLAIM_INVALID: 'This sign-up can no longer sign in by itself. Sign in instead.',
  INTERNAL: 'Something went wrong on our end. Please try again.',
  NETWORK: NETWORK_MESSAGE,
  PLAN_LIMIT_REACHED: 'Your plan’s limit is reached. Upgrade to add more.',
  PLAN_UPGRADE_REQUIRED: 'This needs a higher plan.',
  BILLING_NOT_CONFIGURED: 'Billing is not set up on this server yet.',
  BILLING_PRICE_MISMATCH: 'This plan’s price is being updated. Please try again later.',
  PAYMENT_FAILED: 'The payment did not go through.',
  SUBSCRIPTION_EXISTS: 'Your organization already has a subscription.',
  SUBSCRIPTION_PENDING: 'Your payment is still being confirmed.',
  ACCESS_ENDED: 'Your free trial has ended. Book a demo to keep using RealtyVA.',
  ASSISTANT_UNAVAILABLE: 'The assistant is briefly unavailable. Try again in a minute.',
  INTEGRATION_NOT_CONFIGURED: 'This integration is not set up on the server yet. Ask your administrator.',
  INTEGRATION_UNAVAILABLE: 'The app did not respond. Please try again in a moment.',
  INTEGRATION_REQUEST_REJECTED: 'The app refused the request. Reconnect the account and try again.',
  INTEGRATION_UNSUPPORTED: 'RealtyVA does not support this integration yet.',
  NANGO_NOT_CONFIGURED: 'Integrations are not set up on this server yet. Ask your administrator.',
  AI_PERSONAL_KEYS_UNAVAILABLE: 'Personal API keys are not set up on this server yet. Please contact support.',
  AI_KEY_CHECK_UNAVAILABLE: 'Key checks are briefly unavailable. Try again in a minute.',
};

/** Codes whose server message is written for people and beats our generic one. */
const SERVER_WORDED: ErrorCode[] = [
  'BAD_REQUEST',
  'CONFLICT',
  'FORBIDDEN',
  'ACCESS_ENDED',
  'PLAN_LIMIT_REACHED',
  'PLAN_UPGRADE_REQUIRED',
  'BILLING_NOT_CONFIGURED',
  'PAYMENT_FAILED',
  'SUBSCRIPTION_EXISTS',
  'SUBSCRIPTION_PENDING',
  // A 503 whose words are written for the person ("try again in a minute").
  'ASSISTANT_UNAVAILABLE',
  'INTEGRATION_NOT_CONFIGURED',
  'INTEGRATION_UNAVAILABLE',
  'INTEGRATION_REQUEST_REJECTED',
  'INTEGRATION_UNSUPPORTED',
  'NANGO_NOT_CONFIGURED',
];

/**
 * Prefers the server's own wording where it is meant for the user: a field
 * message ("password must be longer than or equal to 8 characters") or a
 * business rule ("Old password is incorrect").
 */
export function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'VALIDATION_ERROR' && err.details?.length) {
      return err.details[0].message;
    }
    // A check the server words for the person ("… is not a phone number we can dial"): say it, not a generic line.
    if (err.code === 'VALIDATION_ERROR' && err.message && err.status < 500) return err.message;
    if (SERVER_WORDED.includes(err.code) && err.message) return err.message;
    // A code this client predates (a newer server's): its own message is the best there is.
    if (!(err.code in MESSAGES) && err.message && err.status < 500) return err.message;
    return MESSAGES[err.code] ?? MESSAGES.INTERNAL;
  }
  return MESSAGES.INTERNAL;
}

/**
 * What a toast says for a failed action on pages whose server errors are already written for people
 * (the phone line, numbers, Call Assistant): the server's own sentence, which says what is wrong and
 * what to do. A crash ("Internal server error"), a dropped connection or an error with no words gets
 * our clear line, or `fallback` when the page has a more exact one ("Could not save the tool.").
 */
export function errorText(err: unknown, fallback?: string): string {
  if (err instanceof ApiError) {
    if (err.code === 'NETWORK' || err.code === 'RATE_LIMITED') return MESSAGES[err.code];
    const crash = err.code === 'INTERNAL' || /^internal server error$/i.test(err.message ?? '');
    if (err.message && !crash) return err.message;
    return fallback ? `${fallback.replace(/[.\s]+$/, '')}. ${MESSAGES.INTERNAL}` : MESSAGES.INTERNAL;
  }
  return fallback ?? MESSAGES.INTERNAL;
}

/**
 * A failure that may well pass if tried again as it is: no connection, a server error or a rate
 * limit. Anything else is the server saying the request itself cannot succeed (a used link, a
 * missing permission), which retrying will not change.
 */
export function isTransient(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false;
  return err.code === 'NETWORK' || err.code === 'RATE_LIMITED' || err.status >= 500;
}

/**
 * The same request, its failure re-worded for the person (messageFor). For code that shows only an
 * error's message, such as useLiveQuery's `error`; the code, status and details are kept.
 */
export async function friendly<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (err) {
    throw err instanceof ApiError
      ? new ApiError(err.code, messageFor(err), err.status, err.details)
      : new ApiError('INTERNAL', messageFor(err), 0);
  }
}

const capitalise = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Turns any error body the backend can produce into an ApiError:
 *  - auth errors:        { statusCode, message, code }
 *  - validation errors:  { statusCode: 400, message: string[], error }
 *  - other Nest errors:  { statusCode, message, error }
 *  - legacy envelope:    { error: { code, message, details } }
 */
export function decodeError(status: number, payload: unknown): ApiError {
  const body = (payload ?? {}) as {
    code?: unknown;
    message?: unknown;
    error?: unknown;
  };

  if (body.error && typeof body.error === 'object') {
    const legacy = body.error as { code?: string; message?: string; details?: ErrorDetail[] };
    const code = (legacy.code ?? 'INTERNAL') as ErrorCode;
    return new ApiError(code, legacy.message ?? MESSAGES[code] ?? MESSAGES.INTERNAL, status, legacy.details);
  }

  const messages = Array.isArray(body.message)
    ? body.message.filter((m): m is string => typeof m === 'string')
    : [];
  const message = typeof body.message === 'string' ? body.message : messages[0];

  let code: ErrorCode;
  if (typeof body.code === 'string') {
    code = body.code as ErrorCode;
  } else if (status === 400) {
    code = messages.length ? 'VALIDATION_ERROR' : 'BAD_REQUEST';
  } else if (status === 401) {
    code = 'UNAUTHENTICATED';
  } else if (status === 403) {
    code = 'FORBIDDEN';
  } else if (status === 404) {
    code = 'NOT_FOUND';
  } else if (status === 409) {
    code = message && /email/i.test(message) ? 'EMAIL_TAKEN' : 'CONFLICT';
  } else if (status === 429) {
    code = 'RATE_LIMITED';
  } else {
    code = 'INTERNAL';
  }

  const details = messages.length ? messages.map((m) => ({ path: '', message: capitalise(m) })) : undefined;
  return new ApiError(code, message ? capitalise(message) : MESSAGES[code] ?? MESSAGES.INTERNAL, status, details);
}

// --- Access token (memory only) ---------------------------------------------

let accessToken: string | null = null;
let accessTokenExpiresAt = 0;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

/** Why the last session ended, for the login page to explain. Read once. */
export type SessionEndReason = 'expired' | 'security' | 'password_changed' | 'password_set' | 'signed_out_everywhere' | 'suspended';
let endReason: SessionEndReason | null = null;

export const consumeSessionEndReason = (): SessionEndReason | null => {
  const reason = endReason;
  endReason = null;
  return reason;
};

type ChannelMessage =
  | { type: 'token'; token: string; expiresAt: number }
  | { type: 'ended'; reason: SessionEndReason | null };

let channel: BroadcastChannel | null | undefined;
const getChannel = (): BroadcastChannel | null => {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('ep-auth');
  } catch {
    channel = null;
  }
  // Node (tests) would otherwise keep the process alive for the channel.
  (channel as { unref?: () => void } | null)?.unref?.();
  channel?.addEventListener('message', (event: MessageEvent<ChannelMessage>) => {
    const message = event.data;
    if (message?.type === 'token') {
      // Another tab refreshed the shared session: use its token instead of
      // spending (and rotating) the refresh cookie again.
      if (hasStoredSession()) adoptToken(message.token, message.expiresAt);
    } else if (message?.type === 'ended') {
      // Same browser, same cookie: a sign-out in one tab is a sign-out in all.
      dropSession(message.reason, false);
    }
  });
  return channel;
};

const broadcast = (message: ChannelMessage): void => {
  try {
    getChannel()?.postMessage(message);
  } catch {
    /* other tabs will find out on their next refresh */
  }
};

export const getToken = (): string | null => accessToken;

function adoptToken(token: string, expiresAt?: string | number | Date): void {
  accessToken = token;
  const parsed = expiresAt === undefined ? NaN : new Date(expiresAt).getTime();
  accessTokenExpiresAt = Number.isFinite(parsed) ? parsed : Date.now() + DEFAULT_ACCESS_TTL_MS;
  scheduleRefresh();
}

/**
 * Keeps the access token fresh while the tab is open, so requests rarely meet
 * an expired token. Only for a real session (the hint is set): a token set by a
 * test, or one left over from a session already ended, gets no timer.
 */
function scheduleRefresh(): void {
  clearTimeout(refreshTimer);
  if (!accessToken || !hasStoredSession()) return;
  // A little jitter so tabs that loaded together do not all wake together.
  const wait = Math.max(accessTokenExpiresAt - Date.now() - REFRESH_AHEAD_MS - Math.random() * 10_000, 5_000);
  refreshTimer = setTimeout(() => void refreshAccessToken().catch(() => {}), wait);
}

/** Starts the in-memory session with a token from login or register. */
export const setToken = (token: string, expiresAt?: string | Date): void => {
  adoptToken(token, expiresAt);
};

/** Records that a session exists in this browser, and whether "keep me signed in" was chosen. */
export const rememberSession = (keepSignedIn: boolean): void => {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ keepSignedIn }));
  } catch {
    /* the session simply will not survive a reload */
  }
  scheduleRefresh();
};

function readSession(): { keepSignedIn: boolean } | null {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as { keepSignedIn?: unknown };
    return { keepSignedIn: parsed.keepSignedIn === true };
  } catch {
    return null;
  }
}

export const hasStoredSession = (): boolean => readSession() !== null;

/**
 * "View as: Agent" (profile menu), for an Owner who also takes leads: while it is on, every request
 * says so and the server answers as it would an agent (their own leads only). A view, not a secret:
 * the server ignores it for anyone who does not hold both roles. Remembered per browser until sign-out.
 */
export const VIEW_AS_KEY = 'ep_view_as';
export const VIEW_AS_HEADER = 'X-View-As';

export const getViewAs = (): 'agent' | null => {
  try {
    return localStorage.getItem(VIEW_AS_KEY) === 'agent' ? 'agent' : null;
  } catch {
    return null;
  }
};

export const setViewAs = (view: 'agent' | null): void => {
  try {
    if (view) localStorage.setItem(VIEW_AS_KEY, view);
    else localStorage.removeItem(VIEW_AS_KEY);
  } catch {
    /* the choice just will not be remembered */
  }
};

/** Changes the view. What was cached under the other view (the leads list) goes with it. */
export const switchViewAs = (view: 'agent' | null): void => {
  setViewAs(view);
  clearAccountCache();
};

/** The header for a signed-in request; nothing in the normal view. */
export const viewHeaders = (): Record<string, string> => (getViewAs() ? { [VIEW_AS_HEADER]: 'agent' } : {});

function dropSession(reason: SessionEndReason | null, announce: boolean): void {
  const hadSession = accessToken !== null || hasStoredSession();
  // The next sign-in (maybe someone else's) starts in the normal view.
  setViewAs(null);
  accessToken = null;
  accessTokenExpiresAt = 0;
  clearTimeout(refreshTimer);
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    /* nothing to clear */
  }
  // Signed out (here, in another tab, or by expiry): the cached leads go with the session.
  clearAccountCache();
  if (reason) endReason = reason;
  if (announce && hadSession) broadcast({ type: 'ended', reason });
  // React holds the session in state and nothing re-reads storage until a
  // reload. AuthProvider listens for this and resets, so a session that dies
  // mid-use lands on the login page instead of on a shell that 401s.
  try {
    window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
  } catch {
    /* no window (tests, SSR): the token is still gone, which is the point */
  }
}

/** Ends the session in this tab and every other tab of this browser. */
export const clearToken = (reason: SessionEndReason | null = null): void => dropSession(reason, true);

/**
 * Whether a session restore should be attempted on boot. The session lasts
 * until its token expires; there is no idle timeout.
 */
export const restorableSession = (): boolean => hasStoredSession();

// --- Refresh -----------------------------------------------------------------

/** Codes that mean "this session is finished" rather than "this request failed". */
const SESSION_ENDING_CODES: string[] = [
  'UNAUTHENTICATED',
  'TOKEN_EXPIRED',
  'SESSION_EXPIRED',
  'SESSION_REVOKED',
  'REFRESH_TOKEN_MISSING',
  'REFRESH_TOKEN_INVALID',
  'REFRESH_TOKEN_REUSED',
];

const reasonFor = (code?: string): SessionEndReason =>
  code === 'REFRESH_TOKEN_REUSED' ? 'security' : 'expired';

/** Fired when the server refuses a change because the free trial ended; AccessNotice shows the lock screen. */
export const ACCESS_ENDED_EVENT = 'ep:access-ended';

/**
 * The one place a dead session is recognised, for every fetch wrapper in the
 * app: apiFetch here, api/client.ts and lib/liveEvents.ts.
 *
 * A 403 is a permission error on a perfectly good session and never ends it —
 * except ACCOUNT_INACTIVE, which says the account itself is switched off.
 * INVALID_CREDENTIALS is a 401 from the login form, where there is no session
 * to end. Returns whether the session was ended.
 */
export function endSessionIfUnauthenticated(status: number, code?: string): boolean {
  if (status === 403 && code === 'ACCOUNT_INACTIVE') {
    clearToken('suspended');
    return true;
  }
  // Every fetch wrapper passes its failures through here, so this is also where a refused change is noticed.
  if (status === 403 && code === 'ACCESS_ENDED') {
    window.dispatchEvent(new Event(ACCESS_ENDED_EVENT));
    return false;
  }
  if (status !== 401) return false;
  // A 401 whose body we could not read (a proxy's HTML error page) is still a
  // rejected token: fail towards the login page rather than towards a loop.
  if (code !== undefined && !SESSION_ENDING_CODES.includes(code)) return false;

  clearToken(reasonFor(code));
  return true;
}

let inflightRefresh: Promise<string> | null = null;

/**
 * Exchanges the refresh cookie for a new access token. Concurrent callers in
 * this tab share one request; other tabs wait on the same lock.
 */
export function refreshAccessToken(): Promise<string> {
  if (!inflightRefresh) {
    const tokenBefore = accessToken;
    inflightRefresh = withRefreshLock(() => doRefresh(tokenBefore)).finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

async function withRefreshLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks ? locks.request('ep-auth-refresh', task) : task();
}

const isFresh = (): boolean => accessToken !== null && accessTokenExpiresAt - Date.now() > REFRESH_AHEAD_MS;

async function doRefresh(tokenBefore: string | null, attempt = 1): Promise<string> {
  // While this tab waited for the lock, another tab may have refreshed and
  // broadcast a new token. Using it saves a rotation.
  if (accessToken && accessToken !== tokenBefore && isFresh()) return accessToken;

  let response: Response;
  try {
    response = await fetch(`${BASE}/api/auth/refresh`, { method: 'POST', credentials: 'include' });
  } catch {
    throw new ApiError('NETWORK', MESSAGES.NETWORK, 0);
  }
  const payload = await readJson(response);

  if (!response.ok) {
    const error = decodeError(response.status, payload);
    // Two refreshes crossed (only possible without Web Locks): the other one
    // won and set the new cookie. Trying again sends that cookie.
    if (error.code === 'REFRESH_TOKEN_RACE' && attempt === 1) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      return doRefresh(tokenBefore, attempt + 1);
    }
    endSessionIfUnauthenticated(response.status, error.code);
    throw error;
  }

  const tokens = payload as AuthTokens;
  adoptToken(tokens.accessToken, tokens.accessTokenExpiresAt);
  broadcast({ type: 'token', token: tokens.accessToken, expiresAt: accessTokenExpiresAt });
  return tokens.accessToken;
}

/**
 * The access token to send now: refreshed first if it is missing or about to
 * expire and a session exists. Null when signed out. A network failure during
 * the refresh returns whatever token there is and lets the request fail itself.
 */
export async function getFreshToken(): Promise<string | null> {
  if (isFresh()) return accessToken;
  if (!hasStoredSession()) return accessToken;
  try {
    return await refreshAccessToken();
  } catch (error) {
    if (error instanceof ApiError && error.code === 'NETWORK') return accessToken;
    return null;
  }
}

// --- Requests ----------------------------------------------------------------

async function readJson(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export async function apiFetch<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    auth?: boolean;
    /** Use this token instead of the session's (sign-out with a captured token). */
    token?: string | null;
    /** Send and accept cookies cross-origin (the Calendly sign-in sets one). */
    withCookies?: boolean;
  } = {},
): Promise<T> {
  const { method = 'GET', body, auth = false } = options;
  // Only /auth needs the refresh cookie; everything else authenticates by header.
  const credentials: RequestCredentials =
    options.withCookies || path.startsWith('/auth/') ? 'include' : 'same-origin';

  const send = async (token: string | null): Promise<Response> => {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) Object.assign(headers, { Authorization: `Bearer ${token}` }, viewHeaders());
    try {
      return await fetch(`${BASE}/api${path}`, {
        method,
        headers,
        credentials,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError('NETWORK', MESSAGES.NETWORK, 0);
    }
  };

  const explicitToken = options.token !== undefined;
  let response = await send(explicitToken ? options.token ?? null : auth ? await getFreshToken() : null);
  let payload = await readJson(response);

  // The access token expired between the freshness check and the server (clock
  // skew, a laptop waking from sleep): refresh once and replay the request.
  if (auth && !explicitToken && response.status === 401 && hasStoredSession()) {
    const first = decodeError(response.status, payload);
    if (first.code === 'TOKEN_EXPIRED') {
      const token = await refreshAccessToken();
      response = await send(token);
      payload = await readJson(response);
    }
  }

  if (!response.ok) {
    const error = decodeError(response.status, payload);
    if (auth) endSessionIfUnauthenticated(response.status, error.code);
    throw error;
  }

  return payload as T;
}

/**
 * A multipart upload on the session, with upload progress — which fetch cannot
 * report, so this one call uses XMLHttpRequest. Same envelope, same session
 * handling as apiFetch. `onProgress` gets the fraction sent so far, 0 to 1.
 */
export function apiUpload<T>(path: string, body: FormData, onProgress?: (fraction: number) => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${BASE}/api${path}`);
    const token = getToken();
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    if (token && getViewAs()) xhr.setRequestHeader(VIEW_AS_HEADER, 'agent');
    xhr.upload.onprogress = (e) => {
      if (onProgress && e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total));
    };
    xhr.onerror = () => reject(new ApiError('NETWORK', MESSAGES.NETWORK, 0));
    xhr.onabort = () => reject(new ApiError('NETWORK', MESSAGES.NETWORK, 0));
    xhr.onload = () => {
      let payload: unknown = null;
      try {
        payload = xhr.responseText ? JSON.parse(xhr.responseText) : null;
      } catch {
        /* fall through to the generic error below */
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(payload as T);
        return;
      }
      const envelope = (payload as { error?: { code?: string; message?: string; details?: ErrorDetail[] } } | null)?.error;
      const code = (envelope?.code ?? 'INTERNAL') as ErrorCode;
      endSessionIfUnauthenticated(xhr.status, code);
      reject(new ApiError(code, envelope?.message ?? MESSAGES[code] ?? MESSAGES.INTERNAL, xhr.status, envelope?.details));
    };
    xhr.send(body);
  });
}

export const api = {
  /** Creates the organization (with Owner and Agent roles) and signs its owner in. */
  register: (body: RegisterInput) =>
    apiFetch<AuthSessionResponse | VerificationPendingResponse>('/auth/register', { method: 'POST', body }),

  /** Verifies the address only; the owner then signs in. */
  verifyEmail: (token: string) =>
    apiFetch<VerifyEmailResponse>('/auth/verify-email', { method: 'POST', body: { token } }),

  /** The sign-up tab asking whether its address is confirmed yet. */
  signupClaim: (claim: string) =>
    apiFetch<SignupClaimResponse>('/auth/signup-claim', { method: 'POST', body: { claim } }),

  /** Answers the same whether or not the email has an account waiting. */
  resendVerification: (email: string) =>
    apiFetch<{ success: true; message: string }>('/auth/resend-verification', { method: 'POST', body: { email } }),

  login: (body: { email: string; password: string; keepSignIn: boolean }) =>
    apiFetch<AuthSessionResponse>('/auth/login', { method: 'POST', body }),

  me: () => apiFetch<MeResponse>('/auth/me', { auth: true }),

  /** Revokes this browser's session; the server also clears the refresh cookie. */
  logout: (token?: string | null) =>
    apiFetch<{ success: true }>('/auth/logout', { method: 'POST', auth: true, token }),

  /** Revokes every session of this user, on every device. */
  logoutAll: () => apiFetch<{ success: true }>('/auth/logout-all', { method: 'POST', auth: true }),

  /** Succeeds by signing the user out everywhere, this browser included. */
  changePassword: (body: ChangePasswordInput) =>
    apiFetch<{ success: true }>('/auth/change-password', { method: 'POST', auth: true, body }),

  /** Answers the same whether or not the email has an account. */
  forgotPassword: (email: string) =>
    apiFetch<{ success: true; message: string }>('/auth/forgot-password', { method: 'POST', body: { email } }),

  validateResetToken: (token: string) =>
    apiFetch<{ valid: true; expiresAt: string }>('/auth/reset-password/validate', { method: 'POST', body: { token } }),

  /** Succeeds by signing the user out everywhere, this browser included. */
  resetPassword: (body: ResetPasswordInput) =>
    apiFetch<{ success: true }>('/auth/reset-password', { method: 'POST', body }),

  /** The homepage's "Call me now": RealtyVA's AI calls this number once, like a new lead. */
  demoCall: (body: DemoCallInput) => apiFetch<{ success: true }>('/demo-call', { method: 'POST', body }),
  /** The scenarios the demo call form offers, in order (the first is the default): from demo_scenarios. */
  demoScenarios: () => apiFetch<{ scenarios: DemoScenarioOption[] }>('/demo-call/scenarios'),
};

/** One demo call scenario as the form shows it. */
export interface DemoScenarioOption {
  slug: string;
  label: string;
  /** One short line under the option's name in the dropdown. */
  summary?: string;
  description: string;
  /** What the visitor might say on the call. */
  example: string;
  /** An icon name (scenarioIcon); an unknown one shows a phone. */
  icon: string;
}

export interface DemoCallInput {
  firstName: string;
  lastName?: string;
  /** The visitor's company: the AI calls on its behalf. */
  company?: string;
  /** The picked scenario's slug; left out, the server uses its default. */
  scenario?: string;
  /** With the country code. */
  phone: string;
  email?: string;
  /** Hidden field; people leave it empty. */
  website?: string;
  /** Cloudflare Turnstile's token, when the site has a site key. */
  captchaToken?: string;
}
