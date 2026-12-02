import { Injectable } from '@nestjs/common';
import { LeadSourceProvider } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type {
  AccountIdentity,
  AdapterContext,
  AdapterImport,
  AdapterMirror,
  AdapterSetup,
  AdapterWriteBack,
  ImportPage,
  IntegrationAdapter,
  PendingFill,
  SetupResource,
  SetupState,
} from '../adapter.interface';
import { WriteRefused, isSyncField, normalize, type SyncField, type SyncValue, type SyncValues } from '../../sync/two-way';
import { NangoError } from '../../nango/nango.service';
import { LEAD_EXPORTS, exportDef, type ExportKind, type ExportValue } from '../../sync/lead-export';
import { PUSH_FIELDS, pushField, readLeadPush, type PushKind } from '../../sync/lead-mirror';
import {
  MAPPABLE,
  compatible,
  suggestFieldMap,
  toImportedRecord,
  type AirtableRecord,
  type AirtableTable,
  type FieldMap,
  type MappableField,
} from './airtable.mapping';

/**
 * Airtable through Nango. Nango's "airtable" provider proxies to
 * https://api.airtable.com, so endpoints here start at /v0.
 *
 * Endpoints (Airtable Web API):
 *  - GET /v0/meta/whoami                         who the token belongs to (email needs user.email:read)
 *  - GET /v0/meta/bases?offset=                  bases the grant can see (schema.bases:read)
 *  - GET /v0/meta/bases/{baseId}/tables          tables and fields (schema.bases:read)
 *  - GET /v0/{baseId}/{tableId}?pageSize=100&offset=&returnFieldsByFieldId=true  records (data.records:read)
 *  - PATCH /v0/{baseId}/{tableId}/{recordId}     write-back of changed cells, typecast on (data.records:write)
 *  - POST /v0/meta/bases/{baseId}/tables/{tableId}/fields  a column added from the mapping screen (schema.bases:write)
 * Airtable allows 5 requests/second per base; Nango's proxy retries its 429s.
 */

interface AirtableSettings {
  baseId: string;
  baseName: string;
  tableId: string;
  tableName: string;
  fieldMap: FieldMap;
  /** Ids of columns EstatePulse created (empty at birth), so they are filled from the leads. */
  createdColumns: string[];
  /** Value written into a created column where the lead has none, by column id. */
  columnDefaults: Record<string, string | number>;
  /** Extra lead fields sent one way (sync/lead-export.ts): export key -> column id, in `tableId`'s table. */
  exportColumns: Record<string, string>;
}

/** Airtable column type and options for each kind of extra lead field. */
const EXPORT_COLUMN: Record<ExportKind, { type: string; options?: Record<string, unknown> }> = {
  text: { type: 'singleLineText' },
  longText: { type: 'multilineText' },
  select: { type: 'singleSelect', options: { choices: [] } },
  number: { type: 'number', options: { precision: 1 } },
  dateTime: { type: 'dateTime', options: { dateFormat: { name: 'local' }, timeFormat: { name: '12hour' }, timeZone: 'client' } },
  checkbox: { type: 'checkbox', options: { icon: 'check', color: 'greenBright' } },
  url: { type: 'url' },
};
const EXPORT_TYPE_LABEL: Record<ExportKind, string> = {
  text: 'Text',
  longText: 'Long text',
  select: 'Single select',
  number: 'Number',
  dateTime: 'Date & time',
  checkbox: 'Checkbox',
  url: 'URL',
};
const EXPORT_DESCRIPTION = 'Sent by EstatePulse. Edit it there: changes made here are replaced.';

/** Column types that can take each kind of lead field sent by "Send leads". */
const PUSH_ACCEPTS: Record<PushKind, string[]> = {
  text: ['singleLineText', 'multilineText', 'richText', 'singleSelect', 'email', 'phoneNumber', 'url'],
  longText: ['multilineText', 'richText', 'singleLineText'],
  select: ['singleSelect', 'singleLineText', 'multilineText'],
  number: ['number', 'currency', 'singleLineText'],
  currency: ['currency', 'number', 'singleLineText'],
  dateTime: ['dateTime', 'date', 'singleLineText'],
  checkbox: ['checkbox', 'singleLineText'],
  url: ['url', 'singleLineText', 'multilineText'],
  email: ['email', 'singleLineText'],
  phone: ['phoneNumber', 'singleLineText'],
};

/** The column added for a field of this kind (bedrooms: no decimals). */
function pushColumnSpec(key: string, kind: PushKind): { type: string; options?: Record<string, unknown> } {
  if (kind === 'email') return { type: 'email' };
  if (kind === 'phone') return { type: 'phoneNumber' };
  if (kind === 'currency') return { type: 'currency', options: { precision: 0, symbol: '$' } };
  if (key === 'bedrooms') return { type: 'number', options: { precision: 0 } };
  return EXPORT_COLUMN[kind];
}

/** Lead fields as the owner reads them, for messages. */
const FIELD_LABEL: Record<MappableField, string> = {
  fullName: 'Full name',
  firstName: 'First name',
  lastName: 'Last name',
  email: 'Email',
  phone: 'Phone',
  location: 'Location',
  timeline: 'Timeline',
  motivation: 'Notes',
  minBudget: 'Budget (min)',
  maxBudget: 'Budget (max)',
  bedrooms: 'Bedrooms',
};

/** Airtable refused this row or value (deleted row, bad value), not the account or the request. */
function isRowRefusal(error: unknown): boolean {
  return error instanceof NangoError && error.kind === 'REJECTED' && (error.status === 404 || error.status === 422) && !isUnknownColumn(error);
}

/** Airtable no longer knows a column we wrote to (deleted in Airtable). */
function isUnknownColumn(error: unknown): boolean {
  return error instanceof NangoError && /UNKNOWN_FIELD_NAME|INVALID_FIELD|Unknown field/i.test(error.detail ?? '');
}

/** A lead value in the form a column of this type takes. */
function cellValue(type: string, value: ExportValue): string | number | boolean | null {
  if (value === null || value === '') return null;
  if (type === 'number' || type === 'currency' || type === 'percent') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (type === 'checkbox') return value === true || value === 'Yes';
  if (type === 'date') return String(value).slice(0, 10);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (type === 'singleLineText' || type === 'singleSelect') return String(value).replace(/\s*\n\s*/g, ' ').slice(0, 1000);
  return typeof value === 'number' && type === 'dateTime' ? new Date(value).toISOString() : String(value);
}

interface MirrorTarget {
  baseId: string;
  baseName: string;
  tableId: string;
  tableName: string;
  columns: Record<string, string>;
}

function readMirrorTarget(target: Record<string, unknown>): MirrorTarget {
  const t = target as Partial<MirrorTarget>;
  if (typeof t.baseId !== 'string' || typeof t.tableId !== 'string' || !ID.test(t.baseId) || !ID.test(t.tableId)) {
    throw new AppError('CONFLICT', 'Choose the Airtable table to send leads to.');
  }
  return { baseId: t.baseId, tableId: t.tableId, baseName: String(t.baseName ?? t.baseId), tableName: String(t.tableName ?? t.tableId), columns: t.columns ?? {} };
}

/** Stored export columns, when they belong to `tableId`. */
function exportColumnsOf(settings: Record<string, unknown>, tableId: string | undefined): Record<string, string> {
  const raw = settings.exportColumns as { tableId?: unknown; columns?: unknown } | undefined;
  if (!raw || typeof raw !== 'object' || raw.tableId !== tableId || !raw.columns || typeof raw.columns !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [key, id] of Object.entries(raw.columns as Record<string, unknown>)) if (exportDef(key) && typeof id === 'string' && ID.test(id)) out[key] = id;
  return out;
}

/** The scope adding a column needs. Requested on connect (requiredScopes); a grant from before lacks it until reconnected. */
const COLUMN_SCOPE = 'schema.bases:write';

/** Airtable column types a new column may have, with the label the mapping screen shows. */
const COLUMN_TYPE_LABEL: Record<string, string> = {
  singleLineText: 'Single line text',
  multilineText: 'Long text',
  singleSelect: 'Single select',
  email: 'Email',
  phoneNumber: 'Phone number',
  number: 'Number',
  currency: 'Currency',
};

/** Per lead field: the default name of a new column and the types it may have (first = the default type). */
const NEW_COLUMN: Record<MappableField, { name: string; types: string[] }> = {
  fullName: { name: 'Full Name', types: ['singleLineText', 'multilineText', 'singleSelect'] },
  firstName: { name: 'First Name', types: ['singleLineText', 'multilineText', 'singleSelect'] },
  lastName: { name: 'Last Name', types: ['singleLineText', 'multilineText', 'singleSelect'] },
  email: { name: 'Email', types: ['email', 'singleLineText'] },
  phone: { name: 'Phone', types: ['phoneNumber', 'singleLineText'] },
  location: { name: 'Location', types: ['singleLineText', 'multilineText', 'singleSelect'] },
  timeline: { name: 'Timeline', types: ['singleLineText', 'singleSelect', 'multilineText'] },
  motivation: { name: 'Notes', types: ['multilineText', 'singleLineText', 'singleSelect'] },
  minBudget: { name: 'Min Budget', types: ['currency', 'number', 'singleLineText'] },
  maxBudget: { name: 'Max Budget', types: ['currency', 'number', 'singleLineText'] },
  bedrooms: { name: 'Bedrooms', types: ['number', 'singleSelect', 'singleLineText'] },
};
const COLUMN_DESCRIPTION = 'Added by EstatePulse. Filled and kept in sync from the leads.';
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CURRENCY_SYMBOL = /^[^\s\d]{1,5}$/;

/** The options Airtable needs to create a column of this type. */
function columnOptions(type: string, defaultValue: string | number | null, symbol: string): Record<string, unknown> | null {
  if (type === 'number') return { precision: 0 };
  if (type === 'currency') return { precision: 0, symbol };
  if (type === 'singleSelect') return { choices: defaultValue === null ? [] : [{ name: String(defaultValue) }] };
  return null;
}

/** The lead field a new column's default value is checked as (a full name is a name). */
const defaultField = (target: MappableField): SyncField => (target === 'fullName' ? 'firstName' : target);

const ID = /^[A-Za-z0-9]{3,32}$/;
const RECORD_ID = /^rec[A-Za-z0-9]{3,32}$/;

/** Column types EstatePulse writes text into. Formula, lookup, rollup, date and the like are read-only here. */
const WRITABLE_TEXT = new Set(['singleLineText', 'multilineText', 'richText', 'email', 'phoneNumber', 'url', 'singleSelect']);
/** Column types that take a number. Percent and rating are excluded: a budget there would be nonsense. */
const WRITABLE_NUMBER = new Set(['number', 'currency']);
const NUMERIC_FIELDS: ReadonlySet<SyncField> = new Set(['minBudget', 'maxBudget', 'bedrooms']);

/** Whether EstatePulse may write `target` into a column of this type. */
function writable(type: string, target: MappableField): boolean {
  if (target === 'fullName' || !NUMERIC_FIELDS.has(target as SyncField)) return WRITABLE_TEXT.has(type);
  return WRITABLE_NUMBER.has(type) || WRITABLE_TEXT.has(type);
}

/** Lead fields a field map exchanges: a full-name column carries first and last name. */
function syncedFields(map: FieldMap): SyncField[] {
  const out = new Set<SyncField>();
  for (const target of Object.keys(map) as MappableField[]) {
    if (!map[target]) continue;
    if (target === 'fullName') {
      out.add('firstName');
      out.add('lastName');
    } else if (isSyncField(target)) out.add(target);
  }
  return [...out];
}
const RECORD_PAGE_SIZE = 100;

/** Column ids EstatePulse created, as stored (the setup may not be saved yet). */
function createdColumnsOf(settings: Record<string, unknown>): string[] {
  const list = settings.createdColumns;
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === 'string' && ID.test(v)) : [];
}

/** The saved settings, or null when the owner has not finished setup. */
function readSettings(settings: Record<string, unknown>): AirtableSettings | null {
  const { baseId, baseName, tableId, tableName, fieldMap } = settings as Partial<AirtableSettings>;
  if (typeof baseId !== 'string' || typeof tableId !== 'string' || !fieldMap || typeof fieldMap !== 'object') return null;
  return {
    baseId,
    tableId,
    baseName: String(baseName ?? baseId),
    tableName: String(tableName ?? tableId),
    fieldMap,
    createdColumns: createdColumnsOf(settings),
    columnDefaults: columnDefaultsOf(settings),
    exportColumns: exportColumnsOf(settings, tableId),
  };
}

/** Default values of created columns, as stored. */
function columnDefaultsOf(settings: Record<string, unknown>): Record<string, string | number> {
  const raw = settings.columnDefaults;
  const out: Record<string, string | number> = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, v] of Object.entries(raw as Record<string, unknown>)) if (ID.test(id) && (typeof v === 'string' || typeof v === 'number')) out[id] = v;
  }
  return out;
}

/** Synced lead fields that live in a column EstatePulse created. */
function blankFieldsOf(s: AirtableSettings): SyncField[] {
  if (!s.createdColumns.length) return [];
  const created = new Set(s.createdColumns);
  const inCreated: FieldMap = {};
  for (const target of Object.keys(s.fieldMap) as MappableField[]) if (created.has(s.fieldMap[target]!)) inCreated[target] = s.fieldMap[target];
  return syncedFields(inCreated);
}

interface NewColumn {
  target: MappableField;
  name: string;
  type: string;
  defaultValue: string | number | null;
  symbol: string;
}

/** One column the owner asked for: name, Airtable type and an optional default, checked against the lead field. */
function parseNewColumn(raw: unknown): NewColumn {
  const c = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof c.target !== 'string' || !(MAPPABLE as readonly string[]).includes(c.target)) throw new AppError('VALIDATION_ERROR', 'Unknown lead field.');
  const target = c.target as MappableField;
  const spec = NEW_COLUMN[target];
  const name = (typeof c.name === 'string' ? c.name.replace(/\s+/g, ' ').trim() : '') || spec.name;
  if (name.length > 100) throw new AppError('VALIDATION_ERROR', 'A column name can be at most 100 characters.');

  const type = typeof c.type === 'string' && c.type ? c.type : spec.types[0];
  if (!spec.types.includes(type)) {
    throw new AppError('VALIDATION_ERROR', `A ${COLUMN_TYPE_LABEL[type] ?? type} column cannot hold ${name}. Choose ${spec.types.map((t) => COLUMN_TYPE_LABEL[t]).join(', ')}.`);
  }

  const symbol = typeof c.currencySymbol === 'string' && c.currencySymbol.trim() ? c.currencySymbol.trim() : '$';
  if (type === 'currency' && !CURRENCY_SYMBOL.test(symbol)) throw new AppError('VALIDATION_ERROR', 'The currency symbol should be like $, ₹ or AED.');

  let defaultValue: string | number | null = null;
  const rawDefault = typeof c.defaultValue === 'number' ? String(c.defaultValue) : typeof c.defaultValue === 'string' ? c.defaultValue.trim() : '';
  if (rawDefault) {
    const field = defaultField(target);
    defaultValue = normalize(field, rawDefault);
    if (defaultValue === null || (typeof defaultValue === 'number' && !/\d/.test(rawDefault))) {
      throw new AppError('VALIDATION_ERROR', `The default value of "${name}" must be a number.`);
    }
    if (target === 'email' && !EMAIL.test(String(defaultValue))) throw new AppError('VALIDATION_ERROR', `The default value of "${name}" must be an email address.`);
    if (String(defaultValue).length > 255 && target !== 'motivation') throw new AppError('VALIDATION_ERROR', `The default value of "${name}" is too long.`);
  }
  return { target, name, type, defaultValue, symbol };
}

/** For "Send leads": every field, the columns that can take it, and a first guess by column name. */
function pushableOf(t: AirtableTable) {
  const suggested = suggestFieldMap(t);
  const used = new Set<string>();
  return PUSH_FIELDS.map((f) => {
    const fits = t.fields.filter((c) => PUSH_ACCEPTS[f.kind].includes(c.type));
    const byName = fits.find((c) => !used.has(c.id) && squashName(c.name) === squashName(f.label));
    const byHint = (MAPPABLE as readonly string[]).includes(f.key) ? fits.find((c) => c.id === suggested[f.key as MappableField] && !used.has(c.id)) : undefined;
    const guess = byName ?? byHint ?? null;
    if (guess) used.add(guess.id);
    return { key: f.key, label: f.label, core: f.core, typeLabel: COLUMN_TYPE_LABEL[pushColumnSpec(f.key, f.kind).type] ?? EXPORT_TYPE_LABEL[f.kind as ExportKind] ?? f.kind, columns: fits.map((c) => c.id), suggested: guess?.id ?? null };
  });
}
const squashName = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');

/** A table as the setup screen shows it: its columns, a suggested mapping, and what each lead field may use. */
function tableResource(t: AirtableTable): SetupResource {
  return {
    id: t.id,
    name: t.name,
    detail: {
      fields: t.fields.map((f) => ({ id: f.id, name: f.name, type: f.type })),
      suggestedFieldMap: suggestFieldMap(t),
      compatibility: Object.fromEntries(MAPPABLE.map((m) => [m, t.fields.filter((f) => compatible(f.type, m)).map((f) => f.id)])),
      // Columns EstatePulse can also write to (two-way); the rest are read only (formula, lookup...).
      writable: Object.fromEntries(MAPPABLE.map((m) => [m, t.fields.filter((f) => compatible(f.type, m) && writable(f.type, m)).map((f) => f.id)])),
      exportable: LEAD_EXPORTS.map((d) => ({ key: d.key, label: d.label, typeLabel: EXPORT_TYPE_LABEL[d.kind] })),
      pushable: pushableOf(t),
      newColumns: Object.fromEntries(
        MAPPABLE.map((m) => [m, { name: NEW_COLUMN[m].name, types: NEW_COLUMN[m].types.map((type) => ({ type, label: COLUMN_TYPE_LABEL[type] })) }]),
      ),
    },
  };
}

interface Cursor {
  offset: string | null;
}

@Injectable()
export class AirtableAdapter implements IntegrationAdapter {
  readonly provider = 'airtable';
  readonly displayName = 'Airtable';
  readonly description = 'Sync leads with your Airtable table, both ways.';
  readonly features = [
    'Pick any base and table',
    'Columns matched automatically',
    'Two-way sync',
    'No duplicate leads',
    'Add columns from EstatePulse',
    'Send status, score & more',
  ] as const;
  readonly capabilities = ['lead_import', 'tables'] as const;
  readonly fallbackCategories = ['productivity'] as const;
  /** Asked for on every connect: reading, two-way sync (data.records:write) and adding columns (schema.bases:write). */
  readonly requiredScopes = ['schema.bases:read', 'schema.bases:write', 'data.records:read', 'data.records:write', 'user.email:read'] as const;
  readonly leadSourceProvider = LeadSourceProvider.AIRTABLE;

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    const me = await ctx.client.get<{ id?: string; email?: string; scopes?: string[] }>('/v0/meta/whoami');
    return {
      accountName: me.email ?? null,
      accountEmail: me.email ?? null,
      externalAccountId: me.id ?? null,
      metadata: { scopes: Array.isArray(me.scopes) ? me.scopes.filter((s) => typeof s === 'string') : [] },
    };
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      await ctx.client.get('/v0/meta/whoami');
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly setup: AdapterSetup = {
    resourceKinds: ['bases', 'tables'],

    state: (settings): SetupState => {
      const s = readSettings(settings);
      if (!s) return { complete: false, missing: 'Choose the base and table your leads are in.', summary: null };
      if (!s.fieldMap.email && !s.fieldMap.phone) {
        return { complete: false, missing: 'Map an email or a phone column so leads can be contacted.', summary: `${s.baseName} · ${s.tableName}` };
      }
      return { complete: true, missing: null, summary: `${s.baseName} · ${s.tableName}` };
    },

    listResources: async (ctx, kind, parentId): Promise<SetupResource[]> => {
      if (kind === 'bases') return this.listBases(ctx);
      if (kind === 'tables') {
        if (!parentId || !ID.test(parentId)) throw new AppError('VALIDATION_ERROR', 'Choose a base first.');
        const tables = await this.listTables(ctx, parentId);
        return tables.map((t) => tableResource(t));
      }
      throw new AppError('VALIDATION_ERROR', `Airtable has no "${kind}" to list.`);
    },

    saveSettings: async (ctx, input) => {
      const baseId = typeof input.baseId === 'string' ? input.baseId : '';
      const tableId = typeof input.tableId === 'string' ? input.tableId : '';
      if (!ID.test(baseId) || !ID.test(tableId)) throw new AppError('VALIDATION_ERROR', 'Choose a base and a table.');

      // Re-read from Airtable: the ids must be ones this grant can see, never trusted from the browser.
      const bases = await this.listBases(ctx);
      const base = bases.find((b) => b.id === baseId);
      if (!base) throw new AppError('VALIDATION_ERROR', 'That base is not shared with this Airtable connection.');
      const table = (await this.listTables(ctx, baseId)).find((t) => t.id === tableId);
      if (!table) throw new AppError('VALIDATION_ERROR', 'That table no longer exists in the base.');

      const requested = (input.fieldMap && typeof input.fieldMap === 'object' ? input.fieldMap : suggestFieldMap(table)) as Record<string, unknown>;
      const fieldMap: FieldMap = {};
      for (const [target, fieldId] of Object.entries(requested)) {
        if (fieldId === null || fieldId === '' || fieldId === undefined) continue;
        if (!(MAPPABLE as readonly string[]).includes(target)) throw new AppError('VALIDATION_ERROR', `Unknown lead field "${target}".`);
        const field = table.fields.find((f) => f.id === fieldId);
        if (!field) throw new AppError('VALIDATION_ERROR', `The column mapped to ${target} is not in "${table.name}".`);
        if (!compatible(field.type, target as MappableField)) {
          throw new AppError('VALIDATION_ERROR', `"${field.name}" (${field.type}) cannot be used as ${target}.`);
        }
        fieldMap[target as MappableField] = field.id;
      }
      if (!fieldMap.email && !fieldMap.phone) throw new AppError('VALIDATION_ERROR', 'Map an email or a phone column so leads can be contacted.');

      // Columns EstatePulse created stay remembered while they exist in the chosen table.
      const inTable = (id: string) => table.fields.some((f) => f.id === id);
      const createdColumns = createdColumnsOf(ctx.settings).filter(inTable);
      const columnDefaults = Object.fromEntries(Object.entries(columnDefaultsOf(ctx.settings)).filter(([id]) => inTable(id)));
      // Extra lead fields: the owner's list when sent (one can be stopped), else what is stored; columns must still exist.
      const exportRequested =
        input.exportColumns && typeof input.exportColumns === 'object'
          ? exportColumnsOf({ exportColumns: { tableId, columns: input.exportColumns } }, tableId)
          : exportColumnsOf(ctx.settings, tableId);
      const mappedIds = new Set(Object.values(fieldMap));
      const exportColumns = Object.fromEntries(Object.entries(exportRequested).filter(([, id]) => inTable(id) && !mappedIds.has(id)));
      const settings: AirtableSettings = { baseId, baseName: base.name, tableId, tableName: table.name, fieldMap, createdColumns, columnDefaults, exportColumns };
      const pendingFill = this.pendingFill(ctx.settings, settings);
      return { ...settings, exportColumns: { tableId, columns: exportColumns }, ...(pendingFill ? { pendingFill } : {}) };
    },

    createResource: async (ctx, kind, input) => {
      if (kind === 'export_columns') return this.createExportColumns(ctx, input);
      if (kind === 'push_columns') return this.createPushColumns(ctx, input);
      if (kind !== 'columns') throw new AppError('VALIDATION_ERROR', `Airtable cannot create "${kind}" from EstatePulse.`);
      const baseId = typeof input.baseId === 'string' ? input.baseId : '';
      const tableId = typeof input.tableId === 'string' ? input.tableId : '';
      if (!ID.test(baseId) || !ID.test(tableId)) throw new AppError('VALIDATION_ERROR', 'Choose a base and a table.');
      const requested = Array.isArray(input.columns) ? (input.columns as unknown[]) : [];
      if (!requested.length || requested.length > MAPPABLE.length) throw new AppError('VALIDATION_ERROR', 'Choose the columns to add.');

      // Read live, never trusted from the browser: the table must be one this grant can see.
      const table = (await this.listTables(ctx, baseId)).find((t) => t.id === tableId);
      if (!table) throw new AppError('VALIDATION_ERROR', 'That table no longer exists in the base, or is not shared with this connection.');

      const columns: NewColumn[] = [];
      for (const raw of requested) {
        const column = parseNewColumn(raw);
        if (columns.some((x) => x.target === column.target)) continue;
        if (columns.some((x) => x.name.toLowerCase() === column.name.toLowerCase())) {
          throw new AppError('VALIDATION_ERROR', `Two new columns are both called "${column.name}".`);
        }
        columns.push(column);
      }

      const created: FieldMap = {};
      const born: string[] = [];
      const defaults = columnDefaultsOf(ctx.settings);
      for (const { target, name, type, defaultValue, symbol } of columns) {
        const existing = table.fields.find((f) => f.name.trim().toLowerCase() === name.toLowerCase());
        if (existing) {
          // Already there (added in Airtable, or a retry): use it rather than fail, when it can hold this field.
          if (!compatible(existing.type, target)) {
            throw new AppError('VALIDATION_ERROR', `"${table.name}" already has a column called "${existing.name}" that cannot hold this field. Pick another name.`);
          }
          created[target] = existing.id;
          continue;
        }
        const options = columnOptions(type, defaultValue, symbol);
        let field: { id?: string; name?: string; type?: string };
        try {
          field = await ctx.client.post(`/v0/meta/bases/${encodeURIComponent(baseId)}/tables/${encodeURIComponent(tableId)}/fields`, {
            name,
            type,
            description: COLUMN_DESCRIPTION,
            ...(options ? { options } : {}),
          });
        } catch (error) {
          throw this.columnError(error, name, Object.keys(created).length);
        }
        if (!field.id) throw new AppError('UPSTREAM_ERROR', `Airtable did not confirm the "${name}" column. Refresh and check the table.`);
        table.fields.push({ id: field.id, name: field.name ?? name, type: field.type ?? type });
        created[target] = field.id;
        born.push(field.id);
        if (defaultValue !== null) defaults[field.id] = defaultValue;
      }

      this.tableCache.delete(`${ctx.connectionId}:${tableId}`);
      const createdColumns = [...new Set([...createdColumnsOf(ctx.settings), ...born])].slice(-100);
      const resource = tableResource(table);
      resource.detail = { ...resource.detail, createdFieldMap: created };
      return { resource, settings: { ...ctx.settings, createdColumns, columnDefaults: defaults } };
    },
  };

  readonly import: AdapterImport<Cursor> = {
    sourceName: (settings) => {
      const s = readSettings(settings);
      return s ? `Airtable · ${s.tableName}` : 'Airtable';
    },

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const s = readSettings(ctx.settings);
      if (!s) throw new AppError('CONFLICT', 'Finish the Airtable setup (base, table and field mapping) before syncing.');
      // The schema is read fresh at the start of every run, then reused by its pages; a renamed column keeps its id.
      if (!cursor) this.tableCache.delete(`${ctx.connectionId}:${s.tableId}`);
      const table = await this.tableFor(ctx, s);
      // Airtable leaves empty cells out of a record, so a deleted column would read as "emptied" on every row and
      // two-way sync would blank that field on every lead. Stop with the reason instead; nothing is changed.
      const gone = (Object.keys(s.fieldMap) as MappableField[]).filter((target) => !table.fields.some((f) => f.id === s.fieldMap[target]));
      if (gone.length) {
        throw new AppError('CONFLICT', `The Airtable column mapped to ${gone.map((g) => FIELD_LABEL[g]).join(', ')} was deleted. Open the mapping, pick a column and save.`);
      }
      const params: Record<string, string> = { pageSize: String(RECORD_PAGE_SIZE), returnFieldsByFieldId: 'true' };
      if (cursor?.offset) params.offset = cursor.offset;
      const page = await ctx.client.get<{ records?: AirtableRecord[]; offset?: string }>(
        `/v0/${encodeURIComponent(s.baseId)}/${encodeURIComponent(s.tableId)}`,
        params,
      );
      const blank = blankFieldsOf(s);
      // Extra lead-field columns are EstatePulse's own: read for comparison only, never imported as custom fields.
      const exports = Object.entries(s.exportColumns).filter(([, id]) => table.fields.some((f) => f.id === id));
      const skip = new Set(exports.map(([, id]) => id));
      // "Send leads" columns in this same table (status, score...) are EstatePulse's too: not imported back as
      // custom fields, or every status change would look like a changed row. Columns the import maps still import.
      const push = readLeadPush(ctx.settings);
      if (push && push.target.tableId === s.tableId) {
        const mapped = new Set(Object.values(s.fieldMap));
        for (const id of Object.values(push.target.columns)) if (!mapped.has(id)) skip.add(id);
      }
      return {
        records: (page.records ?? []).map((r) => {
          const record = toImportedRecord(r, table, s.fieldMap, skip);
          return {
            ...record,
            ...(blank.length ? { blankFields: blank } : {}),
            ...(exports.length ? { exported: Object.fromEntries(exports.map(([key, id]) => [key, r.fields[id] ?? null])) } : {}),
          };
        }),
        next: page.offset ? { offset: page.offset } : null,
      };
    },
  };

  readonly mirror: AdapterMirror = {
    batchSize: 10,
    objectType: (target) => `airtable-out:${readMirrorTarget(target).tableId}`,
    importObjectType: (target) => `airtable:${readMirrorTarget(target).tableId}`,

    validate: async (ctx, input) => {
      const baseId = typeof input.baseId === 'string' ? input.baseId : '';
      const tableId = typeof input.tableId === 'string' ? input.tableId : '';
      if (!ID.test(baseId) || !ID.test(tableId)) throw new AppError('VALIDATION_ERROR', 'Choose a base and a table.');
      const base = (await this.listBases(ctx)).find((b) => b.id === baseId);
      if (!base) throw new AppError('VALIDATION_ERROR', 'That base is not shared with this Airtable connection.');
      const table = (await this.listTables(ctx, baseId)).find((t) => t.id === tableId);
      if (!table) throw new AppError('VALIDATION_ERROR', 'That table no longer exists in the base.');

      const raw = input.columns && typeof input.columns === 'object' ? (input.columns as Record<string, unknown>) : {};
      const columns: Record<string, string> = {};
      const taken = new Map<string, string>();
      for (const [key, id] of Object.entries(raw)) {
        if (id === null || id === '' || id === undefined) continue;
        const field = pushField(key);
        if (!field) throw new AppError('VALIDATION_ERROR', `Unknown lead field "${key}".`);
        const column = table.fields.find((f) => f.id === id);
        if (!column) throw new AppError('VALIDATION_ERROR', `The column for ${field.label} is not in "${table.name}". Refresh and pick again.`);
        if (!PUSH_ACCEPTS[field.kind].includes(column.type)) throw new AppError('VALIDATION_ERROR', `"${column.name}" cannot hold ${field.label}. Pick another column.`);
        if (taken.has(column.id)) throw new AppError('VALIDATION_ERROR', `"${column.name}" is picked for both ${taken.get(column.id)} and ${field.label}.`);
        taken.set(column.id, field.label);
        columns[key] = column.id;
      }
      if (!Object.keys(columns).length) throw new AppError('VALIDATION_ERROR', 'Pick at least one field to send.');
      if (!columns.email && !columns.phone && !columns.fullName && !columns.firstName) {
        throw new AppError('VALIDATION_ERROR', 'Send at least the name, email or phone, so each row shows who the lead is.');
      }
      const target: MirrorTarget = { baseId, baseName: base.name, tableId, tableName: table.name, columns };
      this.tableCache.delete(`${ctx.connectionId}:${tableId}`);
      return { target: { ...target }, summary: `${base.name} · ${table.name}` };
    },

    createRows: async (ctx, target, rows) => {
      const t = readMirrorTarget(target);
      const table = await this.mirrorTable(ctx, t);
      let res: { records?: { id: string }[] };
      try {
        res = await ctx.client.post(
          `/v0/${encodeURIComponent(t.baseId)}/${encodeURIComponent(t.tableId)}`,
          { records: rows.map((values) => ({ fields: this.mirrorFields(table, t, values) })), typecast: true },
          // Never retried blindly: a lost answer would otherwise add the rows twice. The queue retries rate limits.
          { retries: 0 },
        );
      } catch (error) {
        throw this.mirrorError(ctx, t, error);
      }
      const ids = (res.records ?? []).map((r) => r.id);
      if (ids.length !== rows.length) throw new AppError('UPSTREAM_ERROR', 'Airtable did not confirm every new row.');
      return ids;
    },

    updateRows: async (ctx, target, rows) => {
      const t = readMirrorTarget(target);
      const table = await this.mirrorTable(ctx, t);
      const records = rows
        .filter((r) => RECORD_ID.test(r.externalId))
        .map((r) => ({ id: r.externalId, fields: this.mirrorFields(table, t, r.values) }));
      if (!records.length) return;
      try {
        await ctx.client.patch(`/v0/${encodeURIComponent(t.baseId)}/${encodeURIComponent(t.tableId)}`, { records, typecast: true });
      } catch (error) {
        throw this.mirrorError(ctx, t, error);
      }
    },
  };

  readonly writeBack: AdapterWriteBack = {
    writeScopes: ['data.records:write'],

    exportRows: async (ctx, rows) => {
      const s = readSettings(ctx.settings);
      if (!s) return;
      const objectType = `airtable:${s.tableId}`;
      const table = await this.tableFor(ctx, s);
      const records = rows
        .filter((r) => r.objectType === objectType && RECORD_ID.test(r.externalId))
        .map((r) => {
          const fields: Record<string, string | number | boolean | null> = {};
          for (const [key, value] of Object.entries(r.values)) {
            // A column deleted or retyped in Airtable is skipped here, never sent as a wrong type.
            const column = table.fields.find((f) => f.id === s.exportColumns[key]);
            if (column) fields[column.id] = cellValue(column.type, value);
          }
          return { id: r.externalId, fields };
        })
        .filter((r) => Object.keys(r.fields).length);
      const url = `/v0/${encodeURIComponent(s.baseId)}/${encodeURIComponent(s.tableId)}`;
      // Airtable takes 10 records per update; typecast adds a new status as a select option.
      for (let i = 0; i < records.length; i += 10) {
        const batch = records.slice(i, i + 10);
        try {
          await ctx.client.patch(url, { records: batch, typecast: true });
        } catch (error) {
          if (isUnknownColumn(error)) this.tableCache.delete(`${ctx.connectionId}:${s.tableId}`);
          if (!isRowRefusal(error)) throw error;
          // One deleted row or refused value fails the batch: write the rest one by one, skip the bad one.
          for (const record of batch) {
            try {
              await ctx.client.patch(url, { records: [record], typecast: true });
            } catch (rowError) {
              if (!isRowRefusal(rowError)) throw rowError;
            }
          }
        }
      }
    },

    fields: (settings) => {
      const s = readSettings(settings);
      return s ? syncedFields(s.fieldMap) : [];
    },

    writableFields: async (ctx) => {
      const s = readSettings(ctx.settings);
      if (!s) return [];
      const table = await this.tableFor(ctx, s);
      const type = (fieldId: string | undefined) => table.fields.find((f) => f.id === fieldId)?.type ?? null;
      const out = new Set<SyncField>();
      for (const target of Object.keys(s.fieldMap) as MappableField[]) {
        const t = type(s.fieldMap[target]);
        if (!t || !writable(t, target)) continue;
        if (target === 'fullName') {
          // A separate first/last column wins over the full name for that part.
          if (!s.fieldMap.firstName) out.add('firstName');
          if (!s.fieldMap.lastName) out.add('lastName');
        } else if (isSyncField(target)) out.add(target);
      }
      return [...out];
    },

    push: async (ctx, target, changes, current) => {
      const s = readSettings(ctx.settings);
      if (!s) throw new WriteRefused('Finish the Airtable setup before changes can be written back.');
      if (target.objectType !== `airtable:${s.tableId}`) {
        throw new WriteRefused(`This row is in a table that is no longer synced (now "${s.tableName}"); the change stays in EstatePulse.`);
      }
      if (!RECORD_ID.test(target.externalId)) throw new WriteRefused('This Airtable row id is not valid.');
      const table = await this.tableFor(ctx, s);
      const column = (target: MappableField) => table.fields.find((f) => f.id === s.fieldMap[target]);

      const fields: Record<string, string | number | null> = {};
      const put = (mapped: MappableField, value: SyncValue) => {
        const col = column(mapped);
        if (!col || !writable(col.type, mapped)) return;
        // Typed for the column: a number column never gets NaN, a single-line column never gets a line break.
        fields[col.id] = cellValue(col.type, value) as string | number | null;
      };

      for (const [field, value] of Object.entries(changes) as [SyncField, SyncValue][]) {
        if ((field === 'firstName' || field === 'lastName') && !s.fieldMap[field] && s.fieldMap.fullName) continue;
        put(field, value);
      }
      // First or last name changed and the table keeps one name column: write the whole name.
      const nameChanged = ('firstName' in changes && !s.fieldMap.firstName) || ('lastName' in changes && !s.fieldMap.lastName);
      if (nameChanged && s.fieldMap.fullName) {
        const first = ('firstName' in changes ? changes.firstName : current.firstName) ?? null;
        const last = ('lastName' in changes ? changes.lastName : current.lastName) ?? null;
        const full = [first, last].filter((part) => part !== null && String(part).trim()).join(' ').trim();
        put('fullName', full || null);
      }
      if (!Object.keys(fields).length) return;

      await ctx.client.patch(
        `/v0/${encodeURIComponent(s.baseId)}/${encodeURIComponent(s.tableId)}/${encodeURIComponent(target.externalId)}`,
        // typecast: a new value for a single-select column is added as an option instead of rejected.
        { fields, typecast: true },
      );
    },
  };

  /**
   * Columns this save newly maps that EstatePulse created (so they are empty):
   * the sync worker fills them once, from each row's lead or the column's default.
   */
  private pendingFill(before: Record<string, unknown>, next: AirtableSettings): PendingFill | null {
    const prev = readSettings(before);
    const created = new Set(next.createdColumns);
    const fresh: FieldMap = {};
    const defaults: SyncValues = {};
    for (const target of Object.keys(next.fieldMap) as MappableField[]) {
      const column = next.fieldMap[target]!;
      if (!created.has(column)) continue;
      // Mapped before to this very column: it was filled then.
      if (prev && prev.tableId === next.tableId && prev.fieldMap[target] === column) continue;
      fresh[target] = column;
      const value = next.columnDefaults[column];
      if (value === undefined) continue;
      // A full-name column's default is written as the name (first name, no last name).
      if (target === 'fullName') {
        if (!next.fieldMap.firstName) defaults.firstName = value;
      } else if (isSyncField(target)) defaults[target] = value;
    }
    const fields = syncedFields(fresh);
    // Still waiting from an earlier save of the same table: keep those columns too.
    const stored = before.pendingFill as PendingFill | undefined;
    const earlier = prev?.tableId === next.tableId && stored && Array.isArray(stored.fields) ? stored : undefined;
    if (!fields.length && !earlier) return null;
    const merged = new Set([...(earlier?.fields ?? []), ...fields].filter((f) => syncedFields(next.fieldMap).includes(f)));
    if (!merged.size) return null;
    return { objectType: `airtable:${next.tableId}`, fields: [...merged], defaults: { ...(earlier?.defaults ?? {}), ...defaults } };
  }

  /**
   * One click: adds a column for each chosen extra lead field (reusing a column
   * of the same name and type), stores them, and returns the refreshed table.
   * The next sync fills them; every sync after keeps them current.
   */
  private async createExportColumns(ctx: AdapterContext, input: Record<string, unknown>): Promise<{ resource: SetupResource; settings: Record<string, unknown> }> {
    const baseId = typeof input.baseId === 'string' ? input.baseId : '';
    const tableId = typeof input.tableId === 'string' ? input.tableId : '';
    if (!ID.test(baseId) || !ID.test(tableId)) throw new AppError('VALIDATION_ERROR', 'Choose a base and a table.');
    const keys = [...new Set(Array.isArray(input.keys) ? input.keys.filter((k): k is string => typeof k === 'string') : [])];
    if (!keys.length || keys.length > LEAD_EXPORTS.length || keys.some((k) => !exportDef(k))) throw new AppError('VALIDATION_ERROR', 'Choose the lead fields to send.');

    const table = (await this.listTables(ctx, baseId)).find((t) => t.id === tableId);
    if (!table) throw new AppError('VALIDATION_ERROR', 'That table no longer exists in the base, or is not shared with this connection.');

    const columns = exportColumnsOf(ctx.settings, tableId);
    let done = 0;
    for (const key of keys) {
      if (columns[key] && table.fields.some((f) => f.id === columns[key])) continue;
      const def = exportDef(key)!;
      const spec = EXPORT_COLUMN[def.kind];
      const taken = (name: string) => table.fields.find((f) => f.name.trim().toLowerCase() === name.toLowerCase());
      // Same name and type already there (added earlier): use it. Same name, other type: add "(EstatePulse)".
      const same = taken(def.label);
      if (same && same.type === spec.type) {
        columns[key] = same.id;
        continue;
      }
      const name = same ? `${def.label} (EstatePulse)` : def.label;
      const existing = taken(name);
      if (existing) {
        if (existing.type !== spec.type) throw new AppError('VALIDATION_ERROR', `"${table.name}" already has a "${name}" column of another type. Rename it in Airtable, then try again.`);
        columns[key] = existing.id;
        continue;
      }
      let field: { id?: string; name?: string; type?: string };
      try {
        field = await ctx.client.post(`/v0/meta/bases/${encodeURIComponent(baseId)}/tables/${encodeURIComponent(tableId)}/fields`, {
          name,
          type: spec.type,
          description: EXPORT_DESCRIPTION,
          ...(spec.options ? { options: spec.options } : {}),
        });
      } catch (error) {
        throw this.columnError(error, name, done);
      }
      if (!field.id) throw new AppError('UPSTREAM_ERROR', `Airtable did not confirm the "${name}" column. Refresh and check the table.`);
      table.fields.push({ id: field.id, name: field.name ?? name, type: field.type ?? spec.type });
      columns[key] = field.id;
      done++;
    }

    this.tableCache.delete(`${ctx.connectionId}:${tableId}`);
    const resource = tableResource(table);
    resource.detail = { ...resource.detail, exportColumns: columns };
    return { resource, settings: { ...ctx.settings, exportColumns: { tableId, columns } } };
  }

  /**
   * "Send leads" setup: adds a column for each chosen field that has none
   * (reusing one of the same name that fits). Settings are unchanged: the
   * owner saves the choice. Returns the table with `detail.pushColumns`.
   */
  private async createPushColumns(ctx: AdapterContext, input: Record<string, unknown>): Promise<{ resource: SetupResource; settings: Record<string, unknown> }> {
    const baseId = typeof input.baseId === 'string' ? input.baseId : '';
    const tableId = typeof input.tableId === 'string' ? input.tableId : '';
    if (!ID.test(baseId) || !ID.test(tableId)) throw new AppError('VALIDATION_ERROR', 'Choose a base and a table.');
    const keys = [...new Set(Array.isArray(input.keys) ? input.keys.filter((k): k is string => typeof k === 'string') : [])];
    if (!keys.length || keys.length > PUSH_FIELDS.length || keys.some((k) => !pushField(k))) throw new AppError('VALIDATION_ERROR', 'Choose the fields to add.');
    const table = (await this.listTables(ctx, baseId)).find((t) => t.id === tableId);
    if (!table) throw new AppError('VALIDATION_ERROR', 'That table no longer exists in the base, or is not shared with this connection.');

    const created: Record<string, string> = {};
    let done = 0;
    for (const key of keys) {
      const field = pushField(key)!;
      const spec = pushColumnSpec(key, field.kind);
      const named = (name: string) => table.fields.find((f) => f.name.trim().toLowerCase() === name.toLowerCase());
      const same = named(field.label);
      if (same && PUSH_ACCEPTS[field.kind].includes(same.type)) {
        created[key] = same.id;
        continue;
      }
      const name = same ? `${field.label} (EstatePulse)` : field.label;
      const existing = named(name);
      if (existing) {
        if (!PUSH_ACCEPTS[field.kind].includes(existing.type)) throw new AppError('VALIDATION_ERROR', `"${table.name}" already has a "${name}" column of another type. Rename it in Airtable, then try again.`);
        created[key] = existing.id;
        continue;
      }
      let column: { id?: string; name?: string; type?: string };
      try {
        column = await ctx.client.post(`/v0/meta/bases/${encodeURIComponent(baseId)}/tables/${encodeURIComponent(tableId)}/fields`, {
          name,
          type: spec.type,
          description: EXPORT_DESCRIPTION,
          ...(spec.options ? { options: spec.options } : {}),
        });
      } catch (error) {
        throw this.columnError(error, name, done);
      }
      if (!column.id) throw new AppError('UPSTREAM_ERROR', `Airtable did not confirm the "${name}" column. Refresh and check the table.`);
      table.fields.push({ id: column.id, name: column.name ?? name, type: column.type ?? spec.type });
      created[key] = column.id;
      done++;
    }
    this.tableCache.delete(`${ctx.connectionId}:${tableId}`);
    const resource = tableResource(table);
    resource.detail = { ...resource.detail, pushColumns: created };
    return { resource, settings: ctx.settings };
  }

  /** A failed column create, as something the owner can act on. */
  private columnError(error: unknown, name: string, done: number): unknown {
    const already = done ? ` The ${done} column${done === 1 ? '' : 's'} before it ${done === 1 ? 'was' : 'were'} added.` : '';
    if (error instanceof NangoError && error.status === 403) {
      return new AppError(
        'FORBIDDEN',
        `Airtable did not let EstatePulse add columns to this base.${already} Ask for creator access to the base, or add the ${COLUMN_SCOPE} scope to the Airtable integration in Nango and reconnect this account.`,
      );
    }
    if (error instanceof NangoError && error.status === 422) {
      return new AppError('VALIDATION_ERROR', `Airtable refused the "${name}" column: ${error.detail ?? `HTTP ${error.status}`}.${already}`);
    }
    return error;
  }

  /** The target table's columns, cached like the import's; a deleted table stops sending with a reason. */
  private async mirrorTable(ctx: AdapterContext, t: MirrorTarget): Promise<AirtableTable> {
    const key = `${ctx.connectionId}:${t.tableId}`;
    const hit = this.tableCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.table;
    const table = (await this.listTables(ctx, t.baseId)).find((x) => x.id === t.tableId);
    if (!table) throw new AppError('CONFLICT', `The Airtable table "${t.tableName}" was deleted or is no longer shared. Pick another table.`);
    this.tableCache.set(key, { at: Date.now(), table });
    return table;
  }

  /** One lead's values as Airtable cells, by column id. A chosen column deleted in Airtable stops sending with the reason. */
  private mirrorFields(table: AirtableTable, t: MirrorTarget, values: Record<string, ExportValue>): Record<string, string | number | boolean | null> {
    const fields: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(values)) {
      const column = table.fields.find((f) => f.id === t.columns[key]);
      if (!column) throw new AppError('CONFLICT', `A column picked in "Send leads" (${pushField(key)?.label ?? key}) was deleted in Airtable. Edit and save again.`);
      fields[column.id] = cellValue(column.type, value);
    }
    return fields;
  }

  /** A column deleted in Airtable since the schema was cached: re-read it and say which; anything else as is. */
  private mirrorError(ctx: AdapterContext, t: MirrorTarget, error: unknown): unknown {
    if (!isUnknownColumn(error)) return error;
    this.tableCache.delete(`${ctx.connectionId}:${t.tableId}`);
    return new AppError('CONFLICT', 'A column picked in "Send leads" was deleted or renamed in Airtable. Edit and save again.');
  }

  /** One schema read per sync run, keyed by connection: pages of the same run reuse it. */
  private readonly tableCache = new Map<string, { at: number; table: AirtableTable }>();

  private async tableFor(ctx: AdapterContext, s: AirtableSettings): Promise<AirtableTable> {
    const key = `${ctx.connectionId}:${s.tableId}`;
    const hit = this.tableCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60_000) return hit.table;
    const table = (await this.listTables(ctx, s.baseId)).find((t) => t.id === s.tableId);
    if (!table) throw new AppError('CONFLICT', `The Airtable table "${s.tableName}" was deleted or is no longer shared. Choose another table.`);
    this.tableCache.set(key, { at: Date.now(), table });
    if (this.tableCache.size > 500) this.tableCache.delete(this.tableCache.keys().next().value!);
    return table;
  }

  private async listBases(ctx: AdapterContext): Promise<SetupResource[]> {
    const bases: SetupResource[] = [];
    let offset: string | undefined;
    // Bounded: 20 pages of 1000 is more bases than any account has.
    for (let i = 0; i < 20; i++) {
      const page = await ctx.client.get<{ bases?: { id: string; name: string; permissionLevel?: string }[]; offset?: string }>(
        '/v0/meta/bases',
        offset ? { offset } : undefined,
      );
      for (const b of page.bases ?? []) bases.push({ id: b.id, name: b.name, detail: { permissionLevel: b.permissionLevel ?? null } });
      offset = page.offset;
      if (!offset) break;
    }
    return bases;
  }

  private async listTables(ctx: AdapterContext, baseId: string): Promise<AirtableTable[]> {
    const res = await ctx.client.get<{ tables?: AirtableTable[] }>(`/v0/meta/bases/${encodeURIComponent(baseId)}/tables`);
    return (res.tables ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      primaryFieldId: t.primaryFieldId,
      fields: (t.fields ?? []).map((f) => ({ id: f.id, name: f.name, type: f.type })),
    }));
  }
}
