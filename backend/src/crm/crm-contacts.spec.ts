import { LeadSourceProvider } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { airtableRowKey } from '@/airtable/airtable-records';
import { AirtableApiError, type AirtableTable } from '@/airtable/types';
import { AppError } from '@/common/errors/app-error';
import { AirtableContacts, searchFormula, toView } from './airtable/airtable-contacts';
import { CrmContactsService, rowKeyOf, toAppError } from './crm-contacts.service';
import { crmRowKey } from './crm-records';
import { CrmApiError, type CrmScope } from './types';

const TABLE: AirtableTable = {
  id: 'tbl1',
  name: 'Buyers',
  primaryFieldId: 'fldName',
  fields: [
    { id: 'fldName', name: 'Name', type: 'singleLineText' },
    { id: 'fldEmail', name: 'Email', type: 'email' },
    { id: 'fldPhone', name: 'Phone', type: 'phoneNumber' },
    { id: 'fldBudget', name: 'Budget', type: 'number' },
    { id: 'fldStatus', name: 'EP Status', type: 'singleSelect' },
    { id: 'fldCalc', name: 'Days open', type: 'formula' },
    { id: 'fldOdd', name: 'Weird {name}', type: 'singleLineText' },
  ],
};

const SCOPE: CrmScope = {
  container: 'app1:tbl1',
  mappings: [
    { fieldKey: 'fldName', target: 'first_name' },
    { fieldKey: 'fldName', target: 'last_name' },
    { fieldKey: 'fldEmail', target: 'email' },
    { fieldKey: 'fldPhone', target: 'phone' },
  ],
  ownedFieldKeys: ['fldStatus'],
};

const RECORD = { id: 'recA', fields: { fldName: 'Maria Lopez', fldEmail: 'maria@example.test', fldPhone: '(512) 555-0101', fldBudget: 450000, fldStatus: 'engaged', fldCalc: 3 } };

describe('Airtable contacts: the view', () => {
  it('reads a split Name column as the whole name, and marks computed and EstatePulse-owned columns read-only', () => {
    const v = toView(RECORD, TABLE, SCOPE);
    expect(v).toMatchObject({ externalId: 'recA', name: 'Maria Lopez', email: 'maria@example.test', phone: '(512) 555-0101' });
    const editable = Object.fromEntries(v.fields.map((f) => [f.label, f.editable]));
    expect(editable).toMatchObject({ Name: true, Email: true, Budget: true, 'EP Status': false, 'Days open': false });
  });
});

describe('Airtable contacts: search formula', () => {
  it('matches a name in the name and email columns, case-insensitively', () => {
    expect(searchFormula(TABLE, SCOPE, { text: 'Maria' })).toBe('OR(FIND("maria", LOWER({Name}&""))>0,FIND("maria", LOWER({Email}&""))>0)');
  });

  it('matches a phone by its last ten digits, whatever the formatting, and ANDs the parts', () => {
    const f = searchFormula(TABLE, SCOPE, { phone: '+1 (512) 555-0101', email: 'Maria@Example.test' });
    expect(f).toBe('AND(OR(LOWER(TRIM({Email}&""))="maria@example.test"),OR(FIND("5125550101", REGEX_REPLACE({Phone}&"", "[^0-9]", ""))>0))');
  });

  it('drops quotes and backslashes so a query cannot break out of the formula string', () => {
    expect(searchFormula(TABLE, SCOPE, { text: 'a") , TRUE(), ("\\' })).not.toMatch(/"a"\)/);
    expect(searchFormula(TABLE, SCOPE, { text: 'x"y' })).toContain('"xy"');
  });

  it('refuses a search the table has no mapped column for', () => {
    const bare = { ...SCOPE, mappings: [] };
    expect(() => searchFormula(TABLE, bare, { phone: '5125550101' })).toThrow(/no phone column/);
    expect(() => searchFormula(TABLE, SCOPE, {})).toThrow(CrmApiError);
  });
});

describe('Airtable contacts: writes', () => {
  const setup = () => {
    const client = {
      baseSchema: vi.fn(async () => [TABLE]),
      updateRecords: vi.fn(async (_t: string, _b: string, _tb: string, recs: { id: string; fields: Record<string, unknown> }[]) => recs.map((r) => ({ id: r.id, fields: { ...RECORD.fields, ...r.fields } }))),
      readRecords: vi.fn(async () => ({ found: [RECORD], missing: [] })),
      listRecords: vi.fn(async () => ({ records: [RECORD], offset: null })),
    };
    return { client, api: new AirtableContacts(client as any) };
  };

  it('patches only the named columns, by field id, in the shape each column takes', async () => {
    const { client, api } = setup();
    await api.setFields('tok', SCOPE, 'recA', { budget: '500,000', Email: null }, { idempotencyKey: 'a1' });
    expect(client.updateRecords).toHaveBeenCalledWith('tok', 'app1', 'tbl1', [{ id: 'recA', fields: { fldBudget: 500000, fldEmail: null } }]);
  });

  it('refuses a column EstatePulse owns, a computed one and an unknown one', async () => {
    const { client, api } = setup();
    for (const label of ['EP Status', 'Days open', 'Nope']) {
      await expect(api.setFields('tok', SCOPE, 'recA', { [label]: 'x' }, { idempotencyKey: 'a1' })).rejects.toMatchObject({ kind: 'BAD_REQUEST' });
    }
    expect(client.updateRecords).not.toHaveBeenCalled();
  });

  it('has no notes', async () => {
    expect(setup().api.capabilities().notes).toBe(false);
    await expect(setup().api.addNote()).rejects.toBeInstanceOf(CrmApiError);
  });
});

describe('CrmContactsService', () => {
  const ORG = 'org-1';
  const sourceRow = (over: Record<string, unknown> = {}) => ({
    id: 'src-1',
    name: 'Buyers',
    provider: LeadSourceProvider.AIRTABLE,
    integrationId: 'int-1',
    externalFormId: 'app1:tbl1',
    syncConfig: { direction: 'two_way', writeBack: [{ key: 'ep_status', fieldId: 'fldStatus' }] },
    mappings: [
      { sourceFieldKey: 'fldName', targetField: 'first_name' },
      { sourceFieldKey: 'fldBudget', targetField: 'max_budget' },
    ],
    ...over,
  });

  const setup = (rows = [sourceRow()], tracked = 1) => {
    const prisma = {
      leadSource: { findMany: vi.fn(async (_a: unknown) => rows), findFirst: vi.fn(async () => null) },
      sheetImportRow: { count: vi.fn(async (_a: unknown) => tracked) },
      crmOutbox: { upsert: vi.fn(async () => ({ id: 'ob-1' })) },
    };
    const registry = { byProvider: () => undefined, enabled: () => false };
    const airtableClient = { isConfigured: () => true };
    const airtableConnections = { permissions: vi.fn(async () => ({ writeRecords: true })), withAccessToken: vi.fn() };
    const svc = new CrmContactsService(prisma as any, registry as any, {} as any, {} as any, new AirtableContacts({} as any), airtableClient as any, airtableConnections as any, {} as any);
    return { svc, prisma, airtableConnections };
  };

  it('looks only at this office: every source and credential query filters by orgId', async () => {
    const { svc, prisma } = setup();
    await svc.connections(ORG);
    const where = (prisma.leadSource.findMany.mock.calls[0][0] as { where: Record<string, any> }).where;
    expect(where.orgId).toBe(ORG);
    expect(where.integration.orgId).toBe(ORG);
  });

  it('protects write-back columns and columns mapped to fields EstatePulse owns', async () => {
    const [s] = await setup().svc.connections(ORG);
    expect(s.scope.ownedFieldKeys.sort()).toEqual(['fldBudget', 'fldStatus']);
    expect(s.name).toBe('Airtable (Buyers)');
    expect(s.writeRefusal).toBeNull();
  });

  it('refuses writes to an import-only Airtable table, as the owner was promised', async () => {
    const { svc } = setup([sourceRow({ syncConfig: { direction: 'import' } })]);
    const [s] = await svc.connections(ORG);
    await expect(svc.assertWritable(ORG, s, 'set_fields')).rejects.toThrow(/import only/);
  });

  it('refuses edits when Airtable was connected without record write permission', async () => {
    const { svc, airtableConnections } = setup();
    airtableConnections.permissions.mockResolvedValueOnce({ writeRecords: false });
    const [s] = await svc.connections(ORG);
    await expect(svc.assertWritable(ORG, s, 'set_fields')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(svc.assertWritable(ORG, s, 'add_note')).rejects.toThrow(/no notes/);
  });

  it('links a lead only through its own source and a tracking row for that very record', async () => {
    const { svc, prisma } = setup();
    const lead = { id: 'lead-1', leadSourceId: 'src-1', externalLeadId: 'recA' };
    await expect(svc.linkOf(ORG, lead, 'Maria')).resolves.toMatchObject({ externalId: 'recA', source: { id: 'src-1' } });
    expect(prisma.sheetImportRow.count.mock.calls[0][0]).toEqual({ where: { orgId: ORG, leadSourceId: 'src-1', leadId: 'lead-1', rowKey: airtableRowKey('recA') } });
  });

  it('gives a lead from another office, another source or with a foreign id no link', async () => {
    await expect(setup().svc.linkOf(ORG, { id: 'lead-1', leadSourceId: 'src-of-other-office', externalLeadId: 'recA' }, 'Maria')).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(setup([sourceRow()], 0).svc.linkOf(ORG, { id: 'lead-1', leadSourceId: 'src-1', externalLeadId: 'recB' }, 'Maria')).rejects.toThrow(/not linked/);
    await expect(setup().svc.linkOf(ORG, { id: 'lead-1', leadSourceId: null, externalLeadId: null }, 'Maria')).rejects.toThrow(/not linked/);
  });

  it('picks the only CRM, or the one named, and refuses a guess', async () => {
    const two = [sourceRow(), sourceRow({ id: 'src-2', name: 'Sellers', externalFormId: 'app1:tbl2' })];
    await expect(setup().svc.pick(ORG, undefined)).resolves.toMatchObject({ id: 'src-1' });
    await expect(setup(two).svc.pick(ORG, undefined)).rejects.toThrow(/several CRMs/);
    await expect(setup(two).svc.pick(ORG, 'sellers')).resolves.toMatchObject({ id: 'src-2' });
    await expect(setup(two).svc.pick(ORG, 'airtable')).rejects.toThrow(/matches several/);
    await expect(setup(two).svc.pick(ORG, 'hubspot')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setup([]).svc.pick(ORG, undefined)).rejects.toThrow(/No CRM is connected/);
  });

  it('queues one row per approved card, keyed by the action id', async () => {
    const { svc, prisma } = setup();
    const [s] = await svc.connections(ORG);
    await svc.enqueue(ORG, { source: s, leadId: 'lead-1', externalId: 'recA', kind: 'set_fields', payload: { fields: { Name: 'M' } }, idempotencyKey: 'act-1', requestedBy: 'u-1' });
    expect(prisma.crmOutbox.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId_idempotencyKey: { orgId: ORG, idempotencyKey: 'act-1' } }, update: {} }));
  });
});

describe('rowKeyOf and toAppError', () => {
  it('keys a record the way its sync keyed it', () => {
    expect(rowKeyOf(LeadSourceProvider.AIRTABLE, 'recA')).toBe(airtableRowKey('recA'));
    expect(rowKeyOf(LeadSourceProvider.HUBSPOT, '901')).toBe(crmRowKey('HUBSPOT', 'contact', '901'));
  });

  it('turns provider failures into one line, never a raw body', () => {
    expect(toAppError(new CrmApiError('NOT_FOUND', 'x', 404), 'HubSpot')).toMatchObject({ code: 'NOT_FOUND' });
    expect(toAppError(new CrmApiError('REAUTH', 'x', 403), 'HubSpot')).toMatchObject({ code: 'FORBIDDEN', message: expect.stringMatching(/reconnected/) });
    expect(toAppError(new AirtableApiError('SCOPE_MISSING', 'x', 403), 'Airtable')).toMatchObject({ code: 'FORBIDDEN' });
    expect(toAppError(new CrmApiError('UNAVAILABLE', 'x', 503), 'HubSpot')).toMatchObject({ code: 'UPSTREAM_ERROR' });
    const other = new Error('boom');
    expect(toAppError(other, 'HubSpot')).toBe(other);
    expect(toAppError(new CrmApiError('BAD_REQUEST', 'x'.repeat(1000), 400), 'HubSpot')).toBeInstanceOf(AppError);
  });
});
