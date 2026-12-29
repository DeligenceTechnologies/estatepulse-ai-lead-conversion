import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api as clientApi } from '../api/client';
import {
  ApiError,
  NETWORK_MESSAGE,
  SESSION_ENDED_EVENT,
  api,
  clearToken,
  consumeSessionEndReason,
  decodeError,
  friendly,
  getToken,
  hasStoredSession,
  isTransient,
  messageFor,
  refreshAccessToken,
  rememberSession,
  restorableSession,
  setToken,
} from './api';
import { pump } from './liveEvents';

/**
 * Which HTTP failures end the session (across all three fetch wrappers), how
 * the refresh cookie is used, and the boot-time restore decision.
 *
 * Runs on plain node globals rather than a DOM environment - the code under
 * test needs a key-value store and an event target, and a jsdom dependency to
 * supply them would be the larger half of this file.
 */
const store = new Map<string, string>();

const stubStorage = (): void => {
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('window', new EventTarget());
};
stubStorage();

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** An auth error exactly as the backend's authError() writes it. */
const authError = (status: number, code: string): Response => json(status, { statusCode: status, message: 'nope', code });

const tokens = (token: string) => ({
  accessToken: token,
  accessTokenExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
  refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});

/** Every call gets a fresh Response: a body can only be read once. */
const stubFetch = (make: (url: string) => Response): ReturnType<typeof vi.fn> => {
  const fetchMock = vi.fn(async (url: string) => make(url));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};

beforeEach(() => {
  store.clear();
  setToken('a-live-token');
  consumeSessionEndReason();
});

afterEach(() => {
  clearToken();
  vi.unstubAllGlobals();
  // unstubAllGlobals cleared the storage/window stubs too.
  stubStorage();
});

describe('decodeError', () => {
  it('reads the auth error code', () => {
    expect(decodeError(401, { statusCode: 401, message: 'x', code: 'TOKEN_EXPIRED' }).code).toBe('TOKEN_EXPIRED');
  });

  it('turns class-validator messages into a validation error', () => {
    const error = decodeError(400, { statusCode: 400, message: ['phone should not be empty'], error: 'Bad Request' });
    expect(error.code).toBe('VALIDATION_ERROR');
    expect(messageFor(error)).toBe('Phone should not be empty');
  });

  it("shows the server's own words for a validation error without field details", () => {
    const error = decodeError(400, { error: { code: 'VALIDATION_ERROR', message: '"5125550100" is not a phone number we can dial.' } });
    expect(messageFor(error)).toBe('"5125550100" is not a phone number we can dial.');
  });

  it('keeps a business-rule message for the user', () => {
    const error = decodeError(400, { statusCode: 400, message: 'Old password is incorrect' });
    expect(messageFor(error)).toBe('Old password is incorrect');
  });

  it("shows the assistant's own words when it is briefly unavailable (a 503)", () => {
    const error = decodeError(503, { error: { code: 'ASSISTANT_UNAVAILABLE', message: 'The assistant is briefly unavailable. Try again in a minute.' } });
    expect(messageFor(error)).toBe('The assistant is briefly unavailable. Try again in a minute.');
  });

  it('recognises a taken email', () => {
    expect(decodeError(409, { statusCode: 409, message: 'User with this email already exists' }).code).toBe('EMAIL_TAKEN');
  });
});

describe('lib/api apiFetch', () => {
  it('ends a session the server no longer accepts', async () => {
    stubFetch(() => authError(401, 'SESSION_REVOKED'));

    await expect(api.me()).rejects.toThrow();
    expect(getToken()).toBeNull();
  });

  it('keeps the token on a failed login attempt', async () => {
    // INVALID_CREDENTIALS is a 401 as well; it ends nothing.
    stubFetch(() => authError(401, 'INVALID_CREDENTIALS'));

    await expect(api.login({ email: 'a@b.test', password: 'wrong', keepSignIn: false })).rejects.toThrow();
    expect(getToken()).toBe('a-live-token');
  });

  it('announces the ended session so the UI can leave the authed shell', async () => {
    stubFetch(() => authError(401, 'UNAUTHENTICATED'));
    const heard = vi.fn();
    window.addEventListener(SESSION_ENDED_EVENT, heard);

    await expect(api.me()).rejects.toThrow();
    expect(heard).toHaveBeenCalledOnce();
  });

  it('refreshes an expired access token and replays the request', async () => {
    rememberSession(false);
    let meCalls = 0;
    stubFetch((url) => {
      if (url.endsWith('/api/auth/refresh')) return json(200, tokens('a-new-token'));
      meCalls += 1;
      return meCalls === 1 ? authError(401, 'TOKEN_EXPIRED') : json(200, { id: 'u1' });
    });

    await expect(api.me()).resolves.toEqual({ id: 'u1' });
    expect(getToken()).toBe('a-new-token');
  });

  it('ends the session when the refresh itself is rejected', async () => {
    rememberSession(false);
    stubFetch((url) =>
      url.endsWith('/api/auth/refresh') ? authError(401, 'REFRESH_TOKEN_REUSED') : authError(401, 'TOKEN_EXPIRED'),
    );

    await expect(api.me()).rejects.toThrow();
    expect(getToken()).toBeNull();
    expect(hasStoredSession()).toBe(false);
    expect(consumeSessionEndReason()).toBe('security');
  });
});

describe('refreshAccessToken', () => {
  it('shares one request between concurrent callers', async () => {
    // Two refreshes with the same cookie would look like token theft to the
    // server and end every session of the user.
    rememberSession(false);
    const fetchMock = stubFetch(() => json(200, tokens('a-new-token')));

    const [a, b] = await Promise.all([refreshAccessToken(), refreshAccessToken()]);

    expect(a).toBe('a-new-token');
    expect(b).toBe('a-new-token');
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it('sends the refresh cookie', async () => {
    rememberSession(false);
    const fetchMock = stubFetch(() => json(200, tokens('a-new-token')));

    await refreshAccessToken();

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', credentials: 'include' });
  });
});

describe('api/client request', () => {
  it('clears the token on an authentication 401', async () => {
    stubFetch(() => authError(401, 'SESSION_EXPIRED'));

    await expect(clientApi.health()).rejects.toThrow();
    expect(getToken()).toBeNull();
  });

  it('clears the token on a 401 whose body is not readable', async () => {
    // A proxy's HTML error page. Still a rejected token.
    stubFetch(() => new Response('<html>401</html>', { status: 401 }));

    await expect(clientApi.health()).rejects.toThrow();
    expect(getToken()).toBeNull();
  });

  it.each([
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL'],
  ])('keeps the session on %i %s', async (status, code) => {
    stubFetch(() => authError(status, code));

    await expect(clientApi.health()).rejects.toThrow();
    expect(getToken()).toBe('a-live-token');
  });

  it('ends the session when the account is switched off', async () => {
    stubFetch(() => authError(403, 'ACCOUNT_INACTIVE'));

    await expect(clientApi.health()).rejects.toThrow();
    expect(getToken()).toBeNull();
  });

  it('keeps the session when the API is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('failed to fetch')));

    await expect(clientApi.health()).rejects.toThrow();
    expect(getToken()).toBe('a-live-token');
  });
});

describe('lib/liveEvents pump', () => {
  const noop = (): void => {};

  it('clears the token when the stream rejects the session', async () => {
    stubFetch(() => new Response(null, { status: 401 }));

    await expect(pump(new AbortController().signal, noop, noop)).rejects.toThrow('session rejected');
    expect(getToken()).toBeNull();
  });

  it('keeps the token when the stream returns 403', async () => {
    stubFetch(() => new Response(null, { status: 403 }));

    await expect(pump(new AbortController().signal, noop, noop)).rejects.toThrow('session rejected');
    expect(getToken()).toBe('a-live-token');
  });

  it('keeps the token when the stream fails for any other reason', async () => {
    stubFetch(() => new Response(null, { status: 502 }));

    await expect(pump(new AbortController().signal, noop, noop)).rejects.toThrow('stream failed');
    expect(getToken()).toBe('a-live-token');
  });
});

/** The boot check AuthProvider makes before it spends the refresh cookie. */
describe('lib/api restorableSession', () => {
  it('restores a stored session', () => {
    rememberSession(false);

    expect(restorableSession()).toBe(true);
  });

  it('reports nothing to restore when there is no session', () => {
    clearToken();

    expect(restorableSession()).toBe(false);
  });
});

/** A shared computer: the next person must not find the last one's leads in storage. */
describe('lib/api sign-out clears the cached account data', () => {
  it('removes the cached leads and keeps preferences', () => {
    rememberSession(true);
    store.set('ep_leads', '[{"name":"Aditya"}]');
    store.set('ep_conversations', '{}');
    store.set('ep_audit_logs', '[]');
    store.set('ep_appearance', '{"mode":"dark"}');

    clearToken();

    expect(store.has('ep_leads')).toBe(false);
    expect(store.has('ep_conversations')).toBe(false);
    expect(store.has('ep_audit_logs')).toBe(false);
    expect(store.get('ep_appearance')).toBe('{"mode":"dark"}');
  });

  it('also clears it when the server ends the session', async () => {
    store.set('ep_leads', '[{"name":"Aditya"}]');
    stubFetch(() => authError(401, 'SESSION_EXPIRED'));

    await expect(clientApi.health()).rejects.toThrow();

    expect(getToken()).toBeNull();
    expect(store.has('ep_leads')).toBe(false);
  });
});

/** What a customer reads when a request fails on the way: never developer notes about ports or backends. */
describe('lib/api network failures', () => {
  const offline = () => vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
  const developerWords = /backend|port \d|API is running|start the/i;

  it('says it in customer words from apiFetch', async () => {
    offline();
    const error = await api.validateResetToken('t').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('NETWORK');
    expect(messageFor(error)).toBe("We couldn't reach RealtyVA. Check your connection and try again.");
    expect(messageFor(error)).not.toMatch(developerWords);
  });

  it('says the same from the api/client wrapper', async () => {
    offline();
    const error = await clientApi.health().catch((e: unknown) => e);
    expect((error as Error).message).toBe(NETWORK_MESSAGE);
    expect((error as Error).message).not.toMatch(developerWords);
  });

  it('words a bare server failure from api/client for people', async () => {
    stubFetch(() => new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await clientApi.health().catch((e: unknown) => e);
    expect((error as Error).message).toBe('Something went wrong on our end. Please try again.');
  });
});

describe('lib/api isTransient', () => {
  it('is true for failures worth trying again as they are', () => {
    expect(isTransient(new ApiError('NETWORK', NETWORK_MESSAGE, 0))).toBe(true);
    expect(isTransient(decodeError(500, { statusCode: 500, message: 'Internal server error' }))).toBe(true);
    expect(isTransient(decodeError(503, { error: { code: 'ASSISTANT_UNAVAILABLE', message: 'x' } }))).toBe(true);
    expect(isTransient(decodeError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' }))).toBe(true);
  });

  it('is false when the server says the request itself cannot succeed', () => {
    expect(isTransient(decodeError(400, { statusCode: 400, message: 'x', code: 'PASSWORD_RESET_INVALID' }))).toBe(false);
    expect(isTransient(decodeError(400, { statusCode: 400, message: 'x', code: 'EMAIL_VERIFICATION_INVALID' }))).toBe(false);
    expect(isTransient(decodeError(403, { statusCode: 403, message: 'Forbidden resource' }))).toBe(false);
    expect(isTransient(new Error('boom'))).toBe(false);
  });
});

describe('lib/api friendly', () => {
  it('passes the answer through', async () => {
    await expect(friendly(Promise.resolve(42))).resolves.toBe(42);
  });

  it("re-words a failure for people and keeps what it was", async () => {
    const raw = decodeError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' });
    const error = await friendly(Promise.reject(raw)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).message).toBe('Too many attempts in a short time. Please wait a few minutes and try again.');
    expect((error as ApiError).code).toBe('RATE_LIMITED');
    expect((error as ApiError).status).toBe(429);
    // Wording it twice changes nothing.
    expect(messageFor(error)).toBe((error as ApiError).message);
  });

  it('keeps a message the server wrote for people', async () => {
    const raw = decodeError(403, { statusCode: 403, message: 'You do not have permission to perform this action.' });
    const error = await friendly(Promise.reject(raw)).catch((e: unknown) => e);
    expect((error as ApiError).message).toBe('You do not have permission to perform this action.');
  });

  it('turns a code error into a plain one', async () => {
    const error = await friendly(Promise.reject(new TypeError("Cannot read properties of undefined (reading 'map')"))).catch((e: unknown) => e);
    expect((error as ApiError).message).toBe('Something went wrong on our end. Please try again.');
  });
});
