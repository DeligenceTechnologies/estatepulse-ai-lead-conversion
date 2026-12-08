import type { LeadSourceProvider } from '@prisma/client';
import type { AdapterPrimary } from '../primary/primary.types';
import type { ProviderClient } from './provider-client';

/**
 * What RealtyVA can do with a provider once it is connected. Providers
 * differ (a CRM has contacts and deals, a file store has files), so an adapter
 * lists the capabilities it really implements instead of stubbing a fixed
 * interface. The marketplace shows these; the sync runs only `lead_import`.
 */
export type IntegrationCapability =
  /** Reads records and imports them as leads (the sync). */
  | 'lead_import'
  /** CRM objects read by the import. */
  | 'contacts'
  | 'companies'
  | 'deals'
  /** Tabular data: bases/sheets and their rows. */
  | 'tables'
  /** Reads availability for the calendar module. */
  | 'calendar'
  /** Books meetings, including the AI assistant on a live call. */
  | 'booking'
  /** Team chat: alerts posted to it, and the assistant answering there (Slack). */
  | 'messaging';

/**
 * Thrown by an adapter's `identify` to refuse a new connection outright (the
 * Slack workspace is already connected elsewhere). The connect fails with this
 * code and message, and the connection is removed from Nango. Any other
 * identify error still links the account, unnamed.
 */
export class ConnectionRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ConnectionRefused';
  }
}

/** A connection as an adapter sees it. Never holds a credential: calls go through `client`. */
export interface AdapterContext {
  connectionId: string;
  orgId: string;
  settings: Record<string, unknown>;
  client: ProviderClient;
  /** The signed-in user acting, when a person (not a webhook or the worker) caused the call. */
  actorId: string | null;
}

/** Who the connected account is, for the connection card. Display-only, never a secret. */
export interface AccountIdentity {
  accountName: string | null;
  accountEmail: string | null;
  externalAccountId: string | null;
  /** Small, safe facts worth showing (portal id, granted scopes...). */
  metadata?: Record<string, string | number | boolean | string[] | null>;
}

/** One person read from the provider, already mapped onto lead fields. */
export interface ImportedRecord {
  /** Stable per adapter, e.g. "airtable:tblXXXX" or "hubspot:contact". */
  objectType: string;
  externalId: string;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  location?: string | null;
  timeline?: string | null;
  motivation?: string | null;
  minBudget?: number | null;
  maxBudget?: number | null;
  bedrooms?: number | null;
  /** Everything else worth keeping on the lead, verbatim. */
  customFields?: Record<string, string>;
  /** Provider facts about the record (never shown, never a secret), e.g. `{ phoneProperty: 'mobilephone' }`. Not content. */
  meta?: Record<string, string>;
}

/** What one sync page hands back; `next` = null means the last page. */
export interface ImportPage<Cursor> {
  records: ImportedRecord[];
  next: Cursor | null;
  /**
   * Where the next run may start, for an adapter that reads incrementally
   * (Gmail). The engine stores the last one a run returned as
   * `settings.importCheckpoint`, only when the run read everything (succeeded,
   * not truncated), so a failed or cut-short run is simply read again. Never a secret.
   */
  checkpoint?: Record<string, string | number | boolean | null>;
}

/** The settings key the engine stores an adapter's import checkpoint under. */
export const IMPORT_CHECKPOINT_KEY = 'importCheckpoint';

/** A selectable thing an adapter's setup needs (an Airtable base, a table...). */
export interface SetupResource {
  id: string;
  name: string;
  /** Extra facts the setup screen shows, e.g. a table's fields. */
  detail?: Record<string, unknown>;
}

/** Where a connection stands with its provider-specific setup. */
export interface SetupState {
  complete: boolean;
  /** What the owner still has to do, in a sentence. Null when complete. */
  missing: string | null;
  /** Human summary of the current choice ("Leads · Buyers"), safe to show. */
  summary: string | null;
}

/**
 * Provider-specific setup after connecting (pick a base and table, map fields).
 * Optional: a provider that imports everything (HubSpot contacts) has none.
 */
export interface AdapterSetup {
  /** Kinds the setup screen can list, e.g. ['bases', 'tables']. */
  readonly resourceKinds: readonly string[];
  state(settings: Record<string, unknown>): SetupState;
  listResources(ctx: AdapterContext, kind: string, parentId: string | null): Promise<SetupResource[]>;
  /** Validates the owner's input against the provider and returns the settings to store. */
  saveSettings(ctx: AdapterContext, input: Record<string, unknown>): Promise<Record<string, unknown>>;
}

/**
 * A provider RealtyVA connects itself instead of through Nango (custom-email:
 * IMAP/SMTP has no OAuth and no HTTP API Nango could proxy). The owner types a
 * login; the engine seals what `verify` returns (DirectCredentialsService) on a
 * row whose nangoConnectionId is a synthetic "direct_<uuid>". `ctx.client` must
 * never be called for such a connection: the adapter opens its own login by
 * `ctx.connectionId`. Failures are thrown as NangoError so status handling is shared.
 */
export interface AdapterDirectAuth {
  /**
   * Checks a typed login against the provider (logs in) and returns what to
   * store and who the account is. `previous` is the stored login on a reconnect.
   */
  verify(input: Record<string, unknown>, previous: unknown | null): Promise<{ secret: unknown; identity: AccountIdentity }>;
  /** What the settings screen may show of a stored login: never a password or token. */
  view(secret: unknown): Record<string, unknown>;
}

/** Reads the provider page by page. The engine owns idempotency, leads and bookkeeping. */
export interface AdapterImport<Cursor = unknown> {
  /** A label for leads imported this way ("Airtable · Buyers"). */
  sourceName(settings: Record<string, unknown>): string;
  fetchPage(ctx: AdapterContext, cursor: Cursor | null): Promise<ImportPage<Cursor>>;
}

/**
 * One provider RealtyVA has built business functionality for. Adding a
 * provider = one class implementing this, registered in IntegrationsModule.
 * Nothing in the marketplace, connection or sync code changes.
 */
export interface IntegrationAdapter {
  /** Nango's provider name in its catalog (`ApiProvider.name`), e.g. "airtable". */
  readonly provider: string;
  readonly displayName: string;
  /** One or two sentences for the card and the details screen. */
  readonly description: string;
  /** Bullet points for the details screen: what it does in RealtyVA. */
  readonly features: readonly string[];
  readonly capabilities: readonly IntegrationCapability[];
  /** Shown only when Nango's catalog cannot be read; the catalog's own categories win otherwise. */
  readonly fallbackCategories: readonly string[];
  /** OAuth scopes the Nango integration must request for this adapter to work. Documentation and readiness hints. */
  readonly requiredScopes: readonly string[];
  /** Lead source provider for attribution of imported leads. */
  readonly leadSourceProvider: LeadSourceProvider | null;

  /** Reads who the connected account is. Called once on connect and on reconnect. */
  identify(ctx: AdapterContext): Promise<AccountIdentity>;
  /** A cheap authenticated call: true when the grant still works. */
  validateConnection(ctx: AdapterContext): Promise<boolean>;

  readonly setup?: AdapterSetup;
  readonly import?: AdapterImport;
  readonly lifecycle?: AdapterLifecycle;
  /** Primary sync: this app can hold the organization's copy of its approved leads (primary/primary.types.ts). */
  readonly primary?: AdapterPrimary;
  /** Set when RealtyVA connects this provider itself (a typed login), not through Nango. */
  readonly direct?: AdapterDirectAuth;
}

/**
 * For an adapter that hands its connection to another part of RealtyVA
 * (Cal.com feeds the calendar module). Every hook is best effort: a failure is
 * logged and never undoes the connection change that triggered it.
 */
export interface AdapterLifecycle {
  /** Before Nango deletes the connection, while its credentials still work. */
  beforeDisconnect?(ctx: AdapterContext): Promise<void>;
  /** After the account was disconnected in RealtyVA. */
  disconnected?(ctx: AdapterContext): Promise<void>;
  /** The grant stopped working (revoked, expired, removed from Nango). */
  accessLost?(ctx: AdapterContext, reason: string): Promise<void>;
  /** Linked again or reconnected: the grant works (possibly with new credentials). */
  accessRestored?(ctx: AdapterContext): Promise<void>;
}
