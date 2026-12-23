import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readOrgAccess, trialMode } from './org-access';
import { OrganizationOnHoldError, assertOrgMaySend, forgetOrgStatus, isAccessEnded, orgHold } from './org-suspension';

const ORG = 'org-1';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const from = (ms: number) => new Date(Date.now() + ms);

const db = (o: { trial?: object | null; sub?: object | null; status?: string } = {}) =>
  ({
    organization: { findUnique: vi.fn(async () => ({ status: o.status ?? 'active' })) },
    organizationTrial: { findUnique: vi.fn(async () => o.trial ?? null) },
    subscription: { findUnique: vi.fn(async () => o.sub ?? null) },
  }) as any;

beforeEach(() => {
  forgetOrgStatus(ORG);
  process.env.TRIAL_MODE = 'enforce';
});
afterEach(() => {
  delete process.env.TRIAL_MODE;
});

describe('readOrgAccess', () => {
  it('is open before a trial has started', async () => {
    expect(await readOrgAccess(db(), ORG)).toEqual({ state: 'none', endsAt: null, daysLeft: null });
  });

  it('counts days up to the last one, and ends at the exact moment', async () => {
    const now = new Date('2027-01-10T12:00:00Z');
    const at = async (ms: number) => readOrgAccess(db({ trial: { endsAt: new Date(now.getTime() + ms), grantedAt: null } }), ORG, now);
    expect(await at(30 * DAY)).toMatchObject({ state: 'trial', daysLeft: 30 });
    expect(await at(DAY + 1)).toMatchObject({ state: 'trial', daysLeft: 2 });
    expect(await at(1)).toMatchObject({ state: 'trial', daysLeft: 1 });
    expect(await at(0)).toMatchObject({ state: 'ended', daysLeft: 0 });
    expect(await at(-DAY)).toMatchObject({ state: 'ended', daysLeft: 0 });
  });

  it('tells time given by staff from the free trial', async () => {
    expect((await readOrgAccess(db({ trial: { endsAt: from(DAY), grantedAt: new Date() } }), ORG)).state).toBe('granted');
  });

  it.each([
    ['active', null, 'subscribed'],
    ['trialing', null, 'subscribed'],
    ['past_due', new Date(), 'subscribed'],
    ['past_due', from(-30 * DAY), 'ended'],
    ['canceled', null, 'ended'],
    ['incomplete', null, 'ended'],
    ['unpaid', null, 'ended'],
  ])('an ended trial with a %s subscription (past due since %s) is %s', async (status, pastDueSince, state) => {
    const access = await readOrgAccess(db({ trial: { endsAt: from(-DAY), grantedAt: null }, sub: { plan: 'STARTER', status, pastDueSince } }), ORG);
    expect(access.state).toBe(state);
  });

  it('the free plan is not a subscription', async () => {
    expect((await readOrgAccess(db({ trial: { endsAt: from(-DAY), grantedAt: null }, sub: { plan: 'FREE', status: 'active', pastDueSince: null } }), ORG)).state).toBe('ended');
  });
});

describe('orgHold', () => {
  const ended = { endsAt: from(-HOUR), grantedAt: null };

  it('holds everything once the trial ended, and lets go when more time is given', async () => {
    const prisma = db({ trial: ended });
    expect(await orgHold(prisma, ORG)).toBe('access_ended');
    await expect(assertOrgMaySend(prisma, ORG)).rejects.toBeInstanceOf(OrganizationOnHoldError);
    prisma.organizationTrial.findUnique.mockResolvedValue({ endsAt: from(DAY), grantedAt: new Date() });
    forgetOrgStatus(ORG);
    expect(await orgHold(prisma, ORG)).toBeNull();
    await expect(assertOrgMaySend(prisma, ORG)).resolves.toBeUndefined();
  });

  it('holds nothing in observe mode, but still knows the time is up', async () => {
    process.env.TRIAL_MODE = 'observe';
    const prisma = db({ trial: ended });
    expect(await orgHold(prisma, ORG)).toBeNull();
    expect(await isAccessEnded(prisma, ORG)).toBe(true);
  });

  it('does not even look when trials are off', async () => {
    process.env.TRIAL_MODE = 'off';
    const prisma = db({ trial: ended });
    expect(await isAccessEnded(prisma, ORG)).toBe(false);
    expect(prisma.organizationTrial.findUnique).not.toHaveBeenCalled();
  });

  it('a suspension comes first, whatever the trial says', async () => {
    expect(await orgHold(db({ status: 'inactive', trial: ended }), ORG)).toBe('suspended');
    forgetOrgStatus(ORG);
    process.env.TRIAL_MODE = 'off';
    expect(await orgHold(db({ status: 'inactive' }), ORG)).toBe('suspended');
  });

  it('a failed read locks nobody, is not remembered, and never hides a suspension', async () => {
    const prisma = db({ trial: ended });
    prisma.organizationTrial.findUnique.mockRejectedValueOnce(new Error('db down'));
    expect(await orgHold(prisma, ORG)).toBeNull();
    expect(await orgHold(prisma, ORG)).toBe('access_ended');

    forgetOrgStatus(ORG);
    const suspended = db({ status: 'inactive' });
    suspended.organizationTrial.findUnique.mockRejectedValue(new Error('no such table'));
    expect(await orgHold(suspended, ORG)).toBe('suspended');
  });
});

describe('trialMode', () => {
  it('observes unless told otherwise', () => {
    delete process.env.TRIAL_MODE;
    expect(trialMode()).toBe('observe');
    process.env.TRIAL_MODE = '';
    expect(trialMode()).toBe('observe');
  });
});
