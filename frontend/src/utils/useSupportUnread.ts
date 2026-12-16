import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { SUPPORT_CHANGED_EVENT, supportApi } from './supportApi';

/**
 * Replies from RealtyVA support not read yet, for the Help & Support badge. Checked once a minute while
 * the tab is visible and after any request changes. Also remembers the last page outside Help, which a
 * new request sends along so support can see where the problem is.
 */
export function useSupportUnread(): number {
  const { pathname } = useLocation();
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    if (pathname === '/support') return;
    try {
      sessionStorage.setItem('realtyva:last-page', pathname);
    } catch {
      // Storage blocked: the request goes without it.
    }
  }, [pathname]);

  useEffect(() => {
    let live = true;
    const load = () =>
      void supportApi
        .summary()
        .then((s) => live && setUnread(s.unread))
        .catch(() => undefined);
    load();
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, 60_000);
    window.addEventListener(SUPPORT_CHANGED_EVENT, load);
    return () => {
      live = false;
      window.clearInterval(id);
      window.removeEventListener(SUPPORT_CHANGED_EVENT, load);
    };
  }, []);

  return unread;
}
