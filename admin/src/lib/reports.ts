import {TIME_ZONE} from './dashboard';
import {useApiGet} from './organizations';

/**
 * GET /api/admin/reports: growth and usage by month, signup cohorts, activation and every office's
 * usage, from live data (backend admin-reports.service.ts). The staff organization is left out.
 */
export interface ReportsData {
  generatedAt: string;
  months: number;
  timeZone: string;
  totals: {
    customers: number;
    newCustomers: number;
    newMembers: number;
    activeThisMonth: number;
    activeLastMonth: number | null;
    activeSharePct: number | null;
    calls: number;
    answeredPct: number | null;
    talkMinutes: number;
    texts: number;
    deliveredPct: number | null;
    replies: number;
    questions: number;
    demos: number;
    ticketsOpened: number;
    ticketsSolved: number;
  };
  monthly: MonthStats[];
  cohorts: {month: string; size: number; active: (number | null)[]}[];
  funnel: {key: string; label: string; count: number}[];
  organizations: OrgUsage[];
}

export interface MonthStats {
  month: string;
  customers: number;
  newCustomers: number;
  newMembers: number;
  activeCustomers: number;
  calls: number;
  answeredPct: number | null;
  talkMinutes: number;
  texts: number;
  deliveredPct: number | null;
  replies: number;
  questions: number;
  demos: number;
  ticketsOpened: number;
  ticketsSolved: number;
}

export interface OrgUsage {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  members: number;
  calls: number;
  answeredPct: number | null;
  texts: number;
  deliveredPct: number | null;
  replies: number;
  questions: number;
  apps: number;
  activeMonths: number;
  lastSignInAt: string | null;
}

export const REPORT_RANGES = [
  {value: '3', label: '3 months'},
  {value: '6', label: '6 months'},
  {value: '12', label: '12 months'},
] as const;
export type ReportRange = (typeof REPORT_RANGES)[number]['value'];

export const useReports = (months: ReportRange) => useApiGet<ReportsData>(`/admin/reports?months=${months}&tz=${encodeURIComponent(TIME_ZONE)}`, 'Could not load the reports.');

/** "2026-12" → "Dec 2026" (or "Dec" when short). */
export const monthLabel = (m: string, short = false) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1, 1));
  return d.toLocaleDateString('en-US', {month: 'short', year: short ? undefined : 'numeric', timeZone: 'UTC'});
};

/** 76.3 → "76%", null → "—". */
export const rate = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${Math.round(v)}%`);

/** Minutes as "2h 03m" or "45m". */
export const minutes = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`);
