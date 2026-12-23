import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { FILE_IMPORT_REVIEW_REASON } from '@/file-import/import-rows';
import { RELEASABLE_LEAD } from '@/lead/lead-scope';

/**
 * When RealtyVA calls the leads a connected app brings in.
 *
 * Two kinds of app:
 * - form apps (Tally, Typeform, Jotform, Google Forms): every record is a
 *   person who filled the form in just now. A new response joins outreach at
 *   once, with no approval: speed matters most here.
 * - list apps (HubSpot, Follow Up Boss, Airtable, Google Sheets, Gmail): the
 *   office's own list. The owner says whether contacts added later are called
 *   as they arrive, wait for approval, or are saved into Leads without calling
 *   (`callPlan.later`): an office that keeps its database here.
 *
 * Either way, the records already in the app when it is connected (the first
 * import) are bulk data: they are held, and the owner chooses when to call
 * them (start now or schedule) on the connection, with the counts in front of
 * them. The first import belongs to one setup: another form or table, or a
 * changed field map, starts a new one (importFingerprint), so records the old
 * setup never read are not mistaken for new arrivals. A lead with something
 * to check first (no phone that can be dialed, do-not-contact, a possible
 * duplicate) always waits in Needs review.
 */

export const FORM_PROVIDERS: ReadonlySet<string> = new Set(['tally', 'typeform', 'jotform', 'google-forms']);

export type SourceKind = 'form' | 'list';
export const sourceKind = (provider: string): SourceKind => (FORM_PROVIDERS.has(provider) ? 'form' : 'list');

/** Contacts a list app adds after the first import: called as they arrive, held for approval, or saved without calling. */
export type LaterLeads = 'call' | 'review' | 'save';

/** Connection settings keys this module owns. Kept when the owner saves the app's own setup. */
export const CALL_PLAN_KEY = 'callPlan';
export const FIRST_IMPORT_KEY = 'firstImport';
/** Set while the source holds more records than one sync reads, so its first import cannot finish. */
export const IMPORT_CAPPED_KEY = 'importCapped';

/**
 * Settings keys RealtyVA writes itself, not part of the app's setup: left out of the
 * setup's fingerprint. `importCheckpoint` is adapter-interface's IMPORT_CHECKPOINT_KEY,
 * `leadPush` the legacy "Send leads" target.
 */
const ENGINE_KEYS: ReadonlySet<string> = new Set([CALL_PLAN_KEY, FIRST_IMPORT_KEY, IMPORT_CAPPED_KEY, 'importCheckpoint', 'leadPush']);

/** Records that failed during the first import are remembered (as their keys) up to this many; more and it is read again. */
export const MAX_HELD_RECORDS = 500;

/** A record's key in FirstImport.held. Plain text: jsonb refuses the NUL the importer's own key uses. */
export const heldRecordKey = (objectType: string, externalId: string) => `${objectType}\t${externalId.slice(0, 255)}`;

export interface CallPlan {
  later: LaterLeads;
  chosenAt: string;
  chosenBy: string | null;
}

/** The first full import of one setup (a form, a table, a sheet tab, with its field map) finished. */
export interface FirstImport {
  doneAt: string;
  /** The import's source name at the time ("Tally · Open house"), for people reading the row. */
  source: string;
  /** importFingerprint of the setup it read. Another form, table or field map starts over. */
  key: string;
  /** Records (heldRecordKey) that failed during it: still old records when a later run imports them, so they are held. */
  held?: string[];
}

export function readCallPlan(settings: Record<string, unknown>): CallPlan | null {
  const raw = settings[CALL_PLAN_KEY] as Partial<CallPlan> | undefined;
  if (!raw || typeof raw !== 'object' || (raw.later !== 'call' && raw.later !== 'review' && raw.later !== 'save')) return null;
  return { later: raw.later, chosenAt: String(raw.chosenAt ?? ''), chosenBy: typeof raw.chosenBy === 'string' ? raw.chosenBy : null };
}

/** JSON with object keys sorted, so the same setup always reads the same. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Which setup the settings describe: the app's own settings (form, table, sheet, field map)
 * without RealtyVA's keys. Two forms that share a name still differ here, and so does a
 * field map that now reads records the old one skipped.
 */
export function importFingerprint(settings: Record<string, unknown>): string {
  const own = Object.fromEntries(Object.entries(settings).filter(([k]) => !ENGINE_KEYS.has(k)));
  return createHash('sha256').update(stable(own)).digest('hex').slice(0, 32);
}

function readFirstImport(settings: Record<string, unknown>): FirstImport | null {
  const raw = settings[FIRST_IMPORT_KEY] as Partial<FirstImport> | undefined;
  if (!raw || typeof raw !== 'object' || typeof raw.doneAt !== 'string' || typeof raw.key !== 'string') return null;
  return { doneAt: raw.doneAt, source: String(raw.source ?? ''), key: raw.key, held: Array.isArray(raw.held) ? raw.held.map(String) : [] };
}

/** Whether the first import of the setup the settings describe has finished. A changed form, table or field map has not. */
export function firstImportDone(settings: Record<string, unknown>): boolean {
  return readFirstImport(settings)?.key === importFingerprint(settings);
}

/** Records the finished first import could not read (heldRecordKey): held when a later run brings them in. */
export function heldRecords(settings: Record<string, unknown>): ReadonlySet<string> {
  const mark = readFirstImport(settings);
  return new Set(mark && mark.key === importFingerprint(settings) ? mark.held : []);
}

/** The record limit a sync hit before reading everything, while that keeps the first import from finishing. */
export function importCapped(settings: Record<string, unknown>): number | null {
  const raw = settings[IMPORT_CAPPED_KEY] as { max?: unknown } | undefined;
  return raw && typeof raw === 'object' && typeof raw.max === 'number' ? raw.max : null;
}

/** What happens to a lead a sync creates (arrivalPolicy). */
export type ArrivalPolicy = 'hold' | 'call' | 'save';

/**
 * What happens to a lead a sync creates: `hold` waits for the owner (Needs
 * review, or the choice on the connection); `call` joins outreach at once;
 * `save` goes to Leads without outreach (Leads → Saved only). A lead with
 * something to check first waits in Needs review whatever the policy.
 */
export function arrivalPolicy(provider: string, settings: Record<string, unknown>): ArrivalPolicy {
  if (!firstImportDone(settings)) return 'hold';
  if (sourceKind(provider) === 'form') return 'call';
  const later = readCallPlan(settings)?.later;
  return later === 'call' || later === 'save' ? later : 'hold';
}

type RawDb = Pick<Prisma.TransactionClient, '$executeRaw'>;

/**
 * Writes an app's freshly saved setup over a connection's settings, keeping the call plan and the
 * first-import mark as the row holds them now (not as read before the provider call), so a plan
 * chosen or a first import finished meanwhile is never written over. Everything else goes.
 */
export const replaceAppSettings = (db: RawDb, connectionId: string, own: Record<string, unknown>) =>
  db.$executeRaw`
    UPDATE "integration_connections"
    SET "settings" = ${JSON.stringify(own)}::jsonb
          || CASE WHEN "settings" ? ${CALL_PLAN_KEY}::text THEN jsonb_build_object(${CALL_PLAN_KEY}::text, "settings" -> ${CALL_PLAN_KEY}::text) ELSE '{}'::jsonb END
          || CASE WHEN "settings" ? ${FIRST_IMPORT_KEY}::text THEN jsonb_build_object(${FIRST_IMPORT_KEY}::text, "settings" -> ${FIRST_IMPORT_KEY}::text) ELSE '{}'::jsonb END,
        "updated_at" = now()
    WHERE "id" = ${connectionId}::uuid`;

/** Stamps a finished first import (and clears the record-limit note), merged in one statement. */
export const markFirstImport = (db: RawDb, connectionId: string, mark: FirstImport) =>
  db.$executeRaw`
    UPDATE "integration_connections"
    SET "settings" = (COALESCE("settings", '{}'::jsonb) - ${IMPORT_CAPPED_KEY}::text) || jsonb_build_object(${FIRST_IMPORT_KEY}::text, ${JSON.stringify(mark)}::jsonb)
    WHERE "id" = ${connectionId}::uuid`;

/** Notes that a sync stopped at the record limit, so the first import could not finish. */
export const markImportCapped = (db: RawDb, connectionId: string, max: number, at: Date) =>
  db.$executeRaw`
    UPDATE "integration_connections"
    SET "settings" = COALESCE("settings", '{}'::jsonb) || jsonb_build_object(${IMPORT_CAPPED_KEY}::text, ${JSON.stringify({ max, at: at.toISOString() })}::jsonb)
    WHERE "id" = ${connectionId}::uuid`;

/** The settings this module keeps across a save of the app's own setup, which returns fresh settings. */
export function keptSettings(previous: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [CALL_PLAN_KEY, FIRST_IMPORT_KEY]) if (previous?.[key] !== undefined) out[key] = previous[key];
  return out;
}

/**
 * Leads of one connection that wait only because they were imported from it
 * ("Imported from X — awaiting owner approval"), with nothing else to check,
 * and that outreach could still start. Aliases: `l` lead, `r` integration record.
 */
export const readyToCall = (orgId: string, connectionId: string) => Prisma.sql`
  r.connection_id = ${connectionId}::uuid
  AND l.organization_id = ${orgId}::uuid
  AND l.merged_into_id IS NULL
  AND l.needs_review
  AND cardinality(l.review_reasons) > 0
  AND NOT EXISTS (
    SELECT 1 FROM unnest(l.review_reasons) AS x(reason)
    WHERE x.reason NOT LIKE 'Imported from % — awaiting owner approval' OR x.reason = ${FILE_IMPORT_REVIEW_REASON}
  )
  AND ${RELEASABLE_LEAD}`;
