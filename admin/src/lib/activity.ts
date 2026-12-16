import {useEffect, useState} from 'react';
import {apiFetch} from './api';
import {useRangeQuery, type DashboardRange} from './dashboard';

export type SecurityKind = 'login_failed' | 'login_blocked' | 'rate_limited' | 'admin_denied' | 'bad_signature' | 'probe' | 'password_reset';

export type TrafficChannel = 'direct' | 'search' | 'social' | 'ai' | 'email' | 'campaign' | 'referral';

export interface PageList {
  visitors: number;
  pages: {path: string; visitors: number; views: number}[];
}

export interface Dim {
  label: string;
  visitors: number;
  views: number;
}

/** GET /api/admin/activity */
export interface ActivityData {
  generatedAt: string;
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  live: LiveData;
  traffic: {
    visitors: number;
    visitorsChangePct: number | null;
    pageViews: number;
    pageViewsChangePct: number | null;
    homeVisitors: number;
    homeVisitorsChangePct: number | null;
    viewsPerVisitor: number | null;
    signedInVisitors: number;
    botViews: number;
  };
  accounts: {
    signUps: number;
    signUpsChangePct: number | null;
    signIns: number;
    signInsChangePct: number | null;
    activeUsers: number;
    demoRequests: number;
  };
  trend: {at: string; visitors: number; views: number; threats: number}[];
  /** Website = not signed in; app = signed-in customers. Shares are of the list's `visitors`. */
  topPages: {website: PageList; app: PageList};
  /** Website visitors only, each counted once by how they first arrived. */
  sources: {
    visitors: number;
    channels: {channel: TrafficChannel; visitors: number}[];
    list: {name: string; channel: TrafficChannel; visitors: number}[];
    other: {sources: number; visitors: number} | null;
  };
  devices: Dim[];
  browsers: Dim[];
  systems: Dim[];
  places: Dim[];
  security: {
    status: {level: 'clear' | 'watch' | 'attack'; reasons: {level: 'attack' | 'watch'; text: string}[]};
    threats: number;
    threatsChangePct: number | null;
    byKind: Record<SecurityKind, {count: number; prev: number; lastHour: number; lastDay: number}>;
    demoAbuse: number;
    /** What suspicious requests went after: an account (email tried at sign-in) or a path. No IP addresses are kept. */
    topTargets: {type: 'account' | 'path'; target: string; events: number; kinds: SecurityKind[]; lastAt: string}[];
  };
}

/** GET /api/admin/activity/security */
export interface SecurityPage {
  items: {
    id: string;
    kind: SecurityKind;
    method: string;
    path: string;
    status: number;
    email: string | null;
    userAgent: string | null;
    /** "Chrome on Windows", or "Bot or script". */
    client: string | null;
    count: number;
    firstAt: string;
    lastAt: string;
  }[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
}

/** GET /api/admin/activity/live: open tabs that sent a heartbeat in the last 75 seconds. */
export interface LiveData {
  visitors: number;
  signedIn: number;
  pages: {path: string; visitors: number}[];
  generatedAt?: string;
}

/** How often the live counter is re-read while the page is visible. */
const LIVE_POLL_MS = 10_000;

/** The live counter: starts from `initial` (the overview's) and follows /activity/live every 10 seconds. */
export function useLiveVisitors(initial: LiveData | undefined): LiveData | undefined {
  const [live, setLive] = useState<LiveData | undefined>(initial);
  useEffect(() => {
    if (initial) setLive(initial);
  }, [initial]);
  useEffect(() => {
    let stopped = false;
    const read = () => {
      if (document.visibilityState !== 'visible') return;
      apiFetch<LiveData>('/admin/activity/live')
        .then((v) => !stopped && setLive(v))
        .catch(() => undefined);
    };
    const timer = setInterval(read, LIVE_POLL_MS);
    document.addEventListener('visibilitychange', read);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', read);
    };
  }, []);
  return live;
}

export const useActivity = (days: DashboardRange) => useRangeQuery<ActivityData>('/admin/activity', days, 'Could not load site activity.');

export const SECURITY_KIND: Record<SecurityKind, {label: string; hint: string; tone: 'bad' | 'warn' | 'neutral'}> = {
  login_failed: {label: 'Failed sign-ins', hint: 'Wrong email or password', tone: 'warn'},
  login_blocked: {label: 'Blocked sign-ins', hint: 'Locked out after too many wrong passwords', tone: 'bad'},
  probe: {label: 'Scanner probes', hint: 'Paths like /.env or /wp-login.php that only attackers ask for', tone: 'bad'},
  rate_limited: {label: 'Rate limited', hint: 'Too many requests from one address', tone: 'warn'},
  admin_denied: {label: 'Admin API denied', hint: 'A signed-in customer called the admin API', tone: 'bad'},
  bad_signature: {label: 'Forged webhooks', hint: 'Webhook with a missing or wrong signature', tone: 'bad'},
  password_reset: {label: 'Password resets', hint: 'Reset emails asked for', tone: 'neutral'},
};
