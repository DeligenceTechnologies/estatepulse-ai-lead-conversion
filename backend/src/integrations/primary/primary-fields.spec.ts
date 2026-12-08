import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { mergeInbound, type SyncState } from '../sync/two-way';
import { localTwoWay, otherDetails, outHash, primaryValues, realtyVaLabel, resolveKeys, twoWayPart, type PrimaryLead } from './primary-fields';
import { planCopyOutbound, readTarget } from './primary-sync.service';

const lead = (over: Partial<PrimaryLead> = {}): PrimaryLead =>
  ({
    id: '6f1c2a5e-1111-4222-8333-944445555666',
    orgId: 'org-1',
    firstName: '  Asha ',
    lastName: 'Rao',
    email: 'Asha.Rao@Example.com ',
    phone: '(512) 555-0100',
    normalizedEmail: 'asha.rao@example.com',
    normalizedPhone: '+15125550100',
    location: 'Austin, TX',
    timeline: '3 months',
    motivation: 'Relocating',
    minBudget: new Prisma.Decimal(400000),
    maxBudget: new Prisma.Decimal(550000),
    bedrooms: 3,
    customFields: { 'Preferred area': 'East side', Pets: 'Dog' },
    dncStatus: false,
    needsReview: false,
    mergedIntoId: null,
    updatedAt: new Date('2026-12-08T10:00:00Z'),
    status: 'appointment_booked',
    temperature: 'hot',
    score: new Prisma.Decimal(82),
    aiSummary: 'Ready to tour this weekend.',
    buyingIntent: 'high',
    financingStatus: 'pre-approved',
    lostReason: null,
    utmSource: 'facebook',
    utmMedium: null,
    utmCampaign: null,
    lastContactAt: new Date('2026-12-07T15:30:00Z'),
    callbackAt: null,
    createdAt: new Date('2026-12-01T09:00:00Z'),
    leadSource: { name: 'Facebook form' },
    assignedTo: { firstName: 'Ravi', lastName: 'Shah' },
    ...over,
  }) as unknown as PrimaryLead;

describe('resolveKeys', () => {
  it('always keeps the fields that identify the copy, whatever the owner unticked', () => {
    const keys = resolveKeys(['status']);
    expect(keys).toEqual(['realtyvaId', 'fullName', 'firstName', 'lastName', 'email', 'phone', 'status']);
  });

  it('null means every field, in the canonical order', () => {
    const keys = resolveKeys(null);
    expect(keys[0]).toBe('realtyvaId');
    expect(keys).toContain('otherDetails');
    expect(keys).toHaveLength(30);
  });

  it('drops keys it does not know', () => {
    expect(resolveKeys(['status', 'password'])).not.toContain('password');
  });
});

describe('primaryValues', () => {
  it('sends the lead normalized: lower-case email, E.164 phone, words for status, the RealtyVA ID', () => {
    const v = primaryValues(lead(), resolveKeys(null), 'https://app.realtyva.ai');
    expect(v.realtyvaId).toBe('6f1c2a5e-1111-4222-8333-944445555666');
    expect(v.fullName).toBe('Asha Rao');
    expect(v.firstName).toBe('Asha');
    expect(v.email).toBe('asha.rao@example.com');
    expect(v.phone).toBe('+15125550100');
    expect(v.minBudget).toBe(400000);
    expect(v.status).toBe('Appointment booked');
    expect(v.temperature).toBe('Hot');
    expect(v.assignedTo).toBe('Ravi Shah');
    expect(v.source).toBe('Facebook form');
    expect(v.lastContactAt).toBe('2026-12-07T15:30:00.000Z');
    expect(v.dnc).toBe(false);
    expect(v.link).toBe('https://app.realtyva.ai/leads?lead=6f1c2a5e-1111-4222-8333-944445555666');
    expect(v.otherDetails).toBe('Pets: Dog\nPreferred area: East side');
  });

  it('sends only the keys asked for', () => {
    const v = primaryValues(lead(), resolveKeys(['status']), null);
    expect(Object.keys(v).sort()).toEqual(['email', 'firstName', 'fullName', 'lastName', 'phone', 'realtyvaId', 'status'].sort());
  });

  it('a phone that did not parse goes as typed', () => {
    expect(localTwoWay(lead({ normalizedPhone: null })).phone).toBe('(512) 555-0100');
  });
});

describe('otherDetails', () => {
  it('never sends RealtyVA\'s own copy fields back out (no feedback loop through an app)', () => {
    expect(otherDetails({ 'RealtyVA Status': 'Contacted', realtyva_score: '80', Budget: 'flexible' })).toBe('Budget: flexible');
  });

  it('is null when there is nothing', () => {
    expect(otherDetails({})).toBeNull();
    expect(otherDetails(null)).toBeNull();
    expect(otherDetails({ a: '  ' })).toBeNull();
  });
});

describe('outHash', () => {
  it('changes with a RealtyVA-only value and ignores two-way ones (those have their own bases)', () => {
    const keys = resolveKeys(null);
    const base = primaryValues(lead(), keys, null);
    expect(outHash(primaryValues(lead({ location: 'Round Rock' }), keys, null))).toBe(outHash(base));
    // The Name column is RealtyVA's (built from first and last name), so a name change does need a write.
    expect(outHash(primaryValues(lead({ firstName: 'Other' }), keys, null))).not.toBe(outHash(base));
    expect(outHash(primaryValues(lead({ score: new Prisma.Decimal(90) }), keys, null))).not.toBe(outHash(base));
  });
});

describe('planCopyOutbound', () => {
  const state = (local: Record<string, unknown>): SyncState => ({ v: 1, local: local as SyncState['local'], remote: { ...(local as SyncState['remote']) }, meta: {} });

  it('writes a two-way field only when RealtyVA changed it since the last agreed value', () => {
    const s = state({ firstName: 'Asha', lastName: 'Rao' });
    expect(planCopyOutbound(['firstName', 'lastName'], { firstName: 'Asha', lastName: 'Rao' }, s).changes).toEqual({});
    expect(planCopyOutbound(['firstName', 'lastName'], { firstName: 'Asha', lastName: 'Rao-Iyer' }, s).changes).toEqual({ lastName: 'Rao-Iyer' });
  });

  it('fills a field added to the copy later from the lead', () => {
    const plan = planCopyOutbound(['firstName', 'location'], { firstName: 'Asha', location: 'Austin' }, state({ firstName: 'Asha' }));
    expect(plan.changes).toEqual({ location: 'Austin' });
  });

  it('a field added later that the lead has no value for needs no write', () => {
    const plan = planCopyOutbound(['location'], { location: null }, state({}));
    expect(plan.changes).toEqual({});
    expect(plan.next.local.location).toBeNull();
  });
});

describe('two-way rules on a copy (what read-back applies)', () => {
  const fields = ['firstName', 'phone', 'location'] as const;
  const base = twoWayPart({ firstName: 'Asha', phone: '+15125550100', location: 'Austin' });
  const agreed: SyncState = { v: 1, local: { ...base }, remote: { ...base }, meta: {} };

  it('an edit made in the app reaches the lead', () => {
    const merge = mergeInbound([...fields], { ...base, location: 'Round Rock' }, { ...base }, agreed);
    expect(merge.apply).toEqual({ location: 'Round Rock' });
  });

  it('RealtyVA wins when both sides changed the same field', () => {
    const merge = mergeInbound([...fields], { ...base, location: 'Round Rock' }, { ...base, location: 'Dallas' }, agreed);
    expect(merge.apply).toEqual({});
    expect(merge.conflicts).toEqual(['location']);
  });

  it('a blank in the app never erases the lead\'s value', () => {
    const merge = mergeInbound([...fields], { ...base, phone: null }, { ...base }, agreed);
    expect(merge.apply).toEqual({});
  });
});

describe('readTarget', () => {
  it('reads what choose() stored and refuses anything else', () => {
    expect(readTarget(null)).toBeNull();
    expect(readTarget({ app: {}, keys: 'x' })).toBeNull();
    const t = readTarget({ v: 1, keys: ['status'], summary: 'Acme · RealtyVA Leads', app: { baseId: 'appX' }, readAt: 'not a date' });
    expect(t?.keys).toContain('realtyvaId');
    expect(t?.readAt).toBeNull();
  });
});

describe('realtyVaLabel', () => {
  it('prefixes once', () => {
    expect(realtyVaLabel('Lead status')).toBe('RealtyVA Lead status');
    expect(realtyVaLabel('RealtyVA ID')).toBe('RealtyVA ID');
  });
});
