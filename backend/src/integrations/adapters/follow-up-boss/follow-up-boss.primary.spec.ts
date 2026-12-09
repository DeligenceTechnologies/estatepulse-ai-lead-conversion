import { describe, expect, it } from 'vitest';
import { NangoError } from '../../nango/nango.service';
import { resolveKeys } from '../../primary/primary-fields';
import { fakeContext, type Call } from '../../primary/fake-client.test';
import { personToRecord } from './follow-up-boss.mapping';
import { FollowUpBossPrimary, fubValue, readFubPrimaryApp } from './follow-up-boss.primary';

const APP = {
  fields: {
    realtyvaId: 'customRealtyVAID',
    firstName: 'customRealtyVAFirstName',
    email: 'customRealtyVAEmail',
    phone: 'customRealtyVAPhone',
    status: 'customRealtyVALeadStatus',
    score: 'customRealtyVALeadScore',
  },
};

const row = (leadId: string) => ({
  leadId,
  email: 'asha@x.com',
  phone: '+15125550100',
  values: { realtyvaId: leadId, firstName: 'Asha', email: 'asha@x.com', phone: '+15125550100', status: 'New', score: 40 },
});

describe('FollowUpBossPrimary.prepare', () => {
  it('makes "RealtyVA ..." custom fields, reusing ones made before', async () => {
    const { ctx, calls } = fakeContext((call: Call) => {
      if (call.method === 'GET') return { customfields: [{ label: 'RealtyVA ID', name: 'customRealtyVAID', type: 'text' }, { label: 'Budget', name: 'customBudget' }] };
      const label = (call.body as { label: string }).label;
      return { name: `custom${label.replace(/[^A-Za-z0-9]/g, '')}` };
    });
    const { app, summary } = await new FollowUpBossPrimary().prepare(ctx, { optionId: null, previous: null }, resolveKeys(['score']));
    const made = calls.filter((c) => c.method === 'POST').map((c) => c.body as { label: string; type: string });
    expect(made.map((m) => m.label)).toEqual(['RealtyVA First name', 'RealtyVA Last name', 'RealtyVA Email', 'RealtyVA Phone', 'RealtyVA Lead score']);
    expect(made.find((m) => m.label === 'RealtyVA Lead score')?.type).toBe('number');
    expect(readFubPrimaryApp(app)?.fields.realtyvaId).toBe('customRealtyVAID');
    expect(summary).toContain('"RealtyVA" tag');
  });

  it('a non-owner is told to connect as the owner', async () => {
    const { ctx } = fakeContext((call: Call) => {
      if (call.method === 'GET') return { customfields: [] };
      throw new NangoError('REJECTED', 'forbidden', 403);
    });
    await expect(new FollowUpBossPrimary().prepare(ctx, { optionId: null, previous: null }, resolveKeys(null))).rejects.toThrow(/account owner/);
  });
});

describe('FollowUpBossPrimary.create', () => {
  it('a new person: quiet people API with deduplicate, source and tag RealtyVA, own fields set once', async () => {
    const { ctx, calls } = fakeContext((call: Call) => ({ id: 77, ...(call.body as object) }));
    const made = await new FollowUpBossPrimary().create(ctx, APP, [row('lead-1')]);
    expect(made).toEqual([{ externalId: '77', existing: false }]);
    expect(calls[0]).toMatchObject({ method: 'POST', endpoint: '/v1/people', params: { deduplicate: 'true' } });
    const body = calls[0].body as Record<string, unknown>;
    expect(body).toMatchObject({ firstName: 'Asha', source: 'RealtyVA', tags: ['RealtyVA'], customRealtyVAID: 'lead-1', customRealtyVALeadScore: 40 });
    expect(body.emails).toEqual([{ value: 'asha@x.com', type: 'home', isPrimary: true }]);
    expect(calls.some((c) => c.endpoint.startsWith('/v1/events'))).toBe(false);
  });

  it('an existing person (same email or phone) comes back unchanged and is marked existing for the engine', async () => {
    const { ctx } = fakeContext(() => ({ id: 55, firstName: 'Asha K', customRealtyVAID: null }));
    expect(await new FollowUpBossPrimary().create(ctx, APP, [row('lead-1')])).toEqual([{ externalId: '55', existing: true }]);
  });
});

describe('FollowUpBossPrimary.update, read and release', () => {
  it('writes only RealtyVA custom fields, adding the tag to the person\'s own tags', async () => {
    const { ctx, calls } = fakeContext(() => ({}));
    await new FollowUpBossPrimary().update(ctx, APP, [{ externalId: '55', values: row('lead-1').values }]);
    expect(calls[0]).toMatchObject({ method: 'PUT', endpoint: '/v1/people/55', params: { mergeTags: 'true' } });
    const body = calls[0].body as Record<string, unknown>;
    expect(Object.keys(body).filter((k) => k !== 'tags').every((k) => k.startsWith('customRealtyVA'))).toBe(true);
    expect(body.tags).toEqual(['RealtyVA']);
  });

  it('reads back people changed since the last read', async () => {
    const { ctx, calls } = fakeContext(() => ({
      people: [
        { id: 1, updated: '2026-12-08T09:00:00Z', customRealtyVAID: 'lead-1' },
        { id: 2, updated: '2026-12-08T11:00:00Z', customRealtyVAID: 'lead-2', customRealtyVAPhone: '+15125550199', customRealtyVALeadScore: 77 },
      ],
    }));
    const out = await new FollowUpBossPrimary().read(ctx, APP, { since: new Date('2026-12-08T10:00:00Z'), externalIds: ['1', '2'] });
    expect(calls[0].params).toMatchObject({ id: '1,2', fields: 'allFields' });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ externalId: '2', leadId: 'lead-2', values: { phone: '+15125550199', score: 77 } });
  });

  it('a merged-away lead: our tag removed, their tags kept, our fields cleared; the person stays', async () => {
    const { ctx, calls } = fakeContext((call: Call) => (call.method === 'GET' ? { id: 55, tags: ['Buyer', 'RealtyVA', 'Zillow'] } : {}));
    await new FollowUpBossPrimary().release(ctx, APP, '55');
    const put = calls.find((c) => c.method === 'PUT')!;
    const body = put.body as Record<string, unknown>;
    expect(body.tags).toEqual(['Buyer', 'Zillow']);
    expect(put.params).toBeUndefined();
    expect(Object.entries(body).filter(([k]) => k !== 'tags').every(([k, v]) => k.startsWith('customRealtyVA') && v === null)).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('Follow Up Boss import never reads RealtyVA\'s own values back', () => {
  it('skips RealtyVA custom fields and the RealtyVA tag (else "Other details" would feed itself)', () => {
    const record = personToRecord({
      id: 9,
      firstName: 'Asha',
      emails: [{ value: 'asha@x.com', isPrimary: true }],
      tags: ['Buyer', 'RealtyVA'],
      customBudget: '500k',
      customRealtyVALeadStatus: 'Contacted',
      customRealtyVAOtherDetails: 'Budget: 500k',
    } as never);
    expect(record.customFields).toEqual({ 'Follow Up Boss tags': 'Buyer', Budget: '500k' });
  });
});

describe('fubValue', () => {
  it('formats each kind', () => {
    expect(fubValue('number', '$1,200')).toBe(1200);
    expect(fubValue('checkbox', null)).toBe('No');
    expect(fubValue('text', null)).toBeNull();
    expect(fubValue('longText', 'x'.repeat(5000))).toHaveLength(4000);
  });
});
