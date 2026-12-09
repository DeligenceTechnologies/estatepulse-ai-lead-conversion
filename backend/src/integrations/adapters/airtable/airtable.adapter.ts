import { Injectable } from '@nestjs/common';
import { LeadSourceProvider } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type { AccountIdentity, AdapterContext, AdapterImport, AdapterSetup, ImportPage, IntegrationAdapter, SetupResource, SetupState } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import { MAPPABLE, compatible, suggestFieldMap, toImportedRecord, type AirtableRecord, type AirtableTable, type FieldMap, type MappableField } from './airtable.mapping';
import { AirtablePrimary } from './airtable.primary';

/**
 * Airtable through Nango. Nango's "airtable" provider proxies to
 * https://api.airtable.com, so endpoints here start at /v0.
 *
 * A connected table is imported only: RealtyVA never writes to it. The one
 * place RealtyVA writes is the primary sync table (airtable.primary.ts),
 * when the owner makes this account the primary app.
 *
 * Endpoints (Airtable Web API):
 *  - GET /v0/meta/whoami                         who the token belongs to (email needs user.email:read)
 *  - GET /v0/meta/bases?offset=                  bases the grant can see (schema.bases:read)
 *  - GET /v0/meta/bases/{baseId}/tables          tables and fields (schema.bases:read)
 *  - GET /v0/{baseId}/{tableId}?pageSize=100&offset=&returnFieldsByFieldId=true  records (data.records:read)
 * Airtable allows 5 requests/second per base; Nango's proxy retries its 429s.
 */

interface AirtableSettings {
  baseId: string;
  baseName: string;
  tableId: string;
  tableName: string;
  fieldMap: FieldMap;
  /**
   * Columns in this table that hold values RealtyVA wrote before primary sync
   * (the old extra lead fields and "Send leads"): never imported back as custom fields.
   */
  ownColumns: string[];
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

const ID = /^[A-Za-z0-9]{3,32}$/;
const RECORD_PAGE_SIZE = 100;

/** Ids of the columns in `tableId` that RealtyVA wrote to before, from the settings of then and of now. */
function ownColumnsOf(settings: Record<string, unknown>, tableId: string): string[] {
  const out = new Set<string>();
  const add = (holder: unknown) => {
    if (!holder || typeof holder !== 'object') return;
    const h = holder as { tableId?: unknown; columns?: unknown };
    if (h.tableId !== tableId || !h.columns || typeof h.columns !== 'object') return;
    const ids = Array.isArray(h.columns) ? h.columns : Object.values(h.columns as Record<string, unknown>);
    for (const id of ids) if (typeof id === 'string' && ID.test(id)) out.add(id);
  };
  add(settings.ownColumns);
  // Before primary sync: the extra lead-field columns, and the "Send leads" table when it was this one.
  add(settings.exportColumns);
  add((settings.leadPush as { target?: unknown } | undefined)?.target);
  return [...out];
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
    ownColumns: ownColumnsOf(settings, tableId),
  };
}

/** The primary sync table (it has the "RealtyVA ID" column): it holds RealtyVA's copy, so it is not a source. */
const isPrimaryTable = (t: AirtableTable) => t.fields.some((f) => f.name.trim().toLowerCase() === 'realtyva id');

/** A table as the setup screen shows it: its columns, a suggested mapping, and the columns each lead field may use. */
function tableResource(t: AirtableTable): SetupResource {
  return {
    id: t.id,
    name: t.name,
    detail: {
      fields: t.fields.map((f) => ({ id: f.id, name: f.name, type: f.type })),
      suggestedFieldMap: suggestFieldMap(t),
      compatibility: Object.fromEntries(MAPPABLE.map((m) => [m, t.fields.filter((f) => compatible(f.type, m)).map((f) => f.id)])),
      primaryTable: isPrimaryTable(t),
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
  readonly description = 'Import leads from your Airtable tables, or use Airtable for primary sync to keep an up-to-date copy of your approved leads in a table.';
  readonly features = [
    'Pick any base and table',
    'Columns matched automatically',
    'No duplicate leads',
    'Primary sync: a "RealtyVA Leads" table kept up to date',
    'Edits come back to RealtyVA',
  ] as const;
  readonly capabilities = ['lead_import', 'tables'] as const;
  readonly fallbackCategories = ['productivity'] as const;
  /** Asked for on every connect: reading, and for primary sync making its table (schema.bases:write) and rows (data.records:write). */
  readonly requiredScopes = ['schema.bases:read', 'schema.bases:write', 'data.records:read', 'data.records:write', 'user.email:read'] as const;
  readonly leadSourceProvider = LeadSourceProvider.AIRTABLE;

  /** Primary sync: a "RealtyVA Leads" table in a base the owner picks (airtable.primary.ts). */
  readonly primary = new AirtablePrimary({
    listBases: (ctx) => this.listBases(ctx),
    listTables: (ctx, baseId) => this.listTables(ctx, baseId),
  });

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

      if (isPrimaryTable(table)) {
        throw new AppError('VALIDATION_ERROR', `"${table.name}" is the table primary sync sends your leads to. Choose the table your leads come from.`);
      }

      const inTable = (id: string) => table.fields.some((f) => f.id === id);
      const mappedIds = new Set(Object.values(fieldMap));
      const ownColumns = ownColumnsOf(ctx.settings, tableId).filter((id) => inTable(id) && !mappedIds.has(id));
      const settings: AirtableSettings = { baseId, baseName: base.name, tableId, tableName: table.name, fieldMap, ownColumns };
      return { ...settings, ownColumns: { tableId, columns: ownColumns } };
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
      // Airtable leaves empty cells out of a record, so a deleted column would read as "emptied" on every row.
      // Stop with the reason instead; nothing is changed.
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
      // Columns RealtyVA filled before (status, score...) are its own values: not imported back as custom fields.
      const mapped = new Set(Object.values(s.fieldMap));
      const skip = new Set(s.ownColumns.filter((id) => !mapped.has(id)));
      return {
        records: (page.records ?? []).map((r: AirtableRecord) => toImportedRecord(r, table, s.fieldMap, skip)),
        next: page.offset ? { offset: page.offset } : null,
      };
    },
  };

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
