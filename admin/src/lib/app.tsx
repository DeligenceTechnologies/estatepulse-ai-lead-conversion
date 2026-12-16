import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react';
import {ApiError, WEBSITE_LOGIN_URL, adminApi, logout, type AdminMe} from './api';

type Theme = 'dark' | 'light';

/**
 * loading: asking the server who this is.
 * authed: a RealtyVA admin.
 * anon: no session in this browser; the website's sign-in page opens.
 * forbidden: signed in, but not an admin.
 * error: the server could not be reached; offers a retry.
 */
export type SessionStatus = 'loading' | 'authed' | 'anon' | 'forbidden' | 'error';

interface AppState {
  theme: Theme;
  toggleTheme: () => void;
  status: SessionStatus;
  error: string | null;
  retry: () => void;
  signOut: () => void;
  admin: {name: string; email: string; role: string};
}

const Ctx = createContext<AppState | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
};

/** Codes that mean there is no usable session: sign in on the website. */
const SIGNED_OUT = ['UNAUTHENTICATED', 'TOKEN_EXPIRED', 'SESSION_EXPIRED', 'SESSION_REVOKED', 'REFRESH_TOKEN_MISSING', 'REFRESH_TOKEN_INVALID', 'REFRESH_TOKEN_REUSED', 'ACCOUNT_INACTIVE'];

export const goToWebsiteLogin = () => window.location.replace(WEBSITE_LOGIN_URL);

export const AppProvider = ({children}: {children: ReactNode}) => {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [me, setMe] = useState<AdminMe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('rva-admin-theme', theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    setStatus('loading');
    adminApi
      .me()
      .then((data) => {
        if (cancelled) return;
        setMe(data);
        setError(null);
        setStatus('authed');
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const e = err instanceof ApiError ? err : new ApiError(0, 'ERROR', 'Something went wrong.');
        if (e.status === 401 || SIGNED_OUT.includes(e.code)) {
          setStatus('anon');
          goToWebsiteLogin();
        } else if (e.status === 403 || e.status === 404) {
          setStatus('forbidden');
        } else {
          setError(e.message);
          setStatus('error');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [nonce]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);
  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const signOut = useCallback(() => {
    void logout().finally(goToWebsiteLogin);
  }, []);

  const name = me ? `${me.firstName} ${me.lastName}`.trim() || me.email : '';

  return (
    <Ctx.Provider value={{theme, toggleTheme, status, error, retry, signOut, admin: {name, email: me?.email ?? '', role: 'Admin'}}}>
      {children}
    </Ctx.Provider>
  );
};
