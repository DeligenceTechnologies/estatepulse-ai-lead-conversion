import {useEffect, useState} from 'react';
import {ApiError, apiFetch} from './api';

/** GET /api/admin/search: customer organizations, users and leads (RealtyVA Staff left out). */
export interface SearchOrg {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  members: number;
  leads: number;
  ownerName: string | null;
  ownerEmail: string | null;
}
export interface SearchUser {
  id: string;
  name: string;
  email: string;
  status: string;
  createdAt: string;
  lastLoginAt: string | null;
  emailVerified: boolean;
  organizationId: string;
  organizationName: string;
  roles: string[];
}
export interface SearchLead {
  id: string;
  name: string | null;
  email: string | null;
  /** Masked: last four digits only. */
  phone: string | null;
  status: string;
  temperature: string | null;
  createdAt: string;
  lastContactAt: string | null;
  organizationId: string;
  organizationName: string;
  source: string;
}
export interface SearchResult {
  query: string;
  organizations: SearchOrg[];
  users: SearchUser[];
  leads: SearchLead[];
}

export const SEARCH_MIN = 2;
const DEBOUNCE_MS = 220;

/**
 * Live search as the person types: waits for a short pause, and drops answers to anything but the
 * latest query, so results never jump back to an older search.
 */
export function useSearch(query: string) {
  const q = query.trim();
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.length < SEARCH_MIN) {
      setResult(null);
      setLoading(false);
      setError(null);
      return;
    }
    let stale = false;
    setLoading(true);
    const timer = setTimeout(() => {
      apiFetch<SearchResult>(`/admin/search?q=${encodeURIComponent(q.slice(0, 100))}`)
        .then((r) => {
          if (stale) return;
          setResult(r);
          setError(null);
        })
        .catch((err: unknown) => {
          if (stale) return;
          setError(err instanceof ApiError ? err.message : 'Search failed.');
        })
        .finally(() => {
          if (!stale) setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);

  return {result: q.length >= SEARCH_MIN ? result : null, loading, error};
}
