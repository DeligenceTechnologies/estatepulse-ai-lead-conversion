import type { IntegrationConnectionStatus, IntegrationSyncStatus, IntegrationSyncTrigger } from '@prisma/client';
import type { IntegrationCapability, SetupState } from './adapters/adapter.interface';

/**
 * Whether a marketplace provider can be connected right now.
 * - ready                   RealtyVA implements it and Nango has it configured: Connect works.
 * - configuration_required  RealtyVA implements it, but Nango is not set up for it yet
 *                           (no NANGO_SECRET_KEY, no integration in the dashboard, or missing fields).
 * - unsupported             Nango offers it, RealtyVA has no business functionality for it yet.
 */
export type ProviderReadiness = 'ready' | 'configuration_required' | 'unsupported';

/** How the organization stands with a provider, summarised over all its accounts. */
export type ProviderConnectionSummary = 'connected' | 'attention' | 'not_connected';

export interface MarketplaceProvider {
  /** Nango's provider name in its catalog, e.g. "airtable". */
  id: string;
  name: string;
  logoUrl: string | null;
  categories: string[];
  /** OAUTH2, API_KEY... from the catalog. */
  authMode: string | null;
  docsUrl: string | null;
  description: string | null;
  features: string[];
  capabilities: IntegrationCapability[];
  /** RealtyVA has built functionality for this provider. */
  supported: boolean;
  /** An integration exists for it in our Nango environment. */
  configured: boolean;
  readiness: ProviderReadiness;
  /** Why it is not ready, in a sentence for the customer. Null when ready. */
  readinessMessage: string | null;
  connectionCount: number;
  connectionSummary: ProviderConnectionSummary;
}

export interface MarketplaceProviderDetail extends MarketplaceProvider {
  requiredScopes: string[];
  /** Missing pieces in the Nango dashboard, for an admin (never secrets). */
  missingFields: string[];
  connections: ConnectionView[];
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
  counts: {
    /** Providers in Nango's catalog (or the ones RealtyVA implements when the catalog is unreachable). */
    catalog: number;
    supported: number;
    ready: number;
    /** Providers the organization has at least one live account of. */
    connectedProviders: number;
    connectedAccounts: number;
  };
}

export interface SyncRunView {
  id: string;
  trigger: IntegrationSyncTrigger;
  status: IntegrationSyncStatus;
  stats: SyncStats;
  attempts: number;
  errorMessage: string | null;
  queuedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface SyncStats {
  fetched: number;
  created: number;
  attached: number;
  unchanged: number;
  skipped: number;
  failed: number;
  /** True when the run stopped at INTEGRATION_SYNC_MAX_RECORDS. */
  truncated?: boolean;
}

export const EMPTY_STATS: SyncStats = { fetched: 0, created: 0, attached: 0, unchanged: 0, skipped: 0, failed: 0 };

export interface ConnectionView {
  id: string;
  provider: string;
  providerName: string;
  providerConfigKey: string;
  status: IntegrationConnectionStatus;
  accountName: string | null;
  accountEmail: string | null;
  externalAccountId: string | null;
  metadata: Record<string, unknown>;
  setup: SetupState | null;
  /** The provider-specific settings (Airtable base/table/field map). No secrets are ever stored there. */
  settings: Record<string, unknown>;
  /** Apps that import leads: when their leads are called (call-plan.ts). Null for the others. */
  calling: {
    /** form: a new response is called at once. list: `later` decides for contacts added after the first import. */
    kind: 'form' | 'list';
    /** Everything that was in the app when it was connected (or its form, table or field map last changed) has been read. */
    firstImportDone: boolean;
    /** The source holds more records than one sync reads (this many), so the first import cannot finish and new arrivals wait. */
    capped: number | null;
    /** List apps: contacts added later are called as they arrive, wait for approval, or are saved without calling. Null: never chosen (they wait). */
    later: 'call' | 'review' | 'save' | null;
    /** Leads from this account waiting in Needs review: `ready` only for the owner's go-ahead, `check` for something else. */
    waiting: { ready: number; check: number };
  } | null;
  canSync: boolean;
  lastSyncedAt: string | null;
  lastError: { code: string | null; message: string | null; at: string | null } | null;
  latestRun: SyncRunView | null;
  leadSource: { id: string; name: string } | null;
  /** This account is the organization's primary sync app (it holds the copy of approved leads). */
  isPrimary: boolean;
  /** This provider can be the primary sync app (Airtable, HubSpot, Follow Up Boss). */
  canBePrimary: boolean;
  connectedAt: string;
  disconnectedAt: string | null;
}

/** What POST /integrations/:providerId/connect answers: only what Nango's Connect UI needs. */
export interface ConnectSessionView {
  sessionToken: string;
  expiresAt: string;
  providerConfigKey: string;
  /** Self-hosted Nango only; null = Nango Cloud defaults. */
  apiURL: string | null;
  baseURL: string | null;
}

export interface SyncJobData {
  runId: string;
}
