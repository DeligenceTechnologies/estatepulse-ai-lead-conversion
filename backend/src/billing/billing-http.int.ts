/**
 * Pricing and credits over HTTP, against the real app and database: the public catalog, the admin console's
 * pricing routes, an organization's credits, the trial's credits, and who may call what.
 *
 *   npx vitest run -c vitest.integration.config.ts src/billing/billing-http.int.ts
 *
 * Makes its own organizations (named "credit-int …") and deletes them; every catalog row it changes is put back.
 */
import { createHash, randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// Before the app is imported: no queue workers, no scheduled jobs, its own queue prefix.
Object.assign(process.env, {
  EMAIL_WORKER_ENABLED: 'false',
  CALL_WORKER_ENABLED: 'false',
  INTEGRATION_WORKER_ENABLED: 'false',
  SLACK_WORKER_ENABLED: 'false',
  DAILY_SUMMARY_ENABLED: 'false',
  BILLING_RECONCILE_ENABLED: '0',
  CREDIT_JOBS_ENABLED: '0',
  OUTREACH_SCHEDULING_ENABLED: '0',
  QUEUE_PREFIX: 'realtyva_permtest',
  PORT: '0',
});

let app: INestApplication;
let base: string;
let prisma: any;
const orgs: string[] = [];
const tok: Record<string, string> = {};
const ids: Record<string, string> = {};
/** Catalog rows as they were, put back at the end whatever happens. */
const restore: (() => Promise<unknown>)[] = [];

const call = async (verb: string, url: string, token?: string, body?: unknown) => {
  const res = await fetch(base + url, {
    method: verb,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
};

beforeAll(async () => {
  const { AppModule } = await import('@/app.module');
  const { ROOT_ROUTES } = await import('@/root-routes');
  const { PrismaService } = await import('@/common/prisma/prisma.service');
  const { AuthTokenService } = await import('@/auth/auth-token.service');

  app = await NestFactory.create(AppModule, { rawBody: true, logger: ['error', 'warn'] });
  app.setGlobalPrefix('/api', { exclude: ROOT_ROUTES as unknown as string[] });
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  await app.init();
  const registry = app.get(SchedulerRegistry, { strict: false });
  for (const [, job] of registry.getCronJobs()) job.stop();
  for (const name of registry.getIntervals()) registry.deleteInterval(name);
  for (const name of registry.getTimeouts()) registry.deleteTimeout(name);
  await app.listen(0, '127.0.0.1');
  base = (await app.getUrl()).replace('[::1]', '127.0.0.1');

  prisma = app.get(PrismaService);
  const tokens = app.get(AuthTokenService);
  const office = async (label: string) => {
    const org = await prisma.organization.create({ data: { name: `credit-int ${label} ${randomUUID().slice(0, 8)}` } });
    orgs.push(org.id);
    return org.id as string;
  };
  const member = async (key: string, orgId: string, role: { name: string; permissions: string[]; isSystem?: boolean }) => {
    const r = await prisma.role.create({ data: { orgId, name: role.name, permissions: role.permissions, isSystem: role.isSystem ?? false } });
    const user = await prisma.user.create({
      data: { orgId, firstName: key, lastName: 'CreditTest', email: `credit-${key}-${randomUUID()}@example.test`, password: 'not-a-real-hash', lastLoginAt: new Date(), roles: { create: [{ roleId: r.id }] } },
    });
    const session = await prisma.userSession.create({
      data: { userId: user.id, refreshTokenHash: createHash('sha256').update(randomUUID()).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) },
    });
    ids[key] = user.id;
    tok[key] = tokens.generateAccessToken({ sub: user.id, orgId, sid: session.id }).token;
  };
  ids.customer = await office('customer');
  ids.other = await office('other');
  ids.staffOrg = await office('staff');
  await member('owner', ids.customer, { name: 'Owner', permissions: [], isSystem: true });
  await member('agent', ids.customer, { name: 'Agent', permissions: [] });
  await member('otherOwner', ids.other, { name: 'Owner', permissions: [], isSystem: true });
  await member('staff', ids.staffOrg, { name: 'Admin', permissions: ['platform.admin'] });
}, 180_000);

afterAll(async () => {
  for (const put of restore.reverse()) await put().catch((e: any) => console.error('catalog not restored:', e?.message));
  for (const id of orgs) await prisma?.organization.delete({ where: { id } }).catch((e: any) => console.error('cleanup failed', id, e?.message));
  await app?.close();
}, 120_000);

describe('the public catalog', () => {
  it('lists the three plans, the trial and the credit packs, in US dollars, with nothing of Stripe in it', async () => {
    const { status, json } = await call('GET', '/api/billing/plans');
    expect(status).toBe(200);
    expect(json.currency).toBe('usd');
    expect(json.plans.map((p: any) => [p.key, p.prices.MONTHLY, p.limits.maxMembers, p.limits.monthlyCreditsTenths])).toEqual([
      ['STARTER', 2500, 3, 5000],
      ['TEAM', 7500, 10, 15_000],
      ['BROKERAGE', 19_900, 25, 40_000],
    ]);
    expect(json.plans.every((p: any) => !('YEARLY' in p.prices))).toBe(true);
    expect(json.trial).toMatchObject({ days: 30, limits: { maxMembers: 3, monthlyCreditsTenths: 3000 } });
    expect(json.extraUser).toEqual({ priceCents: 500, creditsTenths: 500 });
    expect(json.creditPacks.map((p: any) => [p.creditsTenths, p.priceCents, p.validMonths])).toEqual([
      [5000, 1900, 12],
      [10_000, 3700, 12],
      [15_000, 5400, 12],
      [20_000, 6900, 12],
      [50_000, 16_500, 12],
    ]);
    expect(JSON.stringify(json)).not.toMatch(/price_|stripePriceId/);
  });

  it('refuses a yearly plan and the old plan names', async () => {
    const yearly = await call('POST', '/api/billing/checkout', tok.owner, { plan: 'STARTER', interval: 'YEARLY' });
    const old = await call('POST', '/api/billing/checkout', tok.owner, { plan: 'PROFESSIONAL', interval: 'MONTHLY' });
    expect([yearly.status, old.status]).toEqual([400, 400]);
  });
});

describe('who may do what', () => {
  it('keeps the pricing routes for RealtyVA staff', async () => {
    const attempts: [string, string, unknown?][] = [
      ['GET', '/api/admin/billing/pricing'],
      ['PATCH', '/api/admin/billing/plans/starter', { priceCents: 1 }],
      ['POST', '/api/admin/billing/packs', { creditsTenths: 10, priceCents: 1 }],
      ['PATCH', '/api/admin/billing/settings', { creditsEnforced: true }],
      ['GET', '/api/admin/billing/margin'],
      ['GET', `/api/admin/billing/organizations/${ids.customer}/credits`],
      ['POST', `/api/admin/billing/organizations/${ids.customer}/credits/grant`, { creditsTenths: 100_000, validDays: 30, reason: 'free credits please', requestId: randomUUID() }],
    ];
    for (const [verb, url, body] of attempts) {
      expect([verb, url, (await call(verb, url, undefined, body)).status]).toEqual([verb, url, 401]);
      expect([verb, url, (await call(verb, url, tok.owner, body)).status]).toEqual([verb, url, 403]);
      expect([verb, url, (await call(verb, url, tok.agent, body)).status]).toEqual([verb, url, 403]);
    }
    expect(await prisma.creditLot.count({ where: { orgId: ids.customer } })).toBe(0);
  });

  it('shows an organization its own credits only to members who may see billing', async () => {
    expect((await call('GET', '/api/billing/credits')).status).toBe(401);
    expect((await call('GET', '/api/billing/credits', tok.agent)).status).toBe(403);
    const mine = await call('GET', '/api/billing/credits', tok.owner);
    expect(mine.status).toBe(200);
    expect(mine.json).toMatchObject({ balanceTenths: 0, enforced: false, paused: false, lots: [] });
  });
});

describe('pricing in the admin console', () => {
  it('a price or a limit changed by staff shows in the app at once, and is audited', async () => {
    const before = await prisma.billingPlan.findUnique({ where: { key: 'starter' } });
    restore.push(() => prisma.billingPlan.update({ where: { key: 'starter' }, data: { priceCents: before.priceCents, usersIncluded: before.usersIncluded, creditsTenths: before.creditsTenths, stripePriceId: before.stripePriceId, updatedBy: before.updatedBy } }));
    const saved = await call('PATCH', '/api/admin/billing/plans/starter', tok.staff, { priceCents: 2900, usersIncluded: 4, creditsTenths: 6000 });
    expect(saved.status).toBe(200);
    const shown = (await call('GET', '/api/billing/plans')).json.plans.find((p: any) => p.key === 'STARTER');
    expect([shown.prices.MONTHLY, shown.limits.maxMembers, shown.limits.monthlyCreditsTenths]).toEqual([2900, 4, 6000]);
    const audit = await prisma.auditLog.findFirst({ where: { action: 'billing.plan_updated', actorId: ids.staff }, orderBy: { createdAt: 'desc' } });
    expect(audit?.payload).toMatchObject({ plan: 'starter', changes: { priceCents: { from: before.priceCents, to: 2900 } } });
    // Saving the same again changes nothing and writes no audit entry.
    const count = await prisma.auditLog.count({ where: { action: 'billing.plan_updated', actorId: ids.staff } });
    await call('PATCH', '/api/admin/billing/plans/starter', tok.staff, { priceCents: 2900 });
    expect(await prisma.auditLog.count({ where: { action: 'billing.plan_updated', actorId: ids.staff } })).toBe(count);
    const back = await call('PATCH', '/api/admin/billing/plans/starter', tok.staff, { priceCents: before.priceCents, usersIncluded: before.usersIncluded, creditsTenths: before.creditsTenths });
    expect(back.status).toBe(200);
    expect((await call('GET', '/api/billing/plans')).json.plans.find((p: any) => p.key === 'STARTER').prices.MONTHLY).toBe(before.priceCents);
  });

  it('refuses a plan or settings that make no sense', async () => {
    const bad: [string, string, unknown][] = [
      ['PATCH', '/api/admin/billing/plans/starter', { priceCents: -1 }],
      ['PATCH', '/api/admin/billing/plans/starter', { priceCents: 25.5 }],
      ['PATCH', '/api/admin/billing/plans/starter', { priceCents: 0 }],
      ['PATCH', '/api/admin/billing/plans/starter', { usersIncluded: 0 }],
      ['PATCH', '/api/admin/billing/plans/starter', { creditsTenths: -10 }],
      ['PATCH', '/api/admin/billing/plans/starter', { features: ['teleportation'] }],
      ['PATCH', '/api/admin/billing/plans/starter', { stripePriceId: 'price_mine' }],
      ['PATCH', '/api/admin/billing/plans/starter', { key: 'gold' }],
      ['PATCH', '/api/admin/billing/plans/trial', { priceCents: 500 }],
      ['PATCH', '/api/admin/billing/plans/trial', { active: false }],
      ['PATCH', '/api/admin/billing/settings', { creditValueMicros: 0 }],
      ['PATCH', '/api/admin/billing/settings', { roundingStepTenths: 0 }],
      ['PATCH', '/api/admin/billing/settings', { reminderLevels: [40, 40] }],
      ['PATCH', '/api/admin/billing/settings', { reminderLevels: [100] }],
      ['PATCH', '/api/admin/billing/settings', { reminderLevels: [0] }],
      ['PATCH', '/api/admin/billing/settings', { assistantPausePercent: 100 }],
      ['PATCH', '/api/admin/billing/settings', { trialDays: 0 }],
      ['PATCH', '/api/admin/billing/settings', { creditsEnforced: 'yes' }],
      ['POST', '/api/admin/billing/packs', { creditsTenths: 0, priceCents: 100 }],
      ['POST', '/api/admin/billing/packs', { creditsTenths: 100, priceCents: 0 }],
      ['POST', '/api/admin/billing/packs', { creditsTenths: 100 }],
    ];
    for (const [verb, url, body] of bad) expect([url, JSON.stringify(body), (await call(verb, url, tok.staff, body)).status]).toEqual([url, JSON.stringify(body), 400]);
    expect((await call('PATCH', '/api/admin/billing/plans/gold', tok.staff, { priceCents: 100 })).status).toBe(404);
    expect((await call('PATCH', `/api/admin/billing/packs/${randomUUID()}`, tok.staff, { priceCents: 100 })).status).toBe(404);
    expect((await call('PATCH', '/api/admin/billing/packs/not-an-id', tok.staff, { priceCents: 100 })).status).toBe(400);
  });

  it('adds, changes and removes a credit pack', async () => {
    const added = await call('POST', '/api/admin/billing/packs', tok.staff, { creditsTenths: 77_770, priceCents: 22_200, validMonths: 6, sortOrder: 99 });
    expect(added.status).toBe(201);
    const pack = added.json.packs.find((p: any) => p.creditsTenths === 77_770);
    restore.push(() => prisma.creditPack.deleteMany({ where: { id: pack.id } }));
    expect((await call('GET', '/api/billing/plans')).json.creditPacks.some((p: any) => p.id === pack.id && p.priceCents === 22_200 && p.validMonths === 6)).toBe(true);
    // Off sale: staff still see it, customers do not.
    const off = await call('PATCH', `/api/admin/billing/packs/${pack.id}`, tok.staff, { active: false, priceCents: 21_000 });
    expect(off.json.packs.find((p: any) => p.id === pack.id)).toMatchObject({ active: false, priceCents: 21_000 });
    expect((await call('GET', '/api/billing/plans')).json.creditPacks.some((p: any) => p.id === pack.id)).toBe(false);
    expect((await call('DELETE', `/api/admin/billing/packs/${pack.id}`, tok.staff)).status).toBe(200);
    expect(await prisma.creditPack.findUnique({ where: { id: pack.id } })).toBeNull();
  });

  it('keeps a pack that was bought', async () => {
    const added = await call('POST', '/api/admin/billing/packs', tok.staff, { creditsTenths: 66_660, priceCents: 100, sortOrder: 98 });
    const pack = added.json.packs.find((p: any) => p.creditsTenths === 66_660);
    restore.push(() => prisma.creditPack.deleteMany({ where: { id: pack.id } }));
    const { CreditLedgerService } = await import('./credits/credit-ledger.service');
    await app.get(CreditLedgerService).grant({ orgId: ids.other, kind: 'purchased', tenths: 66_660, expiresAt: new Date(Date.now() + 86_400_000), creditPackId: pack.id, stripeObjectId: `cs_test_${randomUUID()}` });
    expect((await call('DELETE', `/api/admin/billing/packs/${pack.id}`, tok.staff)).status).toBe(409);
    expect(await prisma.creditPack.findUnique({ where: { id: pack.id } })).not.toBeNull();
  });

  it('changes the reminder levels, sorted, and puts them back', async () => {
    const before = await prisma.billingSettings.findUnique({ where: { id: 1 } });
    restore.push(() => prisma.billingSettings.update({ where: { id: 1 }, data: { reminderLevels: before.reminderLevels, updatedBy: before.updatedBy } }));
    const saved = await call('PATCH', '/api/admin/billing/settings', tok.staff, { reminderLevels: [15, 50, 30] });
    expect(saved.status).toBe(200);
    expect(saved.json.settings.reminderLevels).toEqual([50, 30, 15]);
    expect(saved.json.settings.creditsEnforced).toBe(false);
    const back = await call('PATCH', '/api/admin/billing/settings', tok.staff, { reminderLevels: before.reminderLevels });
    expect(back.json.settings.reminderLevels).toEqual(before.reminderLevels);
  });
});

describe("an organization's credits, from the admin console", () => {
  it('grants once per press, shows the ledger, and takes credits back', async () => {
    const url = `/api/admin/billing/organizations/${ids.customer}/credits`;
    const requestId = randomUUID();
    const body = { creditsTenths: 3000, validDays: 30, reason: 'Goodwill after an outage', requestId };
    const [first, second] = await Promise.all([call('POST', `${url}/grant`, tok.staff, body), call('POST', `${url}/grant`, tok.staff, body)]);
    expect([first.status, second.status]).toEqual([200, 200]);
    expect([first.json.granted, second.json.granted].sort()).toEqual([false, true]);
    const seen = await call('GET', url, tok.staff);
    expect(seen.json).toMatchObject({ balanceTenths: 3000, purchasedTenths: 3000, periodTenths: 0 });
    expect(seen.json.ledger.rows).toHaveLength(1);
    expect(seen.json.ledger.rows[0]).toMatchObject({ kind: 'grant', amountTenths: 3000, balanceAfterTenths: 3000, actorType: 'staff', actorId: ids.staff, reason: 'Goodwill after an outage', lotKind: 'staff_grant' });
    // The owner sees the same balance in the app.
    expect((await call('GET', '/api/billing/credits', tok.owner)).json).toMatchObject({ balanceTenths: 3000 });
    // Another office sees nothing of it.
    expect((await call('GET', '/api/billing/credits', tok.otherOwner)).json.lots.some((l: any) => l.id === seen.json.lots[0].id)).toBe(false);

    const lotId = seen.json.lots[0].id;
    const removeId = randomUUID();
    const remove = { lotId, creditsTenths: 5000, reason: 'Granted by mistake', requestId: removeId, kind: 'adjustment' };
    const removed = await call('POST', `${url}/remove`, tok.staff, remove);
    // Never more than the lot holds.
    expect(removed.json).toMatchObject({ removedTenths: 3000, balanceTenths: 0 });
    expect((await call('POST', `${url}/remove`, tok.staff, remove)).json.balanceTenths).toBe(0);
    expect(await prisma.creditTransaction.count({ where: { orgId: ids.customer } })).toBe(2);
    const audits = await prisma.auditLog.findMany({ where: { orgId: ids.customer, action: { startsWith: 'billing.credits_' } } });
    expect(audits.map((a: any) => a.action).sort()).toEqual(['billing.credits_adjusted', 'billing.credits_granted']);
  });

  it('refuses a lot of another organization, a bad request, RealtyVA\'s own organization and one that does not exist', async () => {
    const otherLot = await prisma.creditLot.findFirst({ where: { orgId: ids.other } });
    const url = `/api/admin/billing/organizations/${ids.customer}/credits`;
    expect((await call('POST', `${url}/remove`, tok.staff, { lotId: otherLot.id, creditsTenths: 10, reason: 'wrong office', requestId: randomUUID(), kind: 'refund' })).status).toBe(404);
    expect((await prisma.creditLot.findUnique({ where: { id: otherLot.id } })).remainingTenths).toBe(otherLot.remainingTenths);
    const bad = [
      { creditsTenths: 0, validDays: 30, reason: 'nothing', requestId: randomUUID() },
      { creditsTenths: 100, validDays: 0, reason: 'no time', requestId: randomUUID() },
      { creditsTenths: 100, validDays: 30, reason: '', requestId: randomUUID() },
      { creditsTenths: 100, validDays: 30, reason: 'no id' },
      { creditsTenths: 10.5, validDays: 30, reason: 'half', requestId: randomUUID() },
    ];
    for (const body of bad) expect([JSON.stringify(body), (await call('POST', `${url}/grant`, tok.staff, body)).status]).toEqual([JSON.stringify(body), 400]);
    const ok = { creditsTenths: 100, validDays: 30, reason: 'for nobody', requestId: randomUUID() };
    expect((await call('POST', `/api/admin/billing/organizations/${ids.staffOrg}/credits/grant`, tok.staff, ok)).status).toBe(404);
    expect((await call('POST', `/api/admin/billing/organizations/${randomUUID()}/credits/grant`, tok.staff, ok)).status).toBe(404);
    expect((await call('GET', '/api/admin/billing/organizations/not-an-id/credits', tok.staff)).status).toBe(400);
  });

  it('reports credits against real cost', async () => {
    const { CreditLedgerService } = await import('./credits/credit-ledger.service');
    await app.get(CreditLedgerService).charge({ orgId: ids.customer, chargeId: randomUUID(), userId: ids.owner, feature: 'virtual_assistant', costMicros: 44_000 });
    const { status, json } = await call('GET', '/api/admin/billing/margin?days=7', tok.staff);
    expect(status).toBe(200);
    const mine = json.byOrganization.find((o: any) => o.orgId === ids.customer);
    expect(mine).toMatchObject({ messages: 1, costMicros: 44_000, creditsTenths: 18 });
    expect(json.totals.messages).toBeGreaterThanOrEqual(1);
    expect(json.byOrganization.some((o: any) => o.orgId === ids.staffOrg)).toBe(false);
    expect((await call('GET', '/api/admin/billing/margin?days=3', tok.staff)).status).toBe(400);
  });
});

describe('the free trial', () => {
  it('gives its credits once, ending with the trial, and its limits apply', async () => {
    const { TrialService } = await import('@/trial/trial.service');
    const trials = app.get(TrialService);
    const orgId = (await prisma.organization.create({ data: { name: `credit-int trial ${randomUUID().slice(0, 8)}` } })).id;
    orgs.push(orgId);
    const role = await prisma.role.create({ data: { orgId, name: 'Owner', permissions: [], isSystem: true } });
    const user = await prisma.user.create({ data: { orgId, firstName: 'Trial', lastName: 'Owner', email: `credit-trial-${randomUUID()}@example.test`, password: 'x', lastLoginAt: new Date(), roles: { create: [{ roleId: role.id }] } } });
    await Promise.all([trials.start(orgId), trials.start(orgId), trials.start(orgId)]);
    await trials.grantCredits(orgId);
    const trial = await prisma.organizationTrial.findUnique({ where: { orgId } });
    expect(trial?.creditsGrantedAt).not.toBeNull();
    const lots = await prisma.creditLot.findMany({ where: { orgId } });
    expect(lots).toHaveLength(1);
    expect(lots[0]).toMatchObject({ kind: 'trial', grantedTenths: 3000, remainingTenths: 3000 });
    expect(lots[0].expiresAt.getTime()).toBe(trial.endsAt.getTime());

    const session = await prisma.userSession.create({ data: { userId: user.id, refreshTokenHash: createHash('sha256').update(randomUUID()).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) } });
    const { AuthTokenService } = await import('@/auth/auth-token.service');
    const token = app.get(AuthTokenService).generateAccessToken({ sub: user.id, orgId, sid: session.id }).token;
    const credits = (await call('GET', '/api/billing/credits', token)).json;
    expect(credits).toMatchObject({ balanceTenths: 3000, periodTenths: 3000, purchasedTenths: 0, baseTenths: 3000, percentLeft: 100 });
    const usage = (await call('GET', '/api/billing/usage', token)).json;
    expect(usage).toMatchObject({ onTrial: true, planName: 'Free trial', members: { used: 1, limit: 3 } });
    const sub = (await call('GET', '/api/billing/subscription', token)).json;
    expect(sub).toMatchObject({ onTrial: true, limits: { maxMembers: 3, monthlyCreditsTenths: 3000 } });
    expect(sub.features).toContain('ai_assistant');
  });
});
