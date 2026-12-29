import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  ApiError,
  NETWORK_MESSAGE,
  ACCESS_REFUSED_EVENT,
  SESSION_ENDED_EVENT,
  api,
  clearToken,
  getToken,
  refreshAccessToken,
  rememberSession,
  restorableSession,
  setToken,
  type AuthOrganization,
  type AuthRole,
  type AuthSessionResponse,
  type AuthUser,
  type ChangePasswordInput,
  type MeResponse,
  type RegisterInput,
} from '../lib/api';
import type { Access } from '../lib/access';
import { isPlatformAdmin, openAdminConsole } from '../lib/adminConsole';
import { setDisplayTimeZone } from '../lib/datetime';
import { announceVerified } from '../lib/verifyHandoff';
import { SIGNED_OUT } from '../lib/navigationGuard';

type AuthStatus = 'loading' | 'authed' | 'anon';

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  organization: AuthOrganization | null;
  /** Holds the Owner role (the system role, with every permission). */
  isOwner: boolean;
  /** What the sidebar and every page check: the permissions. See lib/access. */
  access: Access;
  /** The roles as named by the organization, e.g. "Owner" or "Agent, Team Lead". */
  roleName: string | null;
  /** Every role the user holds; their permissions are the union of these. */
  roles: AuthRole[];
  /** Effective permission keys, e.g. "user.create". */
  permissions: string[];
  /** UI courtesy only — the server enforces every permission itself. */
  can: (permission: string) => boolean;
  /** Set when a session restore fails for a reason worth retrying (network). */
  restoreError: string | null;
  /**
   * True only between an explicit logout and the next login/signup. Lets
   * RequireAuth skip recording `from` so a deliberate sign-out starts the
   * next session on the dashboard. Idle timeouts and expired sessions never
   * set this, so signing back in still returns to the interrupted page.
   */
  explicitLogout: boolean;
  login: (email: string, password: string, keepSignIn: boolean) => Promise<void>;
  /** Resolves to `verificationRequired` when the owner must confirm their email before a session starts. */
  signup: (input: RegisterInput) => Promise<{ verificationRequired: boolean; claim?: string }>;
  /**
   * In the tab that signed up: asks whether the emailed link was opened (in any tab, browser
   * or device). Resolves to the verified email once it was, else null. Never signs in.
   */
  claimSignup: (claim: string) => Promise<string | null>;
  /**
   * Opens the emailed verification link: verifies the address only (no session). Resolves to
   * `noticed` when a "Check your email" tab of this browser heard of it and now asks to sign in.
   */
  verifyEmail: (token: string) => Promise<{ email: string; noticed: boolean }>;
  /** Re-reads /auth/me, e.g. after the user's role or profile changed. */
  refreshSession: () => Promise<void>;
  logout: () => void;
  /** Signs out on every device. */
  logoutAll: () => Promise<void>;
  /** Changes the password; the server then ends every session, this one included. */
  changePassword: (input: ChangePasswordInput) => Promise<void>;
  retryRestore: () => void;
}

/** How often, at most, an open tab re-reads who the user is and what they may do. */
const ACCESS_RECHECK_MS = 15_000;

/** Whether two answers of /auth/me grant the same access: the same roles and the same permissions. */
const sameAccess = (a: MeResponse, b: MeResponse): boolean =>
  JSON.stringify([[...a.permissions].sort(), a.roles]) === JSON.stringify([[...b.permissions].sort(), b.roles]);

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  /**
   * Computed synchronously on the very first render. With no stored session
   * there is nothing to restore, so the answer is 'anon' immediately — no
   * fetch, no spinner, and no flash of the login page for a user who is signed
   * in.
   */
  const [status, setStatus] = useState<AuthStatus>(() => (restorableSession() ? 'loading' : 'anon'));
  const [me, setMe] = useState<MeResponse | null>(null);
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreNonce, setRestoreNonce] = useState(0);
  const [explicitLogout, setExplicitLogout] = useState(false);
  const navigate = useNavigate();

  const applySession = (data: MeResponse): void => {
    setMe(data);
    setRestoreError(null);
    setStatus('authed');
  };

  const reset = (): void => {
    setMe(null);
    setStatus('anon');
  };

  useEffect(() => {
    if (!restorableSession()) {
      reset();
      return;
    }

    let cancelled = false;
    setStatus('loading');

    // A reload has no access token in memory: the refresh cookie buys one.
    refreshAccessToken()
      .then(() => api.me())
      .then((data) => {
        if (cancelled) return;
        // RealtyVA staff: the admin console, not this app. The spinner stays up while it opens.
        if (isPlatformAdmin(data.permissions)) {
          openAdminConsole();
          return;
        }
        applySession(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;

        // A network failure is not proof the session is bad — keep it, surface
        // a retry, and do not strand the user on a spinner.
        if (err instanceof ApiError && err.code === 'NETWORK') {
          setRestoreError(NETWORK_MESSAGE);
          toast.error(NETWORK_MESSAGE, { toastId: 'restore-network' });
          reset();
          return;
        }

        // Anything else (expired, revoked, account switched off) means this
        // session is finished. The refresh has usually dropped it already.
        clearToken();
        setRestoreError(null);
        reset();
      });

    return () => {
      cancelled = true;
    };
  }, [restoreNonce]);

  /**
   * Any fetch wrapper that sees a rejected session (endSessionIfUnauthenticated),
   * a failed background refresh, or a sign-out in another tab ends the session
   * here too, so the shell never keeps rendering as 'authed' on a dead session.
   */
  useEffect(() => {
    const onSessionEnded = (): void => reset();
    window.addEventListener(SESSION_ENDED_EVENT, onSessionEnded);
    return () => window.removeEventListener(SESSION_ENDED_EVENT, onSessionEnded);
  }, []);

  /**
   * login/register answer the tokens and the bare user; the organization, role
   * and permissions come from /auth/me, which is also what a reload reads, so
   * there is one source for "who is signed in".
   */
  const startSession = async (
    session: Pick<AuthSessionResponse, 'accessToken' | 'accessTokenExpiresAt'>,
    keepSignIn: boolean,
  ): Promise<MeResponse> => {
    setToken(session.accessToken, session.accessTokenExpiresAt);
    rememberSession(keepSignIn);
    setExplicitLogout(false);
    let data: MeResponse;
    try {
      data = await api.me();
    } catch (err) {
      clearToken();
      throw err;
    }
    if (isPlatformAdmin(data.permissions)) {
      // RealtyVA staff: the session (its refresh cookie) is kept for the admin console, which
      // takes it from there. Never resolves, so the sign-in form stays busy until the page changes.
      openAdminConsole();
      return new Promise<never>(() => {});
    }
    applySession(data);
    return data;
  };

  const login: AuthContextType['login'] = async (email, password, keepSignIn) => {
    const session = await api.login({ email, password, keepSignIn });
    const data = await startSession(session, keepSignIn);
    // The user is as it was before this sign-in: no last sign-in means this is the first one.
    toast.success(session.user.lastLoginAt ? `Welcome back, ${displayName(data)}.` : `Welcome to RealtyVA, ${displayName(data)}!`);
  };

  const signup: AuthContextType['signup'] = async (input) => {
    const result = await api.register(input);
    if ('verificationRequired' in result) return { verificationRequired: true, claim: result.claim };
    await startSession(result, false);
    toast.success('Workspace created. You are its owner.');
    return { verificationRequired: false };
  };

  const claimSignup: AuthContextType['claimSignup'] = async (claim) => {
    const result = await api.signupClaim(claim);
    return result.verified ? result.email : null;
  };

  const verifyEmail: AuthContextType['verifyEmail'] = async (token) => {
    const { email } = await api.verifyEmail(token);
    // The tab the owner signed up in is usually still open on "Check your email": it asks to sign in there.
    return { email, noticed: await announceVerified(email) };
  };

  const refreshSession: AuthContextType['refreshSession'] = async () => {
    applySession(await api.me());
  };

  /**
   * An Owner may change this person's roles or permissions while their tab is open. The server applies
   * that on the very next request, but the sidebar and the pages come from /auth/me, read at sign-in.
   * So it is read again when the tab comes back into view and when the server refuses something, at
   * most once every ACCESS_RECHECK_MS, and the app follows without a reload.
   */
  useEffect(() => {
    if (status !== 'authed') return;
    let last = Date.now();
    let busy = false;
    const recheck = (): void => {
      if (busy || Date.now() - last < ACCESS_RECHECK_MS) return;
      busy = true;
      last = Date.now();
      api
        .me()
        .then((data) => setMe((prev) => (prev && sameAccess(prev, data) ? prev : data)))
        // A dead session ends itself in the fetch wrapper; anything else waits for the next recheck.
        .catch(() => undefined)
        .finally(() => {
          busy = false;
        });
    };
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') recheck();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(ACCESS_REFUSED_EVENT, recheck);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(ACCESS_REFUSED_EVENT, recheck);
    };
  }, [status]);

  const endSession = useCallback((reason: Parameters<typeof clearToken>[0] = null): void => {
    // Revoke server-side with the token captured now, before clearToken drops
    // it. Best effort: if the call fails the session still expires on its own.
    const token = getToken();
    if (token) api.logout(token).catch(() => {});
    clearToken(reason);
    setRestoreError(null);
    reset();
  }, []);

  /**
   * The Sign out button. Goes to the home page (the public landing page once signed out),
   * never through RequireAuth, so the current page is not recorded as `from`: the next
   * session starts on the dashboard. An expired session still goes through RequireAuth to
   * the sign-in page, so signing back in returns to the page that was interrupted.
   */
  const logout = (): void => {
    endSession();
    setExplicitLogout(true);
    navigate('/', { replace: true, state: SIGNED_OUT });
    toast.info('Signed out.');
  };

  const logoutAll: AuthContextType['logoutAll'] = async () => {
    await api.logoutAll();
    clearToken();
    reset();
    setExplicitLogout(true);
    navigate('/', { replace: true, state: SIGNED_OUT });
    toast.info('You have been signed out on all devices.');
  };

  const changePassword: AuthContextType['changePassword'] = async (input) => {
    await api.changePassword(input);
    // The server has already revoked every session; only local state is left.
    clearToken('password_changed');
    reset();
    setExplicitLogout(true);
    navigate('/login', { replace: true });
  };

  const retryRestore = (): void => setRestoreNonce((n) => n + 1);

  const permissions = me?.permissions ?? [];

  // One app for everyone: its pages come from permissions.
  const access = useMemo<Access>(() => ({ permissions }), [me]);

  // Every screen shows times in the signed-in user's profile timezone. Set
  // during render (it is idempotent) so the children rendering next see it.
  setDisplayTimeZone(me?.timezone);

  return (
    <AuthContext.Provider
      value={{
        status,
        user: me,
        organization: me?.organization ?? null,
        isOwner: me ? me.roles.some((r) => r.isSystem) : false,
        access,
        roleName: me ? me.roles.map((r) => r.name).join(', ') : null,
        roles: me?.roles ?? [],
        permissions,
        can: (permission) => permissions.includes(permission),
        restoreError,
        explicitLogout,
        login,
        signup,
        claimSignup,
        refreshSession,
        logout,
        logoutAll,
        changePassword,
        verifyEmail,
        retryRestore,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

/** "Ada Lovelace", or the email when the name is empty. */
export const displayName = (user: AuthUser | null): string => {
  if (!user) return '';
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ').trim();
  return name.length > 0 ? name : user.email;
};

/** "AL", or the first two characters of the email. */
export const initialsFor = (user: AuthUser | null): string => {
  if (!user) return '';
  const first = user.firstName?.trim()?.[0] ?? '';
  const last = user.lastName?.trim()?.[0] ?? '';
  const initials = (first + last).toUpperCase();
  return initials.length > 0 ? initials : user.email.slice(0, 2).toUpperCase();
};
