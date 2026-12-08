import { describe, expect, it } from 'vitest';
import { NangoError } from '../../nango/nango.service';
import { resolveKeys } from '../../primary/primary-fields';
import { fakeContext, type Call } from '../../primary/fake-client.test';
import { AirtablePrimary, PRIMARY_TABLE_NAME, primaryCell, readPrimaryApp } from './airtable.primary';
import type { AirtableTable } from './airtable.mapping';

const BASE = { id: 'appBASE1', name: 'Acme', detail: { permissionLevel: 'create' } };
const keys = resolveKeys(['status', 'score']);

const schema = (tables: AirtableTable[], bases = [BASE]) => ({
  listBases: async () => bases,
  listTables: async () => tables,
});

describe('AirtablePrimary.prepare', () => {
  it('makes a new "RealtyVA Leads" table with the name column first, and touches nothing else', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.method === 'POST' && call.endpoint === '/v0/meta/bases/appBASE1/tables') {
        const body = call.body as { fields: { name: string }[] };
        return { id: 'tblNEW1', name: PRIMARY_TABLE_NAME, primaryFieldId: 'fld0', fields: body.fields.map((f, i) => ({ id: `fld${i}`, name: f.name, type: 'x' })) };
      }
      throw new Error(`unexpected ${call.method} ${call.endpoint}`);
    });
    const target = new AirtablePrimary(schema([{ id: 'tblOWN', name: 'Buyers', fields: [] }]));
    const { app, summary } = await target.prepare(ctx, { optionId: 'appBASE1', previous: null }, keys);

    expect(calls).toHaveLength(1);
    const body = calls[0].body as { name: string; fields: { name: string; type: string }[] };
    expect(body.name).toBe('RealtyVA Leads');
    expect(body.fields[0]).toMatchObject({ name: 'Name', type: 'singleLineText' });
    expect(body.fields.map((f) => f.name)).toEqual(expect.arrayContaining(['RealtyVA ID', 'Email', 'Phone', 'Lead status', 'Lead score']));
    const stored = readPrimaryApp(app)!;
    expect(stored.tableId).toBe('tblNEW1');
    expect(stored.columns.realtyvaId).toBeDefined();
    expect(summary).toBe('Acme · RealtyVA Leads');
  });

  it('reuses its own table on the same base instead of making a second, adding only missing columns', async () => {
    const own: AirtableTable = {
      id: 'tblRV',
      name: 'RealtyVA Leads',
      primaryFieldId: 'fldN',
      fields: ['Name', 'RealtyVA ID', 'First name', 'Last name', 'Email', 'Phone', 'Lead status'].map((n, i) => ({ id: i === 0 ? 'fldN' : `fld${i}`, name: n, type: 'singleLineText' })),
    };
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.method === 'POST' && call.endpoint === '/v0/meta/bases/appBASE1/tables/tblRV/fields') return { id: 'fldSCORE', name: 'Lead score', type: 'number' };
      throw new Error(`unexpected ${call.method} ${call.endpoint}`);
    });
    const { app } = await new AirtablePrimary(schema([own])).prepare(ctx, { optionId: 'appBASE1', previous: null }, keys);
    expect(calls.map((c) => c.endpoint)).toEqual(['/v0/meta/bases/appBASE1/tables/tblRV/fields']);
    expect(readPrimaryApp(app)!.columns.score).toBe('fldSCORE');
  });

  it('a base the grant cannot see is refused (ids are never trusted from the browser)', async () => {
    const { ctx } = fakeContext(() => ({}));
    await expect(new AirtablePrimary(schema([])).prepare(ctx, { optionId: 'appOTHER', previous: null }, keys)).rejects.toThrow(/not shared/);
  });

  it('without Creator access it says so before trying', async () => {
    const { ctx, calls } = fakeContext(() => ({}));
    const target = new AirtablePrimary(schema([], [{ ...BASE, detail: { permissionLevel: 'edit' } }]));
    await expect(target.prepare(ctx, { optionId: 'appBASE1', previous: null }, keys)).rejects.toThrow(/Creator access/);
    expect(calls).toHaveLength(0);
  });
});

const APP = { baseId: 'appBASE1', baseName: 'Acme', tableId: 'tblRV', tableName: 'RealtyVA Leads', columns: { realtyvaId: 'fldID', fullName: 'fldN', email: 'fldE', status: 'fldS' } };

describe('AirtablePrimary rows', () => {
  it('creates by upsert on the RealtyVA ID, so a retry after a lost answer never doubles a row', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      const records = (call.body as { records: { fields: Record<string, unknown> }[] }).records;
      return { records: records.map((r, i) => ({ id: `rec${i}AAA`, fields: r.fields })) };
    });
    const made = await new AirtablePrimary(schema([])).create(ctx, APP, [
      { leadId: 'lead-1', values: { realtyvaId: 'lead-1', fullName: 'Asha Rao', email: 'a@x.com', status: 'New' }, email: 'a@x.com', phone: null },
      { leadId: 'lead-2', values: { realtyvaId: 'lead-2', fullName: 'Ben', email: null, status: 'Contacted' }, email: null, phone: '+15125550100' },
    ]);
    expect(made).toEqual([
      { externalId: 'rec0AAA', existing: false },
      { externalId: 'rec1AAA', existing: false },
    ]);
    const body = calls[0].body as { performUpsert: { fieldsToMergeOn: string[] }; typecast: boolean };
    expect(calls[0].method).toBe('PATCH');
    expect(body.performUpsert.fieldsToMergeOn).toEqual(['fldID']);
    expect(body.typecast).toBe(true);
  });

  it('reads back rows changed since the last read, in lead form', async () => {
    const { ctx, calls } = fakeContext(() => ({ records: [{ id: 'recAAA1', fields: { fldID: 'lead-1', fldE: 'new@x.com', fldS: 'Contacted' } }] }));
    const since = new Date('2026-12-08T10:00:00Z');
    const [row] = await new AirtablePrimary(schema([])).read(ctx, APP, { since });
    expect((calls[0].params as Record<string, string>).filterByFormula).toBe("IS_AFTER(LAST_MODIFIED_TIME(), '2026-12-08T10:00:00.000Z')");
    expect(row).toMatchObject({ externalId: 'recAAA1', leadId: 'lead-1', values: { email: 'new@x.com', status: 'Contacted', fullName: null } });
  });

  it('a merged-away lead\'s row is deleted: the table is RealtyVA\'s own', async () => {
    const { ctx, calls } = fakeContext(() => ({}));
    await new AirtablePrimary(schema([])).release(ctx, APP, 'recAAA1');
    expect(calls[0]).toMatchObject({ method: 'DELETE', endpoint: '/v0/appBASE1/tblRV/recAAA1' });
  });

  it('a 403 while making the table names the fix', async () => {
    const { ctx } = fakeContext(() => {
      throw new NangoError('REJECTED', 'nope', 403);
    });
    await expect(new AirtablePrimary(schema([])).prepare(ctx, { optionId: 'appBASE1', previous: null }, keys)).rejects.toThrow(/Creator access/);
  });
});

describe('primaryCell', () => {
  it('writes each kind as its column takes it', () => {
    expect(primaryCell('currency', '$450,000')).toBe(450000);
    expect(primaryCell('checkbox', null)).toBe(false);
    expect(primaryCell('checkbox', true)).toBe(true);
    expect(primaryCell('text', 'two\nlines')).toBe('two lines');
    expect(primaryCell('longText', 'two\nlines')).toBe('two\nlines');
    expect(primaryCell('email', '')).toBeNull();
  });
});
