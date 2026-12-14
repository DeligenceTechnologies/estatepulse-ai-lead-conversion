import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const ENDPOINT = `${import.meta.env.VITE_API_URL ?? ''}/api/site/visit`;
const UTM = ['utm_source', 'utm_medium', 'utm_campaign'];

/** The page as counted: the path and its utm_* tags, nothing else from the query (tokens, emails) ever leaves. */
function pageOf(pathname: string, search: string): string {
  const all = new URLSearchParams(search);
  const kept = new URLSearchParams();
  for (const k of UTM) {
    const v = all.get(k);
    if (v) kept.set(k, v);
  }
  const q = kept.toString();
  return q ? `${pathname}?${q}` : pathname;
}

/**
 * Counts each page a person opens, for the admin console's Site activity. No cookie and nothing
 * stored in the browser: the server counts a visitor by a code that changes every day. Fire and
 * forget: a failed count is never retried and never shows.
 */
export function useSiteVisits(): void {
  const { status } = useAuth();
  const { pathname, search } = useLocation();
  const last = useRef<{ page: string; at: number } | null>(null);
  const referrer = useRef<string | null>(typeof document === 'undefined' ? null : document.referrer || null);

  useEffect(() => {
    if (import.meta.env.MODE === 'test' || status === 'loading') return;
    const page = pageOf(pathname, search);
    const now = Date.now();
    // Strict mode and redirects can render one page twice in a row.
    if (last.current && last.current.page === page && now - last.current.at < 2_000) return;
    last.current = { page, at: now };

    let timeZone: string | undefined;
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      timeZone = undefined;
    }
    const body = JSON.stringify({
      path: page,
      // Only the first page of a visit has an outside referrer; after that the visitor is moving around our site.
      ...(referrer.current ? { referrer: referrer.current } : {}),
      ...(timeZone ? { timeZone } : {}),
      signedIn: status === 'authed',
      automated: navigator.webdriver === true,
    });
    referrer.current = null;
    void fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
      credentials: 'omit',
      keepalive: true,
    }).catch(() => undefined);
  }, [status, pathname, search]);
}

/** Mount once inside the router and auth provider. */
export function SiteVisitTracker(): null {
  useSiteVisits();
  return null;
}
