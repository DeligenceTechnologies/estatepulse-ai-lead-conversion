/**
 * The credit ledger against the real database: grants, use, expiry, reminders and the checks that keep it
 * honest, including many changes to one organization at the same moment.
 *
 *   npx vitest run -c vitest.integration.config.ts src/billing/credits/credit-ledger.int.ts
 *
 * Makes its own organizations (named "credit-int …") and deletes them afterwards.
 */
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BillingCatalogService, DEFAULT_BILLING_SETTINGS, type BillingSettingsValue } from './billing-catalog.service';
import { CreditJobsService } from './credit-jobs.service';
import { CreditLedgerService } from './credit-ledger.service';
import { BillingRepository } from '../billing.repository';
import { CreditMeterService } from './credit-meter.service';
import { SubscriptionCreditsService, type PaidInvoice } from './subscription-credits.service';

const prisma = new PrismaClient();
const orgs: string[] = [];
let settings: BillingSettingsValue = { ...DEFAULT_BILLING_SETTINGS };
// The real catalog service for plans and packs; the settings are this suite's own, so it never changes the shared row.
const real = new BillingCatalogService(prisma as never);
const catalog = Object.assign(Object.create(real), { settings: async () => settings }) as BillingCatalogService;
const ledger = new CreditLedgerService(prisma as never, catalog);
const meter = new CreditMeterService(ledger);
const jobs = new CreditJobsService(prisma as never, ledger, { get: () => true } as never);
const planCredits = new SubscriptionCreditsService(new BillingRepository(prisma as never), catalog, ledger);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const soon = (ms = 30 * DAY) => new Date(Date.now() + ms);
const office = async (label: string): Promise<string> => {
  const org = await prisma.organization.create({ data: { name: `credit-int ${label} ${randomUUID().slice(0, 8)}` } });
  orgs.push(org.id);
  return org.id;
};
const rows = (orgId: string) => prisma.creditTransaction.findMany({ where: { orgId }, orderBy: [{ createdAt: 'asc' }, { balanceAfterTenths: 'desc' }] });
const balanceOf = async (orgId: string) => (await prisma.creditBalance.findUnique({ where: { orgId } }))?.balanceTenths ?? 0;
/** The three things that must always agree. */
const sums = async (orgId: string) => {
  const [lots, tx] = await Promise.all([
    prisma.creditLot.aggregate({ where: { orgId, closedAt: null }, _sum: { remainingTenths: true } }),
    prisma.creditTransaction.aggregate({ where: { orgId }, _sum: { amountTenths: true } }),
  ]);
  return { balance: await balanceOf(orgId), lots: lots._sum.remainingTenths ?? 0, ledger: tx._sum.amountTenths ?? 0 };
};
const agree = async (orgId: string, expected: number) => expect(await sums(orgId)).toEqual({ balance: expected, lots: expected, ledger: expected });
/** micro-dollars that cost exactly `tenths` at the default rate. */
const costOf = (tenths: number) => tenths * 2500;

beforeAll(async () => {
  await prisma.$connect();
});

afterAll(async () => {
  await prisma.organization.deleteMany({ where: { id: { in: orgs } } });
  await prisma.$disconnect();
});

describe('grants', () => {
  it('adds a lot, a ledger row and the balance together', async () => {
    const org = await office('grant');
    const r = await ledger.grant({ orgId: org, kind: 'purchased', tenths: 5000, expiresAt: soon(365 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    expect(r).toMatchObject({ created: true, balanceTenths: 5000 });
    await agree(org, 5000);
    const [row] = await rows(org);
    expect(row).toMatchObject({ kind: 'grant', amountTenths: 5000, balanceAfterTenths: 5000, lotId: r.lotId });
  });

  it('grants once for one Stripe object and kind, however often and however fast it is asked', async () => {
    const org = await office('once');
    const invoice = `in_test_${randomUUID()}`;
    const grant = () => ledger.grant({ orgId: org, kind: 'monthly', tenths: 5000, expiresAt: soon(), stripeObjectId: invoice, newPeriod: { start: new Date(), end: soon() } });
    const results = await Promise.all(Array.from({ length: 8 }, grant));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.lotId)).size).toBe(1);
    expect((await grant()).created).toBe(false);
    await agree(org, 5000);
  });

  it('lets one invoice grant both plan credits and extra-user credits', async () => {
    const org = await office('two-kinds');
    const invoice = `in_test_${randomUUID()}`;
    const period = { start: new Date(), end: soon() };
    const a = await ledger.grant({ orgId: org, kind: 'monthly', tenths: 5000, expiresAt: period.end, stripeObjectId: invoice, newPeriod: period });
    const b = await ledger.grant({ orgId: org, kind: 'extra_user', tenths: 1000, expiresAt: period.end, stripeObjectId: invoice, addsToPeriodBase: true });
    expect([a.created, b.created]).toEqual([true, true]);
    await agree(org, 6000);
    expect((await ledger.status(org)).baseTenths).toBe(6000);
  });

  it('grants once per idempotency key', async () => {
    const org = await office('key');
    const key = `staff:${randomUUID()}`;
    const grant = () => ledger.grant({ orgId: org, kind: 'staff_grant', tenths: 300, expiresAt: soon(), idempotencyKey: key, actorType: 'staff', reason: 'Apology for the outage' });
    const results = await Promise.all([grant(), grant(), grant()]);
    expect(results.filter((r) => r.created)).toHaveLength(1);
    await agree(org, 300);
  });

  it('refuses nonsense', async () => {
    const org = await office('bad');
    await expect(ledger.grant({ orgId: org, kind: 'purchased', tenths: 0, expiresAt: soon() })).rejects.toThrow(/positive/);
    await expect(ledger.grant({ orgId: org, kind: 'purchased', tenths: 1.5, expiresAt: soon() })).rejects.toThrow(/positive/);
    await expect(ledger.grant({ orgId: org, kind: 'purchased', tenths: 10, expiresAt: new Date(Date.now() - 1000) })).rejects.toThrow(/future/);
    await agree(org, 0);
  });

  it('a new month ends what was left of the last one and of the trial, and keeps purchased credits', async () => {
    const org = await office('renew');
    const start = new Date();
    await ledger.grant({ orgId: org, kind: 'trial', tenths: 3000, expiresAt: soon(10 * DAY), idempotencyKey: `trial:${randomUUID()}`, newPeriod: { start, end: soon(10 * DAY), closeKinds: [] } });
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 5000, expiresAt: soon(365 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(1000) });
    await agree(org, 7000);
    // The first paid invoice.
    await ledger.grant({ orgId: org, kind: 'monthly', tenths: 5000, expiresAt: soon(), stripeObjectId: `in_test_${randomUUID()}`, newPeriod: { start, end: soon() } });
    await agree(org, 10_000);
    const status = await ledger.status(org);
    expect(status).toMatchObject({ balanceTenths: 10_000, periodTenths: 5000, purchasedTenths: 5000, baseTenths: 5000, percentLeft: 200 });
    const expiry = (await rows(org)).filter((r) => r.kind === 'expiry');
    expect(expiry).toHaveLength(1);
    expect(expiry[0].amountTenths).toBe(-2000);
  });
});

describe('use', () => {
  it('spends the month\'s credits first, then purchased ones, the soonest to expire first', async () => {
    const org = await office('order');
    const late = await ledger.grant({ orgId: org, kind: 'purchased', tenths: 100, expiresAt: soon(300 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    const early = await ledger.grant({ orgId: org, kind: 'purchased', tenths: 100, expiresAt: soon(100 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    const month = await ledger.grant({ orgId: org, kind: 'monthly', tenths: 100, expiresAt: soon(), stripeObjectId: `in_test_${randomUUID()}`, newPeriod: { start: new Date(), end: soon() } });
    const chargeId = randomUUID();
    const r = await ledger.charge({ orgId: org, chargeId, feature: 'virtual_assistant', costMicros: costOf(250) });
    expect(r).toMatchObject({ created: true, creditsTenths: 250, chargedTenths: 250, balanceTenths: 50 });
    const used = (await rows(org)).filter((x) => x.kind === 'usage');
    expect(used.map((x) => [x.lotId, x.amountTenths, x.balanceAfterTenths])).toEqual([
      [month.lotId, -100, 200],
      [early.lotId, -100, 100],
      [late.lotId, -50, 50],
    ]);
    expect(used.every((x) => x.chargeId === chargeId)).toBe(true);
    const lots = await prisma.creditLot.findMany({ where: { orgId: org } });
    expect(lots.find((l) => l.id === month.lotId)).toMatchObject({ remainingTenths: 0 });
    expect(lots.find((l) => l.id === month.lotId)?.closedAt).not.toBeNull();
    expect(lots.find((l) => l.id === late.lotId)).toMatchObject({ remainingTenths: 50, closedAt: null });
    await agree(org, 50);
  });

  it('charges a message once, however often its charge is sent', async () => {
    const org = await office('retry');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    const chargeId = randomUUID();
    const charge = () => ledger.charge({ orgId: org, chargeId, feature: 'virtual_assistant', costMicros: costOf(18) });
    const results = await Promise.all(Array.from({ length: 10 }, charge));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(results.every((r) => r.chargedTenths === 18)).toBe(true);
    expect((await charge()).created).toBe(false);
    await agree(org, 982);
    expect(await prisma.creditCharge.count({ where: { orgId: org } })).toBe(1);
  });

  it('lets the last message finish: it takes what is left and the balance stops at 0', async () => {
    const org = await office('zero');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 10, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    const r = await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(18) });
    expect(r).toMatchObject({ creditsTenths: 18, chargedTenths: 10, balanceTenths: 0 });
    const again = await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(5) });
    expect(again).toMatchObject({ creditsTenths: 5, chargedTenths: 0, balanceTenths: 0 });
    await agree(org, 0);
  });

  it('measures an organization that has no credits at all, and takes nothing', async () => {
    const org = await office('none');
    const chargeId = randomUUID();
    const r = await ledger.charge({ orgId: org, chargeId, feature: 'chat_summary', costMicros: 44_000 });
    expect(r).toMatchObject({ created: true, creditsTenths: 18, chargedTenths: 0, balanceTenths: 0, reached: [] });
    expect(await prisma.creditCharge.findUnique({ where: { id: chargeId } })).toMatchObject({ costMicros: 44_000, creditsTenths: 18, chargedTenths: 0, feature: 'chat_summary' });
    expect(await rows(org)).toHaveLength(0);
  });

  it('never spends a lot whose time is up, even before the job has closed it', async () => {
    const org = await office('stale');
    const past = new Date(Date.now() - 2 * DAY);
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 500, expiresAt: new Date(Date.now() - HOUR), stripeObjectId: `cs_test_${randomUUID()}`, now: past });
    const r = await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(20) });
    expect(r.chargedTenths).toBe(0);
    expect((await ledger.status(org)).balanceTenths).toBe(0);
  });

  it('keeps every credit when 60 messages are charged at the same moment', async () => {
    const org = await office('rush');
    await ledger.grant({ orgId: org, kind: 'monthly', tenths: 300, expiresAt: soon(), stripeObjectId: `in_test_${randomUUID()}`, newPeriod: { start: new Date(), end: soon() } });
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 100, expiresAt: soon(90 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    // 60 messages of 1.0 credit against 40 credits: exactly 40 are paid in full, 20 find nothing.
    const results = await Promise.all(
      Array.from({ length: 60 }, () => ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(10) })),
    );
    expect(results.every((r) => r.created)).toBe(true);
    expect(results.reduce((n, r) => n + r.chargedTenths, 0)).toBe(400);
    expect(results.filter((r) => r.chargedTenths === 10)).toHaveLength(40);
    expect(results.filter((r) => r.chargedTenths === 0)).toHaveLength(20);
    await agree(org, 0);
    const balances = (await rows(org)).map((r) => r.balanceAfterTenths);
    expect(Math.min(...balances)).toBe(0);
    expect(await prisma.creditCharge.count({ where: { orgId: org } })).toBe(60);
    expect((await ledger.reconcile()).filter((b) => b.orgId === org)).toEqual([]);
  }, 180_000);

  it('keeps grants and use straight when they arrive together', async () => {
    const org = await office('mixed');
    const work = [
      ...Array.from({ length: 5 }, () => () => ledger.grant({ orgId: org, kind: 'purchased', tenths: 100, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` })),
      ...Array.from({ length: 20 }, () => () => ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(7) })),
    ].sort(() => Math.random() - 0.5);
    await Promise.all(work.map((w) => w()));
    const s = await sums(org);
    expect(s.balance).toBe(s.lots);
    expect(s.balance).toBe(s.ledger);
    expect(s.balance).toBeGreaterThanOrEqual(500 - 140);
    expect((await rows(org)).every((r) => r.balanceAfterTenths >= 0)).toBe(true);
  }, 120_000);
});

describe('one message, rounded once', () => {
  it('adds up every step of a message and charges the total once', async () => {
    const org = await office('meter');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    const ids: string[] = [];
    await meter.runMessage({ orgId: org, feature: 'virtual_assistant' }, async () => {
      // Three model requests of $0.001 each: 0.12 credits together -> 0.2, not 3 x 0.1.
      for (let i = 0; i < 3; i++) ids.push(await meter.step({ orgId: org, feature: 'virtual_assistant', costMicros: 1000 }));
    });
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.creditCharge.findUnique({ where: { id: ids[0] } })).toMatchObject({ costMicros: 3000, creditsTenths: 2, chargedTenths: 2 });
    await agree(org, 998);
  });

  it('charges what was used when the message fails half way', async () => {
    const org = await office('meter-fail');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    await expect(
      meter.runMessage({ orgId: org, feature: 'virtual_assistant' }, async () => {
        await meter.step({ orgId: org, feature: 'virtual_assistant', costMicros: 44_000 });
        throw new Error('the provider went away');
      }),
    ).rejects.toThrow('went away');
    await agree(org, 982);
  });

  it('charges nothing for a message with no model request, and a request outside a message on its own', async () => {
    const org = await office('meter-none');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    await meter.runMessage({ orgId: org, feature: 'virtual_assistant' }, async () => undefined);
    expect(await prisma.creditCharge.count({ where: { orgId: org } })).toBe(0);
    await meter.step({ orgId: org, feature: 'chat_summary', costMicros: 2500 });
    await agree(org, 999);
  });

  it('keeps two messages running at once apart', async () => {
    const [a, b] = [await office('meter-a'), await office('meter-b')];
    for (const org of [a, b]) await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    const message = (orgId: string, cost: number) =>
      meter.runMessage({ orgId, feature: 'virtual_assistant' }, async () => {
        for (let i = 0; i < 4; i++) {
          await new Promise((r) => setTimeout(r, Math.random() * 20));
          await meter.step({ orgId, feature: 'virtual_assistant', costMicros: cost });
        }
      });
    await Promise.all([message(a, 2500), message(b, 25_000)]);
    await agree(a, 996);
    await agree(b, 960);
  });
});

describe('expiry', () => {
  it('ends a lot when its time is up, with a row for what was left', async () => {
    const org = await office('expire');
    const past = new Date(Date.now() - 40 * DAY);
    const old = await ledger.grant({ orgId: org, kind: 'monthly', tenths: 5000, expiresAt: new Date(Date.now() - 10 * DAY), stripeObjectId: `in_test_${randomUUID()}`, now: past });
    const kept = await ledger.grant({ orgId: org, kind: 'purchased', tenths: 700, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    expect(await ledger.expireDue()).toBeGreaterThanOrEqual(1);
    await agree(org, 700);
    const expiry = (await rows(org)).filter((r) => r.kind === 'expiry');
    expect(expiry.map((r) => [r.lotId, r.amountTenths, r.balanceAfterTenths])).toEqual([[old.lotId, -5000, 700]]);
    expect((await prisma.creditLot.findUnique({ where: { id: kept.lotId! } }))?.closedAt).toBeNull();
    // Nothing happens the second time.
    await ledger.expireDue();
    await agree(org, 700);
    expect((await rows(org)).filter((r) => r.kind === 'expiry')).toHaveLength(1);
  });

  it('moves the end of the trial credits when staff change the trial', async () => {
    const org = await office('trial-move');
    await ledger.grant({ orgId: org, kind: 'trial', tenths: 3000, expiresAt: soon(5 * DAY), idempotencyKey: `trial:${randomUUID()}`, newPeriod: { start: new Date(), end: soon(5 * DAY), closeKinds: [] } });
    const later = soon(60 * DAY);
    await ledger.moveTrialExpiry(org, later);
    const status = await ledger.status(org);
    expect(status.lots[0].expiresAt).toBe(later.toISOString());
    expect(status.periodEnd).toBe(later.toISOString());
    // Ended by staff: the credits are gone at once.
    await ledger.moveTrialExpiry(org, new Date(Date.now() - 1000));
    expect((await ledger.status(org)).balanceTenths).toBe(0);
  });
});

describe('reminders', () => {
  const setup = async (label: string) => {
    const org = await office(label);
    await ledger.grant({ orgId: org, kind: 'monthly', tenths: 1000, expiresAt: soon(), stripeObjectId: `in_test_${randomUUID()}`, newPeriod: { start: new Date(), end: soon() } });
    const spend = (tenths: number) => ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(tenths) }).then((r) => r.reached);
    return { org, spend };
  };

  it('fires each level once, in order, and several when one message crosses them', async () => {
    const { org, spend } = await setup('alerts');
    expect(await spend(500)).toEqual([]);
    expect(await spend(100)).toEqual([40]);
    expect(await spend(10)).toEqual([]);
    // From 39% straight to 5%.
    expect(await spend(340)).toEqual([20, 10]);
    expect(await spend(100)).toEqual([0]);
    expect(await spend(10)).toEqual([]);
    expect((await ledger.status(org)).alertLevel).toBe(0);
  });

  it('starts over after every top-up', async () => {
    const { org, spend } = await setup('alerts-again');
    expect(await spend(650)).toEqual([40]);
    // A 100-credit pack: the balance is back above the month's credits.
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    expect((await ledger.status(org)).alertLevel).toBeNull();
    expect(await spend(900)).toEqual([]);
    expect(await spend(100)).toEqual([40]);
    expect(await spend(350)).toEqual([20, 10, 0]);
  });

  it('tells the listener, and a listener that fails does not fail the charge', async () => {
    const { org } = await setup('listener');
    const heard: number[][] = [];
    meter.onReached((_org, levels) => {
      heard.push(levels);
      throw new Error('mail is down');
    });
    await meter.step({ orgId: org, feature: 'virtual_assistant', costMicros: costOf(700) });
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual([[40]]);
    await agree(org, 300);
    meter.onReached(() => undefined);
  });
});

describe('the pause', () => {
  it('stops nothing until credits are enforced, then stops at 0 or at the pause level', async () => {
    const org = await office('pause');
    expect(await ledger.canSpend(org)).toBe(true);
    try {
      settings = { ...DEFAULT_BILLING_SETTINGS, creditsEnforced: true };
      expect(await ledger.canSpend(org)).toBe(false);
      await ledger.grant({ orgId: org, kind: 'monthly', tenths: 1000, expiresAt: soon(), stripeObjectId: `in_test_${randomUUID()}`, newPeriod: { start: new Date(), end: soon() } });
      expect(await ledger.canSpend(org)).toBe(true);
      await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(850) });
      expect(await ledger.canSpend(org)).toBe(true);
      expect((await ledger.status(org)).paused).toBe(false);
      settings = { ...settings, assistantPausePercent: 20 };
      expect(await ledger.canSpend(org)).toBe(false);
      expect(await ledger.status(org)).toMatchObject({ paused: true, percentLeft: 15, enforced: true });
      // Buying a pack resumes at once.
      await ledger.grant({ orgId: org, kind: 'purchased', tenths: 5000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
      expect(await ledger.canSpend(org)).toBe(true);
    } finally {
      settings = { ...DEFAULT_BILLING_SETTINGS };
    }
  });
});

describe('the checks behind it', () => {
  it('the database itself refuses a negative lot or balance', async () => {
    const org = await office('checks');
    const { lotId } = await ledger.grant({ orgId: org, kind: 'purchased', tenths: 100, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    await expect(prisma.creditLot.update({ where: { id: lotId! }, data: { remainingTenths: -1 } })).rejects.toThrow();
    await expect(prisma.creditLot.update({ where: { id: lotId! }, data: { remainingTenths: 101 } })).rejects.toThrow();
    await expect(prisma.creditBalance.update({ where: { orgId: org }, data: { balanceTenths: -1 } })).rejects.toThrow();
    await agree(org, 100);
  });

  it('finds a balance that does not add up, and sets it back to its lots', async () => {
    const org = await office('reconcile');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 400, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    await prisma.creditBalance.update({ where: { orgId: org }, data: { balanceTenths: 999 } });
    const found = (await ledger.reconcile(true)).filter((b) => b.orgId === org);
    expect(found).toEqual([{ orgId: org, balance: 999, lots: 400, ledger: 400 }]);
    await agree(org, 400);
    expect((await ledger.reconcile()).filter((b) => b.orgId === org)).toEqual([]);
  });

  it('charges a message whose own charge was lost, once', async () => {
    const org = await office('missed');
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 1000, expiresAt: soon(), stripeObjectId: `cs_test_${randomUUID()}` });
    const [lost, fresh] = [randomUUID(), randomUUID()];
    const event = (chargeId: string, costMicros: number, createdAt: Date) =>
      prisma.aiUsageEvent.create({ data: { orgId: org, provider: 'claude', model: 'claude-sonnet-5-6', feature: 'virtual_assistant', mode: 'APP_KEY', status: 'SUCCESS', costMicros, chargeId, createdAt } });
    const hourAgo = new Date(Date.now() - HOUR);
    await event(lost, 20_000, hourAgo);
    await event(lost, 24_000, hourAgo);
    // Still running: left alone.
    await event(fresh, 50_000, new Date());
    await jobs.chargeMissed();
    expect(await prisma.creditCharge.findUnique({ where: { id: lost } })).toMatchObject({ costMicros: 44_000, creditsTenths: 18, chargedTenths: 18 });
    expect(await prisma.creditCharge.findUnique({ where: { id: fresh } })).toBeNull();
    await jobs.chargeMissed();
    await agree(org, 982);
  });
});

describe('plan credits, when Stripe says an invoice is paid', () => {
  const subscribe = async (label: string, plan: 'STARTER' | 'TEAM' | 'BROKERAGE', over: Record<string, unknown> = {}) => {
    const org = await office(label);
    const sub = `sub_test_${randomUUID()}`;
    const start = new Date(Date.now() - HOUR);
    const end = soon(30 * DAY);
    await prisma.subscription.create({ data: { orgId: org, plan, status: 'active', billingInterval: 'MONTHLY', stripeCustomerId: `cus_test_${randomUUID()}`, stripeSubscriptionId: sub, currentPeriodStart: start, currentPeriodEnd: end, ...over } });
    const invoice = (billingReason: string, more: Partial<PaidInvoice> = {}): PaidInvoice => ({ orgId: org, stripeInvoiceId: `in_test_${randomUUID()}`, stripeSubscriptionId: sub, status: 'paid', billingReason, issuedAt: new Date(), ...more });
    return { org, sub, start, end, invoice };
  };

  it('the first payment ends the trial credits and gives the plan a full month, once', async () => {
    const { org, end, invoice } = await subscribe('buy', 'STARTER');
    await ledger.grant({ orgId: org, kind: 'trial', tenths: 3000, expiresAt: soon(3 * DAY), idempotencyKey: `trial:${randomUUID()}`, newPeriod: { start: new Date(), end: soon(3 * DAY), closeKinds: [] } });
    await ledger.grant({ orgId: org, kind: 'purchased', tenths: 5000, expiresAt: soon(300 * DAY), stripeObjectId: `cs_test_${randomUUID()}` });
    const first = invoice('subscription_create');
    // The webhook, the success page and a redelivery all arrive together.
    const results = await Promise.all([planCredits.forInvoice(first), planCredits.forInvoice(first), planCredits.forInvoice(first)]);
    expect(results.filter((r) => r.granted)).toEqual([{ granted: true, tenths: 5000, why: 'new_month' }]);
    expect(await planCredits.forInvoice(first)).toEqual({ granted: false, why: 'already granted for this invoice' });
    const status = await ledger.status(org);
    expect(status).toMatchObject({ balanceTenths: 10_000, periodTenths: 5000, purchasedTenths: 5000, baseTenths: 5000, periodEnd: end.toISOString() });
    expect(status.lots.map((l) => l.kind).sort()).toEqual(['monthly', 'purchased']);
    await agree(org, 10_000);
  });

  it('each renewal starts a fresh month: what was left does not carry over', async () => {
    const { org, sub, invoice } = await subscribe('renewal', 'TEAM');
    await planCredits.forInvoice(invoice('subscription_create'));
    await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(14_000) });
    await agree(org, 1000);
    // Stripe renews: the month moves on, then the invoice is paid.
    const nextEnd = soon(60 * DAY);
    await prisma.subscription.update({ where: { orgId: org }, data: { currentPeriodStart: new Date(), currentPeriodEnd: nextEnd } });
    expect(await planCredits.forInvoice(invoice('subscription_cycle'))).toEqual({ granted: true, tenths: 15_000, why: 'new_month' });
    expect(await ledger.status(org)).toMatchObject({ balanceTenths: 15_000, baseTenths: 15_000, percentLeft: 100, alertLevel: null, periodEnd: nextEnd.toISOString() });
    await agree(org, 15_000);
    expect(sub).toMatch(/^sub_test_/);
  });

  it('an upgrade gives the difference for the days that are left', async () => {
    const start = new Date(Date.now() - 15 * DAY);
    const end = new Date(Date.now() + 15 * DAY);
    const { org, invoice } = await subscribe('upgrade', 'STARTER', { currentPeriodStart: start, currentPeriodEnd: end });
    await planCredits.forInvoice(invoice('subscription_create', { issuedAt: start }));
    await ledger.charge({ orgId: org, chargeId: randomUUID(), feature: 'virtual_assistant', costMicros: costOf(4000) });
    // Paid for the upgrade: Stripe's subscription is now Team.
    await prisma.subscription.update({ where: { orgId: org }, data: { plan: 'TEAM' } });
    const upgrade = invoice('subscription_update');
    const result = await planCredits.forInvoice(upgrade);
    // (1,500 - 500) credits x half the month, rounded down to 0.1.
    expect(result).toMatchObject({ granted: true, why: 'upgrade' });
    const tenths = (result as { tenths: number }).tenths;
    expect(tenths).toBeGreaterThanOrEqual(4990);
    expect(tenths).toBeLessThanOrEqual(5000);
    expect(await planCredits.forInvoice(upgrade)).toMatchObject({ granted: false });
    expect(await ledger.status(org)).toMatchObject({ balanceTenths: 1000 + tenths, baseTenths: 5000 + tenths });
    await agree(org, 1000 + tenths);
  });

  it('gives nothing for an unpaid invoice, another subscription, a failed payment, an old month or a downgrade', async () => {
    const { org, invoice } = await subscribe('nothing', 'TEAM');
    expect(await planCredits.forInvoice(invoice('subscription_create', { status: 'open' }))).toMatchObject({ granted: false, why: 'the invoice is not paid' });
    expect(await planCredits.forInvoice(invoice('subscription_create', { stripeSubscriptionId: 'sub_someone_else' }))).toMatchObject({ granted: false, why: 'not the current subscription' });
    expect(await planCredits.forInvoice(invoice('subscription_create', { stripeSubscriptionId: null }))).toMatchObject({ granted: false });
    expect(await planCredits.forInvoice(invoice('subscription_cycle', { issuedAt: new Date(Date.now() - 40 * DAY) }))).toMatchObject({ granted: false, why: 'an invoice of an earlier month' });
    expect(await planCredits.forInvoice(invoice('manual'))).toMatchObject({ granted: false });
    await prisma.subscription.update({ where: { orgId: org }, data: { status: 'past_due' } });
    expect(await planCredits.forInvoice(invoice('subscription_cycle'))).toMatchObject({ granted: false, why: 'the subscription is past_due' });
    await agree(org, 0);
    // A month already at Team's credits: an "update" invoice (a downgrade's, or a second one) adds nothing.
    await prisma.subscription.update({ where: { orgId: org }, data: { status: 'active' } });
    await planCredits.forInvoice(invoice('subscription_create'));
    await prisma.subscription.update({ where: { orgId: org }, data: { plan: 'STARTER' } });
    expect(await planCredits.forInvoice(invoice('subscription_update'))).toMatchObject({ granted: false, why: 'no more credits than the month already has' });
    await agree(org, 15_000);
  });

  it('a paid plan unlocks an organization whose trial has ended, and losing it locks again', async () => {
    const { readOrgAccess } = await import('@/common/utils/org-access');
    const org = await office('unlock');
    await prisma.organizationTrial.create({ data: { orgId: org, startedAt: new Date(Date.now() - 31 * DAY), endsAt: new Date(Date.now() - DAY) } });
    expect((await readOrgAccess(prisma as never, org)).state).toBe('ended');
    await prisma.subscription.create({ data: { orgId: org, plan: 'STARTER', status: 'active', billingInterval: 'MONTHLY', stripeSubscriptionId: `sub_test_${randomUUID()}`, currentPeriodStart: new Date(), currentPeriodEnd: soon() } });
    expect((await readOrgAccess(prisma as never, org)).state).toBe('subscribed');
    await prisma.subscription.update({ where: { orgId: org }, data: { status: 'canceled' } });
    expect((await readOrgAccess(prisma as never, org)).state).toBe('ended');
  });
});
