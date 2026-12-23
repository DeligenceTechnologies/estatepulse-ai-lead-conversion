/**
 * The admin console's only link to the backend.
 *
 * There is no sign-in form here. Staff sign in on the RealtyVA website; the backend sets its
 * httpOnly refresh cookie, and the website sends admins (permission `platform.admin`) here. This
 * app then calls /api/auth/refresh with that same cookie to get an access token, kept in memory only.
 *
 *  - Dev: vite.config.ts proxies /api to the backend, like the website does, and cookies are not
 *    per port. The website's dev server also serves this app at localhost:3000/admin (one origin).
 *  - Production: served at realtyva.ai/admin/, the website's own origin, so CORS_ORIGINS needs
 *    nothing new. VITE_API_URL is the API origin (.env.production).
 *
 * The backend rotates the refresh token on every use and treats a replayed old one as theft, so
 * refreshes never overlap: one in-flight promise per tab, and a Web Lock across this app's tabs.
 */

const BASE: string = import.meta.env.VITE_API_URL ?? '';

/** The RealtyVA website, where staff sign in. */
export const WEBSITE_URL: string = (
  import.meta.env.VITE_APP_URL ||
  // Same origin as the website (realtyva.ai/admin/); only `npm run dev` here on its own port is not.
  (import.meta.env.DEV && window.location.port === '3100' ? 'http://localhost:3000' : window.location.origin)
).replace(/\/+$/, '');

export const WEBSITE_LOGIN_URL = `${WEBSITE_URL}/login`;

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface AdminMe {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  status: string;
  lastLoginAt: string | null;
  createdAt: string;
  role: 'admin';
}

export type AdminAccount = Omit<AdminMe, 'role'>;

let accessToken: string | null = null;
let inFlight: Promise<void> | null = null;

async function readError(res: Response): Promise<ApiError> {
  let body: {code?: unknown; message?: unknown} = {};
  try {
    const json = (await res.json()) as typeof body & {error?: unknown};
    // The backend's AppError answers {error: {code, message}}; Nest's own errors are flat.
    body = json.error && typeof json.error === 'object' ? json.error : json;
  } catch {
    /* not JSON (a proxy error page) */
  }
  const message = Array.isArray(body.message) ? String(body.message[0]) : typeof body.message === 'string' ? body.message : res.statusText;
  const code = typeof body.code === 'string' ? body.code : res.status === 403 ? 'FORBIDDEN' : res.status === 401 ? 'UNAUTHENTICATED' : 'ERROR';
  return new ApiError(res.status, code, message || 'Request failed');
}

async function send(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${BASE}/api${path}`, {...init, credentials: 'include'});
  } catch {
    throw new ApiError(0, 'NETWORK', "Couldn't reach the RealtyVA server. Check your connection and try again.");
  }
}

async function doRefresh(): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    const res = await send('/auth/refresh', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'});
    if (res.ok) {
      accessToken = ((await res.json()) as {accessToken: string}).accessToken;
      return;
    }
    const error = await readError(res);
    // Another tab (here or on the website) rotated the cookie at the same moment: the new one is in the jar now.
    if (error.code === 'REFRESH_TOKEN_RACE' && attempt < 2) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    accessToken = null;
    throw error;
  }
}

/** Gets a fresh access token from the refresh cookie. Never two at once. */
export function refreshSession(): Promise<void> {
  if (!inFlight) {
    const run = () => doRefresh();
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    inFlight = (locks ? locks.request('rva-admin-refresh', run) : run()).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/** An authenticated call; an expired access token is refreshed and the call made once more. */
export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!accessToken) await refreshSession();
  const call = () =>
    send(path, {
      ...init,
      headers: {...(init.body ? {'Content-Type': 'application/json'} : {}), ...init.headers, Authorization: `Bearer ${accessToken}`},
    });
  let res = await call();
  if (res.status === 401) {
    await refreshSession();
    res = await call();
  }
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export const adminApi = {
  me: () => apiFetch<AdminMe>('/admin/me'),
  listAdmins: () => apiFetch<AdminAccount[]>('/admin/admins'),
  createAdmin: (input: {email: string; firstName: string; lastName: string; password: string}) =>
    apiFetch<AdminAccount>('/admin/admins', {method: 'POST', body: JSON.stringify(input)}),
};

/** Ends this session on the server (the website's too: it is the same one). Best effort. */
export async function logout(): Promise<void> {
  const token = accessToken;
  accessToken = null;
  if (!token) return;
  try {
    await send('/auth/logout', {method: 'POST', headers: {Authorization: `Bearer ${token}`}});
  } catch {
    /* the session still expires on its own */
  }
}
