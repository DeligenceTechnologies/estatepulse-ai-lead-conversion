import { Injectable } from '@nestjs/common';
import { AirtableClient } from '@/airtable/airtable.client';
import { sameFieldName } from '@/airtable/airtable-fields';
import { cellToText, coerce, isWritable } from '@/airtable/airtable-records';
import type { AirtableField, AirtableRecord, AirtableTable } from '@/airtable/types';
import { CrmApiError, type CrmCapabilities, type CrmContactView, type CrmContactsApi, type CrmFieldView, type CrmScope, type CrmSearchQuery } from '../types';

export const AIRTABLE_PROVIDER = 'AIRTABLE';

/** A cell shown to the assistant is cut here: a long-text column can hold pages. */
const MAX_VALUE = 500;
/** Columns shown for one record. A wide table is cut, primary and mapped columns first. */
const MAX_FIELDS = 40;

/**
 * Airtable records as Ask EstatePulse reads and edits them: one record of the
 * table a lead source syncs is one "contact".
 *
 * Every lookup is by field id, as the sync does; labels (the column names a
 * person sees) are only how the assistant names a column, and are matched back
 * to an id on each write, so a renamed column is refused rather than guessed.
 *
 * Writes are PATCH (updateRecords): only the columns named change. Our write
 * comes back through the table's webhook like any edit, and the sync applies it
 * to the lead (or drops it as unchanged), so no loop forms: the sync never
 * pushes a value it just read.
 */
@Injectable()
export class AirtableContacts implements CrmContactsApi {
  readonly provider = AIRTABLE_PROVIDER;
  readonly label = { displayName: 'Airtable', customPrefix: 'Airtable ' };

  constructor(private readonly client: AirtableClient) {}

  capabilities(): CrmCapabilities {
    // Airtable has no notes on a record; a comment API exists but is per user and not part of this grant.
    return { search: true, searchByPhone: true, write: true, notes: false };
  }

  async searchContacts(token: string, scope: CrmScope, query: CrmSearchQuery, limit: number): Promise<CrmContactView[]> {
    const { baseId, tableId } = container(scope);
    const table = await this.table(token, baseId, tableId);
    const formula = searchFormula(table, scope, query);
    const page = await this.client.listRecords(token, baseId, tableId, { filterByFormula: formula, pageSize: Math.min(Math.max(limit, 1), 100) });
    return page.records.slice(0, limit).map((r) => toView(r, table, scope));
  }

  async getContact(token: string, scope: CrmScope, externalId: string): Promise<CrmContactView | null> {
    const { baseId, tableId } = container(scope);
    const [table, { found }] = await Promise.all([this.table(token, baseId, tableId), this.client.readRecords(token, baseId, tableId, [externalId])]);
    return found[0] ? toView(found[0], table, scope) : null;
  }

  // A PATCH of the same values is harmless to repeat, so the idempotency key needs no use here.
  async setFields(token: string, scope: CrmScope, externalId: string, fields: Record<string, string | null>, _opts?: { idempotencyKey: string }): Promise<CrmContactView> {
    const { baseId, tableId } = container(scope);
    const table = await this.table(token, baseId, tableId);
    const cells: Record<string, unknown> = {};
    for (const [label, value] of Object.entries(fields)) {
      const field = (table.fields ?? []).find((f) => sameFieldName(f.name, label));
      if (!field || !editable(field, scope)) throw new CrmApiError('BAD_REQUEST', `Airtable column "${label}" cannot be edited from EstatePulse`, 400);
      cells[field.id] = coerce(value, field.type);
    }
    const [written] = await this.client.updateRecords(token, baseId, tableId, [{ id: externalId, fields: cells }]);
    if (!written) throw new CrmApiError('NOT_FOUND', 'Airtable did not return the record', 404);
    return toView(written, table, scope);
  }

  async addNote(): Promise<{ id: string }> {
    throw new CrmApiError('BAD_REQUEST', 'Airtable records have no notes', 400);
  }

  private async table(token: string, baseId: string, tableId: string): Promise<AirtableTable> {
    const table = (await this.client.baseSchema(token, baseId)).find((t) => t.id === tableId);
    if (!table) throw new CrmApiError('NOT_FOUND', 'The Airtable table this source syncs is gone or no longer shared', 404);
    return table;
  }
}

function container(scope: CrmScope): { baseId: string; tableId: string } {
  const [baseId = '', tableId = ''] = (scope.container ?? '').split(':');
  if (!baseId || !tableId) throw new CrmApiError('BAD_REQUEST', 'This Airtable source has no table set', 400);
  return { baseId, tableId };
}

/** A column EstatePulse may change for a person: Airtable lets it be written, and EstatePulse does not own it. */
function editable(field: AirtableField, scope: CrmScope): boolean {
  return isWritable(field.type) && !scope.ownedFieldKeys.includes(field.id);
}

/** The field id each core lead field is read from, by the source's mapping. */
function mapped(scope: CrmScope, target: string): string | undefined {
  return scope.mappings.find((m) => m.target === target)?.fieldKey;
}

const clip = (s: string): string | null => {
  const t = s.trim();
  return t ? t.slice(0, MAX_VALUE) : null;
};

export function toView(record: AirtableRecord, table: AirtableTable, scope: CrmScope): CrmContactView {
  const cell = (id: string | undefined): string | null => (id ? clip(cellToText(record.fields?.[id])) : null);
  const first = mapped(scope, 'first_name');
  const last = mapped(scope, 'last_name');
  // A split "Name" column maps both halves to one field id: it is the whole name already.
  const name = first && first === last ? cell(first) : [cell(first), cell(last)].filter(Boolean).join(' ') || cell(table.primaryFieldId);

  const priority = new Set([table.primaryFieldId, ...scope.mappings.map((m) => m.fieldKey)].filter(Boolean) as string[]);
  const ordered = [...(table.fields ?? [])].sort((a, b) => Number(priority.has(b.id)) - Number(priority.has(a.id)));
  const fields: CrmFieldView[] = ordered.slice(0, MAX_FIELDS).map((f) => ({ label: f.name, value: cell(f.id), editable: editable(f, scope) }));

  return { externalId: record.id, name: name || null, email: cell(mapped(scope, 'email')), phone: cell(mapped(scope, 'phone')), fields };
}

/** Text for an Airtable formula string: quotes and backslashes dropped, which no name, email or phone needs. */
const literal = (s: string): string => `"${s.replace(/["\\]/g, '').trim().toLowerCase()}"`;

/**
 * Which records match, as an Airtable formula. Columns are referenced by name
 * (formulas do not take field ids); a name Airtable could not parse in braces
 * is left out. Each part of the query must match (AND); within a part, any of
 * its columns may (OR).
 */
export function searchFormula(table: AirtableTable, scope: CrmScope, query: CrmSearchQuery): string {
  const byId = new Map((table.fields ?? []).map((f) => [f.id, f]));
  const ref = (id: string | undefined): string | null => {
    const f = id ? byId.get(id) : undefined;
    return f && !/[{}]/.test(f.name) ? `{${f.name}}` : null;
  };
  const cols = (ids: (string | undefined)[]) => [...new Set(ids.map(ref).filter((r): r is string => r !== null))];

  const nameCols = cols([mapped(scope, 'first_name'), mapped(scope, 'last_name'), table.primaryFieldId]);
  const emailCols = cols([mapped(scope, 'email')]);
  const phoneCols = cols([mapped(scope, 'phone')]);
  const parts: string[] = [];

  const text = query.text?.trim();
  if (text) {
    const any = [...nameCols, ...emailCols];
    if (!any.length) throw new CrmApiError('BAD_REQUEST', 'This Airtable table has no name or email column mapped, so it cannot be searched by name', 400);
    parts.push(`OR(${any.map((c) => `FIND(${literal(text)}, LOWER(${c}&""))>0`).join(',')})`);
  }
  const email = query.email?.trim();
  if (email) {
    if (!emailCols.length) throw new CrmApiError('BAD_REQUEST', 'This Airtable table has no email column mapped', 400);
    parts.push(`OR(${emailCols.map((c) => `LOWER(TRIM(${c}&""))=${literal(email)}`).join(',')})`);
  }
  const digits = query.phone?.replace(/\D/g, '').slice(-10) ?? '';
  if (digits) {
    if (!phoneCols.length) throw new CrmApiError('BAD_REQUEST', 'This Airtable table has no phone column mapped', 400);
    parts.push(`OR(${phoneCols.map((c) => `FIND("${digits}", REGEX_REPLACE(${c}&"", "[^0-9]", ""))>0`).join(',')})`);
  }
  if (!parts.length) throw new CrmApiError('BAD_REQUEST', 'Give a name, email or phone to search for', 400);
  return parts.length === 1 ? parts[0] : `AND(${parts.join(',')})`;
}
