import { apiFetch } from '../lib/api';
import type { GooglePickerSession } from '../lib/googlePicker';
import type { OutreachChoice, OutreachSummary } from './outreachApi';

/**
 * The Integration Marketplace API (backend/src/integrations). The catalog comes
 * from Nango through the backend; nothing about which providers exist is
 * hardcoded here. No lasting secret reaches this module: a connect returns only a
 * short-lived Nango Connect session token, and Google's file picker a short-lived
 * access token limited to the files the person picks.
 */

export type ProviderReadiness = 'ready' | 'configuration_required' | 'unsupported';
export type ProviderConnectionSummary = 'connected' | 'attention' | 'not_connected';
export type ConnectionStatus = 'connected' | 'reauth_required' | 'error' | 'disconnected';
export type SyncStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type SyncTrigger = 'manual' | 'connected' | 'webhook' | 'schedule';

export interface MarketplaceProvider {
  id: string;
  name: string;
  logoUrl: string | null;
  categories: string[];
  authMode: string | null;
  docsUrl: string | null;
  description: string | null;
  features: string[];
  capabilities: string[];
  supported: boolean;
  configured: boolean;
  readiness: ProviderReadiness;
  readinessMessage: string | null;
  connectionCount: number;
  connectionSummary: ProviderConnectionSummary;
}

export interface MarketplaceCategory {
  id: string;
  label: string;
  count: number;
}

export interface MarketplaceList {
  nango: { configured: boolean; webhooksConfigured: boolean; catalogAvailable: boolean };
  items: MarketplaceProvider[];
  total: number;
  limit: number;
  offset: number;
  categories: MarketplaceCategory[];
  counts: { catalog: number; supported: number; ready: number; connectedProviders: number; connectedAccounts: number };
}

export interface SyncStats {
  fetched: number;
  created: number;
  attached: number;
  unchanged: number;
  skipped: number;
  failed: number;
  truncated?: boolean;
}

export interface SyncRun {
  id: string;
  trigger: SyncTrigger;
  status: SyncStatus;
  stats: SyncStats;
  attempts: number;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SetupState {
  complete: boolean;
  missing: string | null;
  summary: string | null;
}

export interface IntegrationConnection {
  id: string;
  provider: string;
  providerName: string;
  providerConfigKey: string;
  status: ConnectionStatus;
  accountName: string | null;
  accountEmail: string | null;
  externalAccountId: string | null;
  metadata: Record<string, unknown>;
  setup: SetupState | null;
  settings: Record<string, unknown>;
  canSync: boolean;
  lastSyncedAt: string | null;
  lastError: { code: string | null; message: string | null; at: string | null } | null;
  latestRun: SyncRun | null;
  leadSource: { id: string; name: string } | null;
  /** This account is the organization's primary sync app (it holds the copy of approved leads). */
  isPrimary: boolean;
  /** This provider can be the primary sync app (Airtable, HubSpot, Follow Up Boss). */
  canBePrimary: boolean;
  connectedAt: string;
  disconnectedAt: string | null;
  /** Apps that import leads: when their leads are called. Missing on a server older than the field. */
  calling?: ConnectionCalling | null;
}

/**
 * When a connected app's leads are called (backend integrations/call-plan.ts).
 * form: a new response is called right away. list: `later` decides for contacts added after the first import.
 * The first import (what was already in the app) always waits for the owner's choice.
 */
export interface ConnectionCalling {
  kind: 'form' | 'list';
  firstImportDone: boolean;
  /** The app holds more records than one sync reads (this many): new arrivals keep waiting for approval. */
  capped?: number | null;
  /** Null: never chosen, so later contacts wait for approval. 'save': they go to Leads without calling. */
  later: LaterLeads | null;
  /** In Needs review from this account: `ready` waits only for the go-ahead, `check` for something else first. */
  waiting: { ready: number; check: number };
}

/** What happens to contacts a list app adds after its first import. */
export type LaterLeads = 'call' | 'review' | 'save';

export interface LaunchResult {
  approved: number;
  queued: number;
  /** Save without calling: approved into Leads, nobody called (Leads → Saved only). */
  saved?: number;
  heldForCountry: number;
  outreach?: OutreachSummary;
}

export type PrimaryFieldKey = string;

/** GET /integrations/primary-sync: the one app that holds a copy of the organization's approved leads. */
export interface PrimarySyncView {
  primary: {
    connectionId: string;
    provider: string;
    providerName: string;
    accountName: string | null;
    accountEmail: string | null;
    summary: string;
    since: string | null;
    keys: PrimaryFieldKey[];
    error: string | null;
    errorAt: string | null;
    counts: { eligible: number; synced: number; failed: number; waiting: number };
    lastWrittenAt: string | null;
    lastReadAt: string | null;
    failures: { leadId: string; name: string; reason: string; at: string }[];
  } | null;
  candidates: {
    connectionId: string;
    provider: string;
    providerName: string;
    accountName: string | null;
    accountEmail: string | null;
    needs: 'base' | null;
    requirement: string;
  }[];
  fields: { key: PrimaryFieldKey; label: string; direction: 'both' | 'out'; required: boolean }[];
  eligibleLeads: number;
  /** Leads waiting for approval. quick: only imported from an app, approvable in one go; other: need a check first. */
  awaitingApproval: { quick: number; other: number };
  legacyTwoWay: boolean;
}

export interface PrimaryOption {
  id: string;
  name: string;
  disabledReason: string | null;
}

export interface PrimaryChoice {
  connectionId: string;
  optionId?: string | null;
  keys?: PrimaryFieldKey[] | null;
  /** The owner ticked "I understand my lead data will be written to this app". */
  confirm: boolean;
}

export interface MarketplaceProviderDetail extends MarketplaceProvider {
  requiredScopes: string[];
  missingFields: string[];
  connections: IntegrationConnection[];
}

export interface ConnectSession {
  sessionToken: string;
  expiresAt: string;
  providerConfigKey: string;
  apiURL: string | null;
  baseURL: string | null;
}

export interface SetupResource {
  id: string;
  name: string;
  detail?: Record<string, unknown>;
}

export interface ProviderQuery {
  search?: string;
  category?: string;
  status?: 'all' | 'connected' | 'not_connected' | 'supported';
  limit?: number;
  offset?: number;
}

const BASE = '/integrations';
const id = (value: string) => encodeURIComponent(value);

export const integrationsApi = {
  listProviders: (query: ProviderQuery = {}) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === '' || value === 'all') continue;
      q.set(key, String(value));
    }
    const qs = q.toString();
    return apiFetch<MarketplaceList>(`${BASE}/providers${qs ? `?${qs}` : ''}`, { auth: true });
  },
  provider: (providerId: string) => apiFetch<MarketplaceProviderDetail>(`${BASE}/providers/${id(providerId)}`, { auth: true }),
  /** A Nango Connect session for one more account of this provider. */
  connect: (providerId: string) => apiFetch<ConnectSession>(`${BASE}/${id(providerId)}/connect`, { method: 'POST', auth: true }),
  /** What Connect UI reported; the server verifies it with Nango before linking. */
  confirm: (providerConfigKey: string, connectionId: string) =>
    apiFetch<IntegrationConnection>(`${BASE}/connections/confirm`, { method: 'POST', body: { providerConfigKey, connectionId }, auth: true }),
  connections: (filter: { provider?: string; status?: ConnectionStatus } = {}) => {
    const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]).toString();
    return apiFetch<IntegrationConnection[]>(`${BASE}/connections${q ? `?${q}` : ''}`, { auth: true });
  },
  connection: (connectionId: string) => apiFetch<IntegrationConnection>(`${BASE}/connections/${id(connectionId)}`, { auth: true }),
  reconnect: (connectionId: string) =>
    apiFetch<ConnectSession>(`${BASE}/connections/${id(connectionId)}/reconnect`, { method: 'POST', auth: true }),
  disconnect: (connectionId: string) =>
    apiFetch<IntegrationConnection>(`${BASE}/connections/${id(connectionId)}/disconnect`, { method: 'POST', auth: true }),
  sync: (connectionId: string) =>
    apiFetch<{ run: SyncRun; created: boolean }>(`${BASE}/connections/${id(connectionId)}/sync`, { method: 'POST', auth: true }),
  runs: (connectionId: string, limit = 10) =>
    apiFetch<SyncRun[]>(`${BASE}/connections/${id(connectionId)}/sync-runs?limit=${limit}`, { auth: true }),
  resources: (connectionId: string, kind: string, parentId?: string) => {
    const q = new URLSearchParams({ kind, ...(parentId ? { parentId } : {}) }).toString();
    return apiFetch<SetupResource[]>(`${BASE}/connections/${id(connectionId)}/resources?${q}`, { auth: true });
  },
  /** What Google's file picker needs to open on this account (Google Sheets, Google Forms). */
  googlePicker: (connectionId: string) =>
    apiFetch<GooglePickerSession>(`${BASE}/connections/${id(connectionId)}/google-picker`, { method: 'POST', auth: true }),
  updateSettings: (connectionId: string, settings: Record<string, unknown>) =>
    apiFetch<IntegrationConnection>(`${BASE}/connections/${id(connectionId)}/settings`, { method: 'PATCH', body: { settings }, auth: true }),
  /** A list app's later contacts, and/or calling the leads that wait only for the go-ahead (now or scheduled). */
  updateCalling: (connectionId: string, body: { later?: LaterLeads; launch?: OutreachChoice }) =>
    apiFetch<{ connection: IntegrationConnection; launched: LaunchResult | null }>(`${BASE}/connections/${id(connectionId)}/calling`, {
      method: 'PUT',
      body,
      auth: true,
    }),
};

/** Primary sync (backend/src/integrations/primary). Choosing needs integration.update and the owner's confirmation. */
export const primarySyncApi = {
  view: () => apiFetch<PrimarySyncView>(`${BASE}/primary-sync`, { auth: true }),
  /** What to pick before an account can be primary (Airtable: bases the account may add a table to). */
  options: (connectionId: string) => apiFetch<PrimaryOption[]>(`${BASE}/primary-sync/options/${id(connectionId)}`, { auth: true }),
  choose: (choice: PrimaryChoice) => apiFetch<PrimarySyncView>(`${BASE}/primary-sync`, { method: 'PUT', body: choice, auth: true }),
  disable: () => apiFetch<PrimarySyncView>(`${BASE}/primary-sync`, { method: 'DELETE', auth: true }),
  retry: () => apiFetch<PrimarySyncView>(`${BASE}/primary-sync/retry`, { method: 'POST', auth: true }),
  dismissNotice: () => apiFetch<PrimarySyncView>(`${BASE}/primary-sync/dismiss-notice`, { method: 'POST', auth: true }),
  approveWaiting: () => apiFetch<PrimarySyncView>(`${BASE}/primary-sync/approve-waiting`, { method: 'POST', auth: true }),
};

export const isSyncActive = (run: SyncRun | null | undefined): boolean => run?.status === 'queued' || run?.status === 'running';
