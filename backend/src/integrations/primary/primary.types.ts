import type { AdapterContext } from '../adapters/adapter.interface';
import type { PrimaryFieldKey, PrimaryValues } from './primary-fields';

/**
 * What an app must do to hold an organization's copy of its leads. The engine
 * (PrimarySyncService) decides which leads are new or changed and keeps the
 * links; an adapter only makes the place, finds, writes and reads records.
 * Every call throws NangoError on a provider refusal and AppError on a setup
 * problem the owner can fix.
 */
export interface AdapterPrimary {
  /** Scopes the grant needs, named when the app refuses a write for lack of them. */
  readonly scopes: readonly string[];
  /** What the owner must pick in the switch dialog, or null. */
  readonly needs: 'base' | null;
  /** What the app needs from the person who connected it, in a sentence for the dialog. */
  readonly requirement: string;
  /** How the app tells two people apart, for "another lead holds this record" ("email", "email or phone"). */
  readonly sameRecordBy: string;
  /** Most records one create or update request takes. */
  readonly batchSize: number;
  /** What the owner must pick first (Airtable: a base they may add tables to). Empty when nothing. */
  options(ctx: AdapterContext): Promise<PrimaryOption[]>;
  /**
   * Makes, or finds again, the place the copy lives in with one field per key,
   * and returns what the engine stores (`PrimaryTargetState.app`). `previous`
   * is what this account stored the last time it was primary, so its table or
   * fields are reused instead of made twice.
   */
  prepare(ctx: AdapterContext, input: { optionId: string | null; previous: Record<string, unknown> | null }, keys: readonly PrimaryFieldKey[]): Promise<{ app: Record<string, unknown>; summary: string }>;
  /** The link type of copies in `app`, e.g. "airtable-primary:tblXXX". */
  objectType(app: Record<string, unknown>): string;
  /**
   * Records already in the app for these leads, by lead id: found by RealtyVA
   * ID, and (HubSpot) by email. Attached ones are then written like any copy;
   * the app's own fields on them are never changed.
   */
  match(ctx: AdapterContext, app: Record<string, unknown>, rows: PrimaryRow[]): Promise<Map<string, string>>;
  /**
   * Makes one record per row and returns them in the same order. Never
   * retried blindly (a lost answer would make two). When the app finds the
   * person instead of making one (Follow Up Boss deduplicate, a HubSpot email
   * conflict) the result says `existing` and NOTHING was written to it: the
   * engine first checks no other lead holds that record, then writes it.
   */
  create(ctx: AdapterContext, app: Record<string, unknown>, rows: PrimaryRow[]): Promise<PrimaryCreated[]>;
  /** Writes `values` (keys of the copy only) to existing records. */
  update(ctx: AdapterContext, app: Record<string, unknown>, rows: { externalId: string; values: PrimaryValues }[]): Promise<void>;
  /**
   * Records changed in the app since `since` (null = all), among `externalIds`
   * when the adapter reads by id. Values are in lead form (numbers, ISO dates,
   * booleans). Bounded per call; the engine calls again with the next ids.
   */
  read(ctx: AdapterContext, app: Record<string, unknown>, req: { since: Date | null; externalIds: string[] }): Promise<PrimaryRecord[]>;
  /** True when `read` pages through the whole copy by time, false when it reads the ids it is given. */
  readonly readsByTime: boolean;
  /** The lead left RealtyVA (merged away): delete our row (Airtable), or clear our fields (HubSpot, Follow Up Boss). */
  release(ctx: AdapterContext, app: Record<string, unknown>, externalId: string): Promise<void>;
}

export interface PrimaryOption {
  id: string;
  name: string;
  /** Null when it can be picked; otherwise why not, in a sentence. */
  disabledReason: string | null;
}

/** One lead as the adapter sees it when matching or creating. */
export interface PrimaryRow {
  leadId: string;
  values: PrimaryValues;
  /** Lower case, for matching. */
  email: string | null;
  /** E.164 when it parsed, for matching. */
  phone: string | null;
}

export interface PrimaryCreated {
  externalId: string;
  /** Found, not made: nothing was written to it yet. */
  existing: boolean;
}

export interface PrimaryRecord {
  externalId: string;
  /** The copy's RealtyVA ID, when the app returned it. */
  leadId: string | null;
  values: PrimaryValues;
  /** When the app last changed it, when it says. */
  updatedAt: Date | null;
}

/** `integration_connections.primary_target`. */
export interface PrimaryTargetState {
  v: 1;
  keys: PrimaryFieldKey[];
  /** Human summary of where the copy is ("Acme · RealtyVA Leads"). */
  summary: string;
  /** The adapter's own (base and table, property names, custom field names...). Never a credential. */
  app: Record<string, unknown>;
  /** When the copy was last read back (two-way). */
  readAt: string | null;
}

export interface PrimaryJobData {
  connectionId: string;
}

/** GET /integrations/primary-sync. */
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
    /** The latest reasons leads could not be copied, newest first. */
    failures: { leadId: string; name: string; reason: string; at: string }[];
  } | null;
  /** Connected accounts that can be primary, the current one included. */
  candidates: {
    connectionId: string;
    provider: string;
    providerName: string;
    accountName: string | null;
    accountEmail: string | null;
    /** What the owner must pick in the switch dialog ("base"), or null. */
    needs: 'base' | null;
    /** What the app needs from the person who connected it, for the dialog. */
    requirement: string;
  }[];
  fields: { key: PrimaryFieldKey; label: string; direction: 'both' | 'out'; required: boolean }[];
  /** Approved leads that would be copied. */
  eligibleLeads: number;
  /**
   * Leads waiting for approval, which do not sync until approved. quick: only
   * imported from a connected app, approvable in one go; other: something to
   * check first (phone, DNC, duplicate, a file import).
   */
  awaitingApproval: { quick: number; other: number };
  /** Two-way was on for an account before primary sync existed, and the owner has not chosen yet. */
  legacyTwoWay: boolean;
}
