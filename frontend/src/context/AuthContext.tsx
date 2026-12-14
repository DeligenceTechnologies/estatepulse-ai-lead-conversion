import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import {
  ApiError,
  NETWORK_MESSAGE,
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
  type Role,
} from '../lib/api';
import { profilesFor } from '../lib/access';
import { isPlatformAdmin, openAdminConsole } from '../lib/adminConsole';
import { setDisplayTimeZone } from '../lib/datetime';
import { offerVerifiedSession } from '../lib/verifyHandoff';

type AuthStatus = 'loading' | 'authed' | 'anon';

interface AuthContextType {
  status: AuthStatus;
  user: AuthUser | null;
  organization: AuthOrganization | null;
  /**
   * Which shell is showing. A user who may open both (see `profiles`) may
   * switch between the two; everyone else has exactly one.
   */
  role: Role | null;
  /**
   * The shells this user may open: 'owner' (the office app) with the Owner role or any permission
   * that opens an office screen, 'agent' (their own leads) with any other role. See profilesFor.
   */
  profiles: Role[];
  /** Opens the other shell on its dashboard. Only for a profile in `profiles`. */
  switchProfile: (profile: Role) => void;
  /** The roles as named by the organization, e.g. "Owner" or "Agent, Team Lead". */
  roleName: string | null;
  /** Every role the user holds; their permissions are the union of these. */
  roles: AuthRole[];
  /** Effective permission keys, e.g. "user.create". */
  permissions: string[];
  /** UI courtesy only — the server enforces every permission itself. */
  can: (permission: string) => boolean;
  /** The current backend has no agent profiles; kept for the views that read it. */
  agentProfileId: string | null;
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
   * or device) and, once it was, signs this tab in. Resolves true when signed in.
   */
  claimSignup: (claim: string) => Promise<boolean>;
  /**
   * Opens the emailed verification link: verifies the address and signs in. Resolves to
   * `handedOff` when a "Check your email" tab of this browser took the session and opened
   * the app there, so this tab only has to say so.
   */
  verifyEmail: (token: string) => Promise<{ handedOff: boolean }>;
  /** In the "Check your email" tab: starts the session another tab just verified. */
  adoptVerifiedSession: (accessToken: string, expiresAt: number) => Promise<void>;
  /** Re-reads /auth/me, e.g. after the user's role or profile changed. */
  refreshSession: () => Promise<void>;
  logout: () => void;
  /** Signs out on every device. */
  logoutAll: () => Promise<void>;
  /** Changes the password; the server then ends every session, this one included. */
  changePassword: (input: ChangePasswordInput) => Promise<void>;
  retryRestore: () => void;
}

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
    const data = await startSession(await api.login({ email, password, keepSignIn }), keepSignIn);
    toast.success(`Welcome back, ${displayName(data)}.`);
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
    if (!result.verified) return false;
    const data = await startSession(result, false);
    toast.success(`Email confirmed. Welcome, ${displayName(data)}.`);
    return true;
  };

  const verifyEmail: AuthContextType['verifyEmail'] = async (token) => {
    const session = await api.verifyEmail(token);
    // The tab the owner signed up in is usually still open on "Check your email": continue there.
    // Offered at once, before this tab's own sign-in, so that tab gets it without waiting for its next poll.
    const expires = new Date(session.accessTokenExpiresAt).getTime();
    const offered = offerVerifiedSession(session.accessToken, Number.isFinite(expires) ? expires : Date.now() + 10 * 60_000);
    const data = await startSession(session, false);
    if (await offered) return { handedOff: true };
    toast.success(`Email confirmed. Welcome, ${displayName(data)}.`);
    return { handedOff: false };
  };

  const adoptVerifiedSession: AuthContextType['adoptVerifiedSession'] = async (accessToken, expiresAt) => {
    const data = await startSession({ accessToken, accessTokenExpiresAt: new Date(expiresAt).toISOString() }, false);
    toast.success(`Email confirmed. Welcome, ${displayName(data)}.`);
  };

  const refreshSession: AuthContextType['refreshSession'] = async () => {
    applySession(await api.me());
  };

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
   * The Sign out button. Goes to /login directly so RequireAuth never records
   * the current page as `from`: a deliberate sign-out starts the next session
   * on the dashboard. An expired session still goes through
   * RequireAuth, so signing back in returns to the page that was interrupted.
   */
  const logout = (): void => {
    endSession();
    setExplicitLogout(true);
    navigate('/login', { replace: true });
    toast.info('Signed out.');
  };

  const logoutAll: AuthContextType['logoutAll'] = async () => {
    await api.logoutAll();
    clearToken('signed_out_everywhere');
    reset();
    setExplicitLogout(true);
    navigate('/login', { replace: true });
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

  // From permissions, not role names: a custom role with, say, integration.read gets the office app
  // with Integrations in it, rather than the agent workspace that has no such screen.
  const profiles: Role[] = me ? profilesFor(me.roles, permissions) : [];

  // The last profile this user chose on this browser. A view preference only:
  // permissions come from the server whichever shell is showing.
  const [chosenProfile, setChosenProfile] = useState<Role | null>(null);
  useEffect(() => {
    setChosenProfile(me ? readProfile(me.id) : null);
  }, [me?.id]);

  const role: Role | null =
    chosenProfile && profiles.includes(chosenProfile) ? chosenProfile : (profiles[0] ?? null);

  const switchProfile: AuthContextType['switchProfile'] = (profile) => {
    if (!me || !profiles.includes(profile) || profile === role) return;
    setChosenProfile(profile);
    writeProfile(me.id, profile);
    // Both shells start from their own dashboard; a path from one may not exist in the other.
    navigate('/dashboard');
  };

  // Every screen shows times in the signed-in user's profile timezone. Set
  // during render (it is idempotent) so the children rendering next see it.
  setDisplayTimeZone(me?.timezone);

  return (
    <AuthContext.Provider
      value={{
        status,
        user: me,
        organization: me?.organization ?? null,
        role,
        profiles,
        switchProfile,
        roleName: me ? me.roles.map((r) => r.name).join(', ') : null,
        roles: me?.roles ?? [],
        permissions,
        can: (permission) => permissions.includes(permission),
        agentProfileId: null,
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
        adoptVerifiedSession,
        retryRestore,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

const profileKey = (userId: string): string => `ep_profile:${userId}`;

function readProfile(userId: string): Role | null {
  try {
    const value = localStorage.getItem(profileKey(userId));
    return value === 'owner' || value === 'agent' ? value : null;
  } catch {
    return null;
  }
}

function writeProfile(userId: string, profile: Role): void {
  try {
    localStorage.setItem(profileKey(userId), profile);
  } catch {
    /* the choice just will not be remembered */
  }
}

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
