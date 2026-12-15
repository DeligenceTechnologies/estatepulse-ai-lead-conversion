import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

const ENDPOINT = `${import.meta.env.VITE_API_URL ?? ''}/api/site/visit`;
const PING_ENDPOINT = `${import.meta.env.VITE_API_URL ?? ''}/api/site/ping`;
/** While the tab is visible, "still here" this often; the server forgets a visitor after 75 seconds of silence. */
const PING_MS = 30_000;
const UTM = ['utm_source', 'utm_medium', 'utm_campaign'];
const CODE_KEY = 'rva-visitor';

let memoryCode: {day: string; code: string} | null = null;

/**
 * This browser's visitor code for today: 32 random hex characters, made here and kept in local
 * storage until the UTC day ends, then replaced. It is how a visitor is counted once a day. It is
 * not made from the network address, holds nothing about the person, and the server only keeps a
 * keyed hash of it. Without local storage (private mode) it lives for this page load only.
 */
export function visitorCode(now = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  if (memoryCode?.day === day) return memoryCode.code;
  try {
    const saved = JSON.parse(localStorage.getItem(CODE_KEY) ?? 'null') as {day?: unknown; code?: unknown} | null;
    if (saved && saved.day === day && typeof saved.code === 'string' && /^[a-f0-9]{32}$/.test(saved.code)) {
      memoryCode = {day, code: saved.code};
      return saved.code;
    }
  } catch {
    /* unreadable: make a new one */
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const code = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  memoryCode = {day, code};
  try {
    localStorage.setItem(CODE_KEY, JSON.stringify(memoryCode));
  } catch {
    /* private mode or full: this page load only */
  }
  return code;
}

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
 * Counts each page a person opens, for the admin console's Site activity. No cookie and no IP
 * address: a visitor is counted by the browser's own random code for the day (visitorCode). Fire and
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
      visitor: visitorCode(),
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

const send = (url: string, body: unknown): void => {
  void fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    credentials: 'omit',
    keepalive: true,
  }).catch(() => undefined);
};

/**
 * "On the site now" for the admin console: a heartbeat every 30 seconds while this tab is visible,
 * and a goodbye when it is hidden or closed, so the live count is people actually here. A page view
 * already says "here", so the first beat waits a full interval.
 */
export function useSiteHeartbeat(): void {
  const { status } = useAuth();
  const { pathname } = useLocation();
  const state = useRef({ path: pathname, signedIn: false });
  state.current = { path: pathname, signedIn: status === 'authed' };

  useEffect(() => {
    if (import.meta.env.MODE === 'test' || typeof document === 'undefined') return;
    const automated = navigator.webdriver === true;
    if (automated) return;
    const beat = () => send(PING_ENDPOINT, { path: state.current.path, signedIn: state.current.signedIn, visitor: visitorCode() });
    const leave = () => send(PING_ENDPOINT, { path: state.current.path, leaving: true, visitor: visitorCode() });

    let timer: number | undefined;
    const start = (now: boolean) => {
      window.clearInterval(timer);
      if (now) beat();
      timer = window.setInterval(beat, PING_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') start(true);
      else {
        window.clearInterval(timer);
        leave();
      }
    };
    if (document.visibilityState === 'visible') start(false);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', leave);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', leave);
    };
  }, []);
}

/** Mount once inside the router and auth provider. */
export function SiteVisitTracker(): null {
  useSiteVisits();
  useSiteHeartbeat();
  return null;
}
