import { describe, expect, it } from 'vitest';
import { NangoError } from '../../nango/nango.service';
import { resolveKeys } from '../../primary/primary-fields';
import { fakeContext, type Call } from '../../primary/fake-client.test';
import { HubSpotPrimary, hubspotPropertyName, hubspotValue, hubspotValueOf, readHubSpotPrimaryApp } from './hubspot.primary';

const APP = {
  listId: '611',
  listName: 'RealtyVA Leads',
  properties: { realtyvaId: 'realtyva_lead_id', firstName: 'realtyva_first_name', email: 'realtyva_email', phone: 'realtyva_phone', status: 'realtyva_status', score: 'realtyva_score' },
};

const row = (leadId: string, email: string | null, over: Record<string, unknown> = {}) => ({
  leadId,
  email,
  phone: '+15125550100',
  values: { realtyvaId: leadId, firstName: 'Asha', email, phone: '+15125550100', status: 'New', score: 40, ...over },
});

describe('HubSpotPrimary.prepare', () => {
  it('makes the RealtyVA group, its properties and a static "RealtyVA Leads" list', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.endpoint === '/crm/v3/properties/contacts/groups' && call.method === 'GET') return { results: [{ name: 'contactinformation' }] };
      if (call.endpoint === '/crm/v3/properties/contacts' && call.method === 'GET') return { results: [{ name: 'email' }, { name: 'realtyva_lead_id' }] };
      if (call.endpoint.startsWith('/crm/v3/lists/object-type-id/0-1/name/')) throw new NangoError('REJECTED', 'not found', 404);
      if (call.endpoint === '/crm/v3/lists' && call.method === 'POST') return { list: { listId: '611', processingType: 'MANUAL' } };
      return {};
    });
    const { app, summary } = await new HubSpotPrimary().prepare(ctx, { optionId: null, previous: null }, resolveKeys(['status', 'dnc']));

    const made = calls.filter((c) => c.method === 'POST' && c.endpoint === '/crm/v3/properties/contacts').map((c) => c.body as { name: string; label: string; groupName: string; type: string });
    // realtyva_lead_id existed already; the name column is Airtable's only.
    expect(made.map((p) => p.name).sort()).toEqual(['realtyva_dnc', 'realtyva_email', 'realtyva_first_name', 'realtyva_last_name', 'realtyva_phone', 'realtyva_status'].sort());
    expect(made.every((p) => p.groupName === 'realtyva' && p.label.startsWith('RealtyVA '))).toBe(true);
    expect(made.find((p) => p.name === 'realtyva_dnc')?.type).toBe('bool');
    expect(calls.some((c) => c.method === 'POST' && c.endpoint === '/crm/v3/properties/contacts/groups')).toBe(true);
    const list = calls.find((c) => c.endpoint === '/crm/v3/lists' && c.method === 'POST')!;
    expect(list.body).toEqual({ name: 'RealtyVA Leads', objectTypeId: '0-1', processingType: 'MANUAL' });
    expect(readHubSpotPrimaryApp(app)?.listId).toBe('611');
    expect(summary).toContain('RealtyVA Leads');
    // Never a write to a property HubSpot owns.
    expect(made.some((p) => !p.name.startsWith('realtyva_'))).toBe(false);
  });

  it('a grant without the new permissions gets "reconnect", not a raw error', async () => {
    const { ctx } = fakeContext(() => {
      throw new NangoError('REJECTED', 'forbidden', 403);
    });
    await expect(new HubSpotPrimary().prepare(ctx, { optionId: null, previous: null }, resolveKeys(null))).rejects.toThrow(/Reconnect HubSpot/);
  });
});

describe('HubSpotPrimary.match and create', () => {
  it('finds copies by RealtyVA ID, then people by email; never by phone', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.endpoint.endsWith('/search')) return { results: [{ id: '101', properties: { realtyva_lead_id: 'lead-1' } }] };
      if (call.endpoint.endsWith('/batch/read')) return { results: [{ id: '202', properties: { email: 'ben@x.com' } }] };
      return {};
    });
    const found = await new HubSpotPrimary().match(ctx, APP, [row('lead-1', 'asha@x.com'), row('lead-2', 'ben@x.com'), row('lead-3', null)]);
    expect([...found]).toEqual([
      ['lead-1', '101'],
      ['lead-2', '202'],
    ]);
    const read = calls.find((c) => c.endpoint.endsWith('/batch/read'))!.body as { idProperty: string; inputs: { id: string }[] };
    expect(read.idProperty).toBe('email');
    expect(read.inputs).toEqual([{ id: 'ben@x.com' }]);
  });

  it('a new contact gets its own name, email and phone once, plus our properties, and joins the list', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.endpoint.endsWith('/batch/create')) {
        const inputs = (call.body as { inputs: { properties: Record<string, string> }[] }).inputs;
        return { results: inputs.map((input, i) => ({ id: String(900 + i), properties: input.properties })) };
      }
      return {};
    });
    const made = await new HubSpotPrimary().create(ctx, APP, [row('lead-1', 'asha@x.com')]);
    expect(made).toEqual([{ externalId: '900', existing: false }]);
    const props = (calls[0].body as { inputs: { properties: Record<string, string> }[] }).inputs[0].properties;
    expect(props).toMatchObject({ firstname: 'Asha', email: 'asha@x.com', phone: '+15125550100', realtyva_lead_id: 'lead-1', realtyva_status: 'New', realtyva_score: '40' });
    expect(calls[1]).toMatchObject({ method: 'PUT', endpoint: '/crm/v3/lists/611/memberships/add', body: ['900'] });
  });

  it('an email added in HubSpot meanwhile: the existing contact is returned unwritten for the engine to check', async () => {
    const { ctx, calls } = fakeContext(() => {
      throw new NangoError('REJECTED', 'conflict', 409, null, 'CONFLICT: Contact already exists. Existing ID: 4242');
    });
    const made = await new HubSpotPrimary().create(ctx, APP, [row('lead-1', 'asha@x.com')]);
    expect(made).toEqual([{ externalId: '4242', existing: true }]);
    expect(calls).toHaveLength(1);
  });

  it('a batch refusal goes back to the engine, which retries one by one', async () => {
    const { ctx } = fakeContext(() => {
      throw new NangoError('REJECTED', 'conflict', 409, null, 'Existing ID: 1');
    });
    await expect(new HubSpotPrimary().create(ctx, APP, [row('lead-1', 'a@x.com'), row('lead-2', 'b@x.com')])).rejects.toBeInstanceOf(NangoError);
  });

  it('contacts made but not confirmed: an outage for the queue, found by RealtyVA ID on the retry', async () => {
    const { ctx } = fakeContext(() => ({ results: [] }));
    await expect(new HubSpotPrimary().create(ctx, APP, [row('lead-1', 'a@x.com')])).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
  });
});

describe('HubSpotPrimary.update, read and release', () => {
  it('an existing contact keeps its own fields: only RealtyVA properties are written', async () => {
    const { ctx, calls } = fakeContext(() => ({}));
    await new HubSpotPrimary().update(ctx, APP, [{ externalId: '4242', values: row('lead-1', 'asha@x.com').values }]);
    const props = (calls[0].body as { inputs: { id: string; properties: Record<string, string> }[] }).inputs[0].properties;
    expect(Object.keys(props).every((k) => k.startsWith('realtyva_'))).toBe(true);
    expect(calls[1]).toMatchObject({ endpoint: '/crm/v3/lists/611/memberships/add', body: ['4242'] });
  });

  it('reads back only contacts changed since the last read', async () => {
    const { ctx } = fakeContext(() => ({
      results: [
        { id: '1', updatedAt: '2026-12-08T09:00:00Z', properties: { realtyva_lead_id: 'lead-1', realtyva_phone: '+15125550100' } },
        { id: '2', updatedAt: '2026-12-08T11:00:00Z', properties: { realtyva_lead_id: 'lead-2', realtyva_phone: '+15125550199', realtyva_score: '77' } },
      ],
    }));
    const out = await new HubSpotPrimary().read(ctx, APP, { since: new Date('2026-12-08T10:00:00Z'), externalIds: ['1', '2'] });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ externalId: '2', leadId: 'lead-2', values: { phone: '+15125550199', score: 77 } });
  });

  it('a merged-away lead: out of the list and our properties cleared; the contact stays', async () => {
    const { ctx, calls } = fakeContext(() => ({}));
    await new HubSpotPrimary().release(ctx, APP, '4242');
    expect(calls[0]).toMatchObject({ method: 'PUT', endpoint: '/crm/v3/lists/611/memberships/remove', body: ['4242'] });
    expect(calls[1].method).toBe('PATCH');
    const props = (calls[1].body as { properties: Record<string, string> }).properties;
    expect(Object.values(props).every((v) => v === '')).toBe(true);
    expect(Object.keys(props).every((k) => k.startsWith('realtyva_'))).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('HubSpot values', () => {
  it('names and formats', () => {
    expect(hubspotPropertyName('realtyvaId')).toBe('realtyva_lead_id');
    expect(hubspotPropertyName('minBudget')).toBe('realtyva_min_budget');
    expect(hubspotValue('checkbox', true)).toBe('true');
    expect(hubspotValue('dateTime', '2026-12-07T15:30:00.000Z')).toBe('2026-12-07T15:30:00.000Z');
    expect(hubspotValue('text', null)).toBe('');
    expect(hubspotValueOf('number', '42')).toBe(42);
    expect(hubspotValueOf('dateTime', '1765121400000')).toBe(new Date(1765121400000).toISOString());
    expect(hubspotValueOf('text', '  ')).toBeNull();
  });
});
