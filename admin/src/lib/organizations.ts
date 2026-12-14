import {useCallback, useEffect, useRef, useState} from 'react';
import {ApiError, apiFetch} from './api';

export type OrgStatus = 'active' | 'inactive';
export type OrgSort = 'newest' | 'oldest' | 'name' | 'leads' | 'leads_30d' | 'members' | 'active';

/** GET /api/admin/organizations */
export interface OrgListPage {
  items: {
    id: string;
    name: string;
    status: OrgStatus;
    createdAt: string;
    owner: {id: string; name: string | null; email: string} | null;
    members: number;
    leads: number;
    leads30d: number;
    connections: number;
    calls30d: number;
    lastActiveAt: string | null;
    timezone: string | null;
  }[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
  counts: {all: number; active: number; inactive: number};
}

/** GET /api/admin/organizations/:id */
export interface OrgDetail {
  id: string;
  name: string;
  status: OrgStatus;
  createdAt: string;
  updatedAt: string;
  owner: {id: string; name: string | null; email: string; phone: string | null} | null;
  lastActiveAt: string | null;
  settings: {
    timezone: string | null;
    region: string | null;
    contactCountries: string[];
    callRecording: boolean | null;
    maxConcurrentCalls: number | null;
    aiTexting: boolean;
    liveTransfer: boolean;
    inCallBooking: boolean;
  };
  leads: {
    total: number;
    last30d: number;
    last7d: number;
    hot: number;
    warm: number;
    unassignedOpen: number;
    needsReview: number;
    booked30d: number;
    byStatus: {status: string; count: number}[];
    speedToLead: {medianSeconds: number | null; within60Pct: number | null};
  };
  last30d: {
    calls: number;
    connectedCalls: number;
    callMinutes: number;
    textsSent: number;
    textsFailed: number;
    textsReceived: number;
    appointmentsBooked: number;
    appointmentsUpcoming: number;
  };
  assistant: {requests: number; costUsd: number; period: string};
  trend: {at: string; leads: number; calls: number; texts: number}[];
  members: {
    id: string;
    name: string | null;
    email: string;
    status: OrgStatus;
    verified: boolean;
    owner: boolean;
    roles: string[];
    openLeads: number;
    liveTransfers: boolean;
    lastLoginAt: string | null;
    createdAt: string;
  }[];
  connections: {
    id: string;
    provider: string;
    status: string;
    account: string | null;
    lastSyncedAt: string | null;
    lastError: string | null;
    lastErrorAt: string | null;
    createdAt: string;
  }[];
  sources: {id: string; name: string; provider: string; active: boolean; leads: number; leads30d: number}[];
  recentLeads: {
    id: string;
    name: string | null;
    status: string;
    temperature: string | null;
    source: string | null;
    assignee: string | null;
    contacted: boolean;
    createdAt: string;
  }[];
  activity: {id: string; action: string; entityType: string; actorType: string; actor: string | null; at: string}[];
}

/** One GET, with the last good answer kept while a new one loads and stale answers ignored. */
export function useApiGet<T>(path: string | null, failMessage: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<{message: string; status: number | null} | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    setLoading(true);
    try {
      const next = await apiFetch<T>(path);
      if (mine !== seq.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err instanceof ApiError ? {message: err.message, status: err.status} : {message: failMessage, status: null});
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [path, failMessage]);

  useEffect(() => {
    void load();
  }, [load]);

  return {data, error, loading, reload: load};
}
