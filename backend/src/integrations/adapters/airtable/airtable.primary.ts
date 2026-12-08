import { LeadStatus, LeadTemperature } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AdapterContext, SetupResource } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import type { ExportValue } from '../../sync/lead-export';
import { PRIMARY_FIELDS, isPrimaryFieldKey, isTwoWayKey, primaryField, type PrimaryFieldKey, type PrimaryKind, type PrimaryValues } from '../../primary/primary-fields';
import type { AdapterPrimary, PrimaryCreated, PrimaryOption, PrimaryRecord, PrimaryRow } from '../../primary/primary.types';
import { cellNumber, cellText, type AirtableRecord, type AirtableTable } from './airtable.mapping';

/**
 * Airtable as the primary app: a table RealtyVA makes in a base the owner
 * picks, one row per approved lead, one column per lead field. Nothing else
 * in the base is touched.
 *
 * Endpoints (Airtable Web API):
 *  - POST  /v0/meta/bases/{baseId}/tables               make the table (schema.bases:write, base creator)
 *  - POST  /v0/meta/bases/{baseId}/tables/{id}/fields   add a column chosen later (schema.bases:write)
 *  - PATCH /v0/{baseId}/{tableId} performUpsert         make rows, keyed on "RealtyVA ID" so a retry never doubles one
 *  - PATCH /v0/{baseId}/{tableId}                       update rows, 10 per request (data.records:write)
 *  - GET   /v0/{baseId}/{tableId}?filterByFormula=      rows changed since the last read (data.records:read)
 *  - DELETE /v0/{baseId}/{tableId}/{recordId}           a row whose lead was merged away
 * Airtable allows 5 requests a second per base; Nango's proxy retries its 429s.
 */

export const PRIMARY_TABLE_NAME = 'RealtyVA Leads';
const TABLE_DESCRIPTION =
  'Your approved RealtyVA leads, kept up to date by RealtyVA (primary sync). Edits to name, email, phone, location, timeline, budget, bedrooms and notes come back to RealtyVA; changes to the other columns are overwritten by RealtyVA.';
const TWO_WAY_DESCRIPTION = 'Kept in sync both ways with RealtyVA.';
const OUT_DESCRIPTION = 'Sent by RealtyVA. Change it in RealtyVA: edits made here are overwritten.';
const ID = /^[A-Za-z0-9]{3,32}$/;
const RECORD_ID = /^rec[A-Za-z0-9]{3,32}$/;
/** Rows read back per call at most (50 pages of 100); the next read takes the rest. */
const READ_PAGES = 50;

/** What primary sync stores for Airtable (`primary_target.app`). */
export interface AirtablePrimaryApp {
  baseId: string;
  baseName: string;
  tableId: string;
  tableName: string;
  /** Lead field -> column id in the table. */
  columns: Partial<Record<PrimaryFieldKey, string>>;
}

/** "appointment_booked" -> "Appointment booked", as lead-export writes a status. */
const words = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replace(/_/g, ' ');

/** The Airtable column made for each lead field. */
export function primaryColumnSpec(key: PrimaryFieldKey, kind: PrimaryKind): { type: string; options?: Record<string, unknown> } {
  switch (kind) {
    case 'email':
      return { type: 'email' };
    case 'phone':
      return { type: 'phoneNumber' };
    case 'currency':
      return { type: 'currency', options: { precision: 0, symbol: '$' } };
    case 'number':
      return { type: 'number', options: { precision: 0 } };
    case 'longText':
      return { type: 'multilineText' };
    case 'dateTime':
      return { type: 'dateTime', options: { dateFormat: { name: 'iso' }, timeFormat: { name: '24hour' }, timeZone: 'client' } };
    case 'checkbox':
      return { type: 'checkbox', options: { icon: 'check', color: 'greenBright' } };
    case 'url':
      return { type: 'url' };
    case 'select': {
      const values = key === 'status' ? Object.values(LeadStatus) : key === 'temperature' ? Object.values(LeadTemperature) : [];
      return { type: 'singleSelect', options: { choices: values.map((v) => ({ name: words(v) })) } };
    }
    default:
      return { type: 'singleLineText' };
  }
}

/** A lead value as the cell of its field's column takes it. */
export function primaryCell(kind: PrimaryKind, value: ExportValue | undefined): string | number | boolean | null {
  if (value === null || value === undefined || value === '') return kind === 'checkbox' ? false : null;
  if (kind === 'number' || kind === 'currency') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (kind === 'checkbox') return value === true || value === 'Yes';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (kind === 'text' || kind === 'select' || kind === 'email' || kind === 'phone') return String(value).replace(/\s*\n\s*/g, ' ').slice(0, 1000);
  return String(value);
}

/** A cell read back, in lead form. */
export function primaryValueOf(kind: PrimaryKind, cell: unknown): ExportValue {
  if (kind === 'number' || kind === 'currency') return cellNumber(cell);
  if (kind === 'checkbox') return cell === true;
  return cellText(cell);
}

export function readPrimaryApp(app: Record<string, unknown> | null | undefined): AirtablePrimaryApp | null {
  if (!app) return null;
  const a = app as Partial<AirtablePrimaryApp>;
  if (typeof a.baseId !== 'string' || typeof a.tableId !== 'string' || !ID.test(a.baseId) || !ID.test(a.tableId)) return null;
  const columns: AirtablePrimaryApp['columns'] = {};
  for (const [k, v] of Object.entries(a.columns ?? {})) if (isPrimaryFieldKey(k) && typeof v === 'string') columns[k] = v;
  return { baseId: a.baseId, tableId: a.tableId, baseName: String(a.baseName ?? a.baseId), tableName: String(a.tableName ?? a.tableId), columns };
}

const appOf = (app: Record<string, unknown>): AirtablePrimaryApp => {
  const a = readPrimaryApp(app);
  if (!a) throw new AppError('CONFLICT', 'Set up Airtable for primary sync again: RealtyVA cannot find its table.');
  return a;
};

export interface AirtableSchemaReader {
  listBases(ctx: AdapterContext): Promise<SetupResource[]>;
  listTables(ctx: AdapterContext, baseId: string): Promise<AirtableTable[]>;
}

export class AirtablePrimary implements AdapterPrimary {
  readonly scopes = ['schema.bases:write', 'data.records:write'];
  readonly needs = 'base' as const;
  readonly sameRecordBy = 'RealtyVA ID';
  readonly requirement = 'The person who connected Airtable needs Creator access to the base you choose, because only creators can add tables.';
  readonly batchSize = 10;
  readonly readsByTime = true;

  constructor(private readonly schema: AirtableSchemaReader) {}

  async options(ctx: AdapterContext): Promise<PrimaryOption[]> {
    const bases = await this.schema.listBases(ctx);
    return bases.map((b) => ({
      id: b.id,
      name: b.name,
      disabledReason: (b.detail?.permissionLevel ?? 'create') === 'create' ? null : 'You need Creator access to this base to add a table.',
    }));
  }

  async prepare(ctx: AdapterContext, input: { optionId: string | null; previous: Record<string, unknown> | null }, keys: readonly PrimaryFieldKey[]) {
    const previous = readPrimaryApp(input.previous);
    const baseId = input.optionId ?? previous?.baseId ?? '';
    if (!ID.test(baseId)) throw new AppError('VALIDATION_ERROR', 'Choose the Airtable base to keep your leads in.');
    // Read live, never trusted from the browser: the base must be one this grant can see.
    const base = (await this.schema.listBases(ctx)).find((b) => b.id === baseId);
    if (!base) throw new AppError('VALIDATION_ERROR', 'That base is not shared with this Airtable connection. Pick another, or share it with RealtyVA in Airtable.');
    const canCreate = (base.detail?.permissionLevel ?? 'create') === 'create';
    const tables = await this.schema.listTables(ctx, baseId);
    // Primary again on the same base: the same table, so links and history carry on. Failing that, a
    // "RealtyVA Leads" table RealtyVA made there before (it has the RealtyVA ID column) is reused, never doubled.
    let table =
      (previous && previous.baseId === baseId ? tables.find((t) => t.id === previous.tableId) : undefined) ??
      tables.find((t) => t.name.trim().toLowerCase() === PRIMARY_TABLE_NAME.toLowerCase() && t.fields.some((f) => f.name.trim().toLowerCase() === 'realtyva id'));

    const wanted = PRIMARY_FIELDS.filter((f) => keys.includes(f.key));
    if (!table) {
      if (!canCreate) throw new AppError('FORBIDDEN', `You need Creator access to "${base.name}" so RealtyVA can add its table. Ask the base owner, or pick another base.`);
      const taken = new Set(tables.map((t) => t.name.trim().toLowerCase()));
      let name = PRIMARY_TABLE_NAME;
      for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${PRIMARY_TABLE_NAME} ${n}`;
      // The name column first: Airtable makes the first field the table's primary field.
      const ordered = [...wanted.filter((f) => f.key === 'fullName'), ...wanted.filter((f) => f.key !== 'fullName')];
      try {
        const made = await ctx.client.post<{ id?: string; name?: string; primaryFieldId?: string; fields?: { id: string; name: string; type: string }[] }>(
          `/v0/meta/bases/${encodeURIComponent(baseId)}/tables`,
          {
            name,
            description: TABLE_DESCRIPTION,
            fields: ordered.map((f) => {
              const spec = primaryColumnSpec(f.key, f.kind);
              // A primary field must be a plain type: the name column is single line text.
              return { name: f.label, type: spec.type, description: f.direction === 'both' ? TWO_WAY_DESCRIPTION : OUT_DESCRIPTION, ...(spec.options ? { options: spec.options } : {}) };
            }),
          },
          // One table per call: a lost answer is found by name on the next try rather than made twice.
          { retries: 0 },
        );
        if (!made.id) throw new AppError('UPSTREAM_ERROR', 'Airtable did not confirm the new table. Refresh and check the base.');
        table = { id: made.id, name: made.name ?? name, primaryFieldId: made.primaryFieldId, fields: (made.fields ?? []).map((f) => ({ id: f.id, name: f.name, type: f.type })) } as AirtableTable;
      } catch (error) {
        throw this.schemaError(error, base.name);
      }
    }

    // Columns for fields chosen since the table was made (or deleted in Airtable): added now.
    const columns: AirtablePrimaryApp['columns'] = {};
    const byName = (label: string) => table!.fields.find((f) => f.name.trim().toLowerCase() === label.toLowerCase());
    for (const f of wanted) {
      const existing = f.key === 'fullName' && table.primaryFieldId ? table.fields.find((x) => x.id === table!.primaryFieldId) : byName(f.label);
      if (existing) {
        columns[f.key] = existing.id;
        continue;
      }
      if (!canCreate) throw new AppError('FORBIDDEN', `You need Creator access to "${base.name}" so RealtyVA can add the "${f.label}" column.`);
      const spec = primaryColumnSpec(f.key, f.kind);
      try {
        const made = await ctx.client.post<{ id?: string; name?: string; type?: string }>(
          `/v0/meta/bases/${encodeURIComponent(baseId)}/tables/${encodeURIComponent(table.id)}/fields`,
          { name: f.label, type: spec.type, description: f.direction === 'both' ? TWO_WAY_DESCRIPTION : OUT_DESCRIPTION, ...(spec.options ? { options: spec.options } : {}) },
        );
        if (!made.id) throw new AppError('UPSTREAM_ERROR', `Airtable did not confirm the "${f.label}" column. Refresh and check the table.`);
        table.fields.push({ id: made.id, name: made.name ?? f.label, type: made.type ?? spec.type });
        columns[f.key] = made.id;
      } catch (error) {
        throw this.schemaError(error, base.name);
      }
    }
    if (!columns.realtyvaId) throw new AppError('CONFLICT', `The "RealtyVA ID" column is missing from "${table.name}".`);
    const app: AirtablePrimaryApp = { baseId, baseName: base.name, tableId: table.id, tableName: table.name, columns };
    return { app: { ...app }, summary: `${base.name} · ${table.name}` };
  }

  objectType(app: Record<string, unknown>): string {
    return `airtable-primary:${appOf(app).tableId}`;
  }

  /** Nothing to look for: the table is RealtyVA's own, and `create` upserts on the RealtyVA ID. */
  async match(): Promise<Map<string, string>> {
    return new Map();
  }

  async create(ctx: AdapterContext, raw: Record<string, unknown>, rows: PrimaryRow[]): Promise<PrimaryCreated[]> {
    const app = appOf(raw);
    const idColumn = app.columns.realtyvaId!;
    // An upsert on the RealtyVA ID: a retry after a lost answer updates the row it made instead of adding one.
    const res = await ctx.client.patch<{ records?: AirtableRecord[] }>(`/v0/${encodeURIComponent(app.baseId)}/${encodeURIComponent(app.tableId)}`, {
      performUpsert: { fieldsToMergeOn: [idColumn] },
      records: rows.map((r) => ({ fields: this.cells(app, r.values) })),
      typecast: true,
      returnFieldsByFieldId: true,
    });
    const byLead = new Map((res.records ?? []).map((r) => [String(r.fields?.[idColumn] ?? ''), r.id]));
    return rows.map((r) => {
      const id = byLead.get(r.leadId);
      if (!id) throw new AppError('UPSTREAM_ERROR', 'Airtable did not confirm every new row.');
      // An upsert that hit a row of this lead updated it with these values: written either way.
      return { externalId: id, existing: false };
    });
  }

  async update(ctx: AdapterContext, raw: Record<string, unknown>, rows: { externalId: string; values: PrimaryValues }[]): Promise<void> {
    const app = appOf(raw);
    const records = rows.filter((r) => RECORD_ID.test(r.externalId)).map((r) => ({ id: r.externalId, fields: this.cells(app, r.values) }));
    if (!records.length) return;
    await ctx.client.patch(`/v0/${encodeURIComponent(app.baseId)}/${encodeURIComponent(app.tableId)}`, { records, typecast: true });
  }

  async read(ctx: AdapterContext, raw: Record<string, unknown>, req: { since: Date | null }): Promise<PrimaryRecord[]> {
    const app = appOf(raw);
    const out: PrimaryRecord[] = [];
    let offset: string | undefined;
    for (let page = 0; page < READ_PAGES; page++) {
      const params: Record<string, string> = { pageSize: '100', returnFieldsByFieldId: 'true' };
      if (req.since) params.filterByFormula = `IS_AFTER(LAST_MODIFIED_TIME(), '${req.since.toISOString()}')`;
      if (offset) params.offset = offset;
      const res = await ctx.client.get<{ records?: AirtableRecord[]; offset?: string }>(`/v0/${encodeURIComponent(app.baseId)}/${encodeURIComponent(app.tableId)}`, params);
      for (const r of res.records ?? []) {
        const values: PrimaryValues = {};
        for (const [key, columnId] of Object.entries(app.columns) as [PrimaryFieldKey, string][]) {
          const field = primaryField(key);
          if (!field) continue;
          const cell = r.fields?.[columnId];
          // Airtable leaves an empty cell out of a record. For a two-way field that reads as "emptied",
          // which never erases a lead's value; a RealtyVA-only field is compared as empty.
          values[key] = primaryValueOf(field.kind, cell);
        }
        out.push({ externalId: r.id, leadId: typeof values.realtyvaId === 'string' ? values.realtyvaId : null, values, updatedAt: null });
      }
      offset = res.offset;
      if (!offset) break;
    }
    return out;
  }

  async release(ctx: AdapterContext, raw: Record<string, unknown>, externalId: string): Promise<void> {
    const app = appOf(raw);
    if (!RECORD_ID.test(externalId)) return;
    // The row is RealtyVA's own, in RealtyVA's table: removing it is safe.
    await ctx.client.delete(`/v0/${encodeURIComponent(app.baseId)}/${encodeURIComponent(app.tableId)}/${encodeURIComponent(externalId)}`);
  }

  /** One lead's values as cells, by column id. A field with no column (deleted in Airtable) is skipped. */
  private cells(app: AirtablePrimaryApp, values: PrimaryValues): Record<string, string | number | boolean | null> {
    const fields: Record<string, string | number | boolean | null> = {};
    for (const [key, value] of Object.entries(values) as [PrimaryFieldKey, ExportValue][]) {
      const columnId = app.columns[key];
      const field = primaryField(key);
      if (!columnId || !field) continue;
      fields[columnId] = primaryCell(field.kind, value);
    }
    return fields;
  }

  private schemaError(error: unknown, baseName: string): unknown {
    if (error instanceof NangoError && error.status === 403) {
      return new AppError('FORBIDDEN', `Airtable did not let RealtyVA change "${baseName}". Ask for Creator access to the base, then try again.`);
    }
    if (error instanceof NangoError && error.status === 422) {
      return new AppError('VALIDATION_ERROR', `Airtable refused the table: ${error.detail ?? `HTTP ${error.status}`}.`);
    }
    return error;
  }
}

/** Kept for tests: whether a field is one the table sends both ways. */
export const isTwoWayColumn = (key: PrimaryFieldKey) => isTwoWayKey(key);
