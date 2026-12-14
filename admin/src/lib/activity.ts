import {useRangeQuery, type DashboardRange} from './dashboard';

export type SecurityKind = 'login_failed' | 'login_blocked' | 'rate_limited' | 'admin_denied' | 'bad_signature' | 'probe' | 'password_reset';

export interface Dim {
  label: string;
  visitors: number;
  views: number;
}

/** GET /api/admin/activity */
export interface ActivityData {
  generatedAt: string;
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  live: {visitors: number; pages: {path: string; visitors: number}[]};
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
  topPages: {path: string; visitors: number; views: number}[];
  sources: Dim[];
  devices: Dim[];
  browsers: Dim[];
  systems: Dim[];
  places: Dim[];
  security: {
    status: {level: 'clear' | 'watch' | 'attack'; reasons: string[]};
    threats: number;
    threatsChangePct: number | null;
    byKind: Record<SecurityKind, {count: number; prev: number; lastHour: number; lastDay: number}>;
    demoAbuse: number;
    topAddresses: {ip: string; events: number; kinds: SecurityKind[]; emails: number; lastAt: string; userAgent: string | null}[];
  };
}

/** GET /api/admin/activity/security */
export interface SecurityPage {
  items: {
    id: string;
    kind: SecurityKind;
    ip: string | null;
    method: string;
    path: string;
    status: number;
    email: string | null;
    userAgent: string | null;
    count: number;
    firstAt: string;
    lastAt: string;
  }[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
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
