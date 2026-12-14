import {useCallback, useEffect, useRef, useState} from 'react';
import {ApiError, apiFetch} from './api';

/** GET /api/admin/dashboard: every customer organization, RealtyVA Staff left out. */
export interface DashboardData {
  generatedAt: string;
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  organizations: {active: number; inactive: number; newInRange: number; newChangePct: number | null};
  users: {active: number; signedInInRange: number; newInRange: number; newChangePct: number | null; unverified: number};
  leads: {
    total: number;
    inRange: number;
    changePct: number | null;
    bookedInRange: number;
    bookedRatePct: number | null;
    byStatus: Record<string, number>;
    openByTemperature: {hot: number; warm: number; cold: number};
    bySource: {provider: string; count: number}[];
  };
  speedToLead: {sample: number; medianSeconds: number | null; within60sPct: number | null};
  calls: {inRange: number; changePct: number | null; connected: number; connectedPct: number | null; failed: number; minutes: number};
  sms: {sentInRange: number; changePct: number | null; delivered: number; failed: number; deliveryRatePct: number | null; repliesInRange: number};
  appointments: {bookedInRange: number; changePct: number | null; upcoming: number};
  assistant: {
    period: string;
    requests: number;
    requestsChangePct: number | null;
    costUsd: number;
    costChangePct: number | null;
    inputTokens: number;
    outputTokens: number;
    activeOrganizations: number;
  };
  integrations: {
    connected: number;
    reauthRequired: number;
    error: number;
    syncRunsSucceeded: number;
    syncRunsFailed: number;
    syncSuccessPct: number | null;
    syncRunsInProgress: number;
    broken: {id: string; organizationId: string; organizationName: string; provider: string; status: string; error: string | null; at: string | null}[];
  };
  attention: {
    leadsNeedingReview: number;
    leadsAwaitingImportReview: number;
    newLeadsNotContacted: number;
    hotLeadsUnassigned: number;
    connectionsNeedingReconnect: number;
    syncRunsFailed: number;
    unverifiedUsers: number;
  };
  health: {databaseLatencyMs: number};
  /** One row per hour (today) or per local day; `at` is local wall time, "2026-12-14T09:00". */
  trend: {at: string; leads: number; calls: number; texts: number; signups: number}[];
  newestOrganizations: {
    id: string;
    name: string;
    status: string;
    createdAt: string;
    ownerName: string | null;
    ownerEmail: string | null;
    members: number;
    leads: number;
    lastActiveAt: string | null;
  }[];
  topOrganizations: {id: string; name: string; leads: number; booked: number; calls: number}[];
}

/** 1 = today (by the hour). */
export type DashboardRange = 1 | 7 | 30 | 90;

/** The admin's own zone: where "today" starts. */
export const TIME_ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
})();

/** Re-reads quietly this often while the tab is visible. */
const AUTO_REFRESH_MS = 120_000;

/** The homepage "Call me now" demo: GET /api/admin/demo-calls. */
export interface DemoCallsData {
  generatedAt: string;
  range: {days: number; since: string; bucket: 'hour' | 'day'; timeZone: string};
  /** DEMO_TELNYX_API_KEY is set: the demo can dial. */
  configured: boolean;
  requests: number;
  requestsChangePct: number | null;
  visitors: number;
  placed: number;
  placedChangePct: number | null;
  failed: number;
  refused: number;
  refusedBy: {reason: string; count: number}[];
  answered: number;
  answerRatePct: number | null;
  talkMinutes: number;
  avgTalkSeconds: number | null;
  inProgress: number;
  /** Calls placed today (UTC day, as the limit counts them) and the daily cap. */
  today: {placed: number; limit: number};
  balance: {balance: number; availableCredit: number | null; creditLimit: number | null; currency: string} | null;
  balanceError: string | null;
  trend: {at: string; requests: number; placed: number; answered: number}[];
  recent: {
    id: string;
    createdAt: string;
    name: string | null;
    company: string | null;
    email: string | null;
    phone: string | null;
    outcome: 'placed' | 'failed' | 'refused' | string;
    reason: string | null;
    answered: boolean;
    ended: boolean;
    durationSeconds: number | null;
    hangupCause: string | null;
  }[];
}

/**
 * One admin endpoint's data for a range. Keeps the last good answer on screen while a new one loads
 * (and if a background refresh fails), so the page never flashes back to a skeleton.
 */
export function useRangeQuery<T>(path: string, days: DashboardRange, failMessage: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const next = await apiFetch<T>(`${path}?days=${days}&tz=${encodeURIComponent(TIME_ZONE)}`);
      if (mine !== seq.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err instanceof ApiError ? err.message : failMessage);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [path, days, failMessage]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, AUTO_REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  return {data, error, loading, reload: load};
}

export const useDashboard = (days: DashboardRange) => useRangeQuery<DashboardData>('/admin/dashboard', days, 'Could not load the dashboard.');

export const useDemoCalls = (days: DashboardRange) => useRangeQuery<DemoCallsData>('/admin/demo-calls', days, 'Could not load demo calls.');
