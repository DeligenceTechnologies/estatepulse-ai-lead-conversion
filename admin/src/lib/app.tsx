import {createContext, useCallback, useContext, useEffect, useState, type ReactNode} from 'react';

type Theme = 'dark' | 'light';
interface AppState {
  theme: Theme;
  toggleTheme: () => void;
  signedIn: boolean;
  signIn: () => void;
  signOut: () => void;
  admin: {name: string; email: string; role: string};
}

const Ctx = createContext<AppState | null>(null);
export const useApp = () => {
  const c = useContext(Ctx);
  if (!c) throw new Error('useApp outside AppProvider');
  return c;
};

export const AppProvider = ({children}: {children: ReactNode}) => {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const [signedIn, setSignedIn] = useState(() => localStorage.getItem('rva-admin-session') === '1');

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('rva-admin-theme', theme);
  }, [theme]);

  const toggleTheme = useCallback(() => setTheme((t) => (t === 'dark' ? 'light' : 'dark')), []);
  const signIn = useCallback(() => {
    localStorage.setItem('rva-admin-session', '1');
    setSignedIn(true);
  }, []);
  const signOut = useCallback(() => {
    localStorage.removeItem('rva-admin-session');
    setSignedIn(false);
  }, []);

  return (
    <Ctx.Provider value={{theme, toggleTheme, signedIn, signIn, signOut, admin: {name: 'Rohit Yadav', email: 'admin@realtyva.ai', role: 'Super admin'}}}>
      {children}
    </Ctx.Provider>
  );
};
