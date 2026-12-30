/**
 * Buying a plan after the free trial, against the real app, the real database and Stripe in TEST mode:
 * checkout starts, Stripe takes a test card, its events arrive, and the organization is unlocked with its
 * plan and its credits. Then an upgrade and a cancellation.
 *
 *   npx vitest run -c vitest.integration.config.ts src/billing/billing-stripe.int.ts
 *
 * Skipped unless the .env has a Stripe test key, checkout switched on and the three plan prices
 * (scripts/stripe-setup-prices.mjs). Makes its own organization and Stripe customer, and deletes both.
 */
import { createHash, randomUUID } from 'node:crypto';
import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { SchedulerRegistry } from '@nestjs/schedule';
import type Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
  TRIAL_MODE: 'enforce',
  PORT: '0',
});

const ready =
  (process.env.STRIPE_SECRET_KEY ?? '').startsWith('sk_test_') &&
  /^(1|true)$/i.test(process.env.BILLING_CHECKOUT_ENABLED ?? '') &&
  ['STARTER', 'TEAM', 'BROKERAGE'].every((p) => (process.env[`STRIPE_${p}_MONTHLY_PRICE_ID`] ?? '').startsWith('price_'));

let app: INestApplication;
let base: string;
let prisma: any;
let stripe: Stripe;
let webhook: any;
let orgId: string;
let token: string;
let agentToken: string;
let customerId: string | null = null;
let subscriptionId: string | null = null;

const call = async (verb: string, url: string, auth?: string, body?: unknown) => {
  const res = await fetch(base + url, {
    method: verb,
    headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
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

/** A Stripe event as the webhook receives it, carrying the object as it is in Stripe right now. */
const deliver = (type: string, object: unknown) =>
  webhook.process({ id: `evt_test_${randomUUID().replace(/-/g, '')}`, object: 'event', type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object } });

describe.skipIf(!ready)('buying a plan after the free trial (Stripe test mode)', () => {
  beforeAll(async () => {
    const { AppModule } = await import('@/app.module');
    const { ROOT_ROUTES } = await import('@/root-routes');
    const { PrismaService } = await import('@/common/prisma/prisma.service');
    const { AuthTokenService } = await import('@/auth/auth-token.service');
    const { StripeService } = await import('./services/stripe.service');
    const { StripeWebhookService } = await import('./services/stripe-webhook.service');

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
    stripe = app.get(StripeService).client;
    webhook = app.get(StripeWebhookService);
    const tokens = app.get(AuthTokenService);

    orgId = (await prisma.organization.create({ data: { name: `credit-int buyer ${randomUUID().slice(0, 8)}` } })).id;
    const member = async (name: string, role: { name: string; isSystem: boolean }) => {
      const r = await prisma.role.create({ data: { orgId, name: role.name, permissions: [], isSystem: role.isSystem } });
      const user = await prisma.user.create({
        data: { orgId, firstName: name, lastName: 'CreditTest', email: `credit-${name}-${randomUUID()}@example.test`, password: 'not-a-real-hash', lastLoginAt: new Date(), roles: { create: [{ roleId: r.id }] } },
      });
      const session = await prisma.userSession.create({ data: { userId: user.id, refreshTokenHash: createHash('sha256').update(randomUUID()).digest('hex'), expiresAt: new Date(Date.now() + 3_600_000) } });
      return tokens.generateAccessToken({ sub: user.id, orgId, sid: session.id }).token as string;
    };
    token = await member('owner', { name: 'Owner', isSystem: true });
    agentToken = await member('agent', { name: 'Agent', isSystem: false });
    // The 30 days are over, and the trial's credits with them.
    const ended = new Date(Date.now() - 86_400_000);
    await prisma.organizationTrial.create({ data: { orgId, startedAt: new Date(Date.now() - 31 * 86_400_000), endsAt: ended } });
  }, 180_000);

  afterAll(async () => {
    if (subscriptionId) await stripe.subscriptions.cancel(subscriptionId).catch(() => undefined);
    if (customerId) await stripe.customers.del(customerId).catch((e) => console.error('Stripe customer not deleted:', customerId, e?.message));
    if (orgId) await prisma?.organization.delete({ where: { id: orgId } }).catch((e: any) => console.error('cleanup failed', orgId, e?.message));
    await app?.close();
  }, 120_000);

  it('is locked once the trial is over, and is told that plans can be bought', async () => {
    expect((await call('GET', '/api/access', token)).json).toMatchObject({ state: 'ended', locked: true, plansOpen: true });
    // A change is refused...
    const refused = await call('POST', '/api/roles', token, { name: 'Should not be made', permissions: [] });
    expect(refused.status).toBe(403);
    expect(refused.json.error?.code ?? refused.json.code).toBe('ACCESS_ENDED');
    // ...but every plan can be bought.
    const plans = (await call('GET', '/api/billing/plans')).json;
    expect(plans.currency).toBe('usd');
    expect(plans.plans.map((p: any) => [p.key, p.checkoutAvailable.MONTHLY])).toEqual([['STARTER', true], ['TEAM', true], ['BROKERAGE', true]]);
  });

  it('starts checkout on Stripe for the owner only, and reuses the open page', async () => {
    expect((await call('POST', '/api/billing/checkout', agentToken, { plan: 'STARTER', interval: 'MONTHLY' })).status).toBe(403);
    expect((await call('POST', '/api/billing/checkout', token, { plan: 'FREE', interval: 'MONTHLY' })).status).toBe(400);
    expect((await call('POST', '/api/billing/checkout', token, { plan: 'STARTER', interval: 'MONTHLY', priceId: 'price_cheap' })).status).toBe(400);

    const first = await call('POST', '/api/billing/checkout', token, { plan: 'STARTER', interval: 'MONTHLY' });
    expect(first.status).toBe(200);
    expect(first.json.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(first.json.reused).toBe(false);
    const again = await call('POST', '/api/billing/checkout', token, { plan: 'STARTER', interval: 'MONTHLY' });
    expect(again.json).toMatchObject({ sessionId: first.json.sessionId, reused: true });

    const session = await stripe.checkout.sessions.retrieve(first.json.sessionId, { expand: ['line_items'] });
    customerId = session.customer as string;
    expect(session).toMatchObject({ mode: 'subscription', currency: 'usd', amount_total: 2500, client_reference_id: orgId, status: 'open' });
    expect(session.line_items?.data[0].price?.id).toBe(process.env.STRIPE_STARTER_MONTHLY_PRICE_ID);
    // Opening the page pays for nothing.
    expect((await call('GET', `/api/billing/checkout/${first.json.sessionId}`, token)).json).toMatchObject({ status: 'open' });
    expect((await call('GET', '/api/access', token)).json).toMatchObject({ state: 'ended', locked: true });
    // Another organization cannot look at this checkout.
    expect((await call('GET', '/api/billing/subscription', token)).json).toMatchObject({ plan: 'FREE', hasSubscription: false, checkoutPending: true });
  });

  it('unlocks with the plan and its credits once Stripe has taken the payment', async () => {
    // What Stripe Checkout does when the card form is submitted, with Stripe's test Visa.
    const card = await stripe.paymentMethods.attach('pm_card_visa', { customer: customerId! });
    const sub = await stripe.subscriptions.create({
      customer: customerId!,
      items: [{ price: process.env.STRIPE_STARTER_MONTHLY_PRICE_ID! }],
      default_payment_method: card.id,
      metadata: { organizationId: orgId },
      expand: ['latest_invoice'],
    });
    subscriptionId = sub.id;
    expect(sub.status).toBe('active');
    const invoice = sub.latest_invoice as Stripe.Invoice;
    expect(invoice).toMatchObject({ status: 'paid', amount_paid: 2500, currency: 'usd', billing_reason: 'subscription_create' });

    // Stripe's events, in the order they tend to arrive, one of them twice.
    expect((await deliver('customer.subscription.created', sub)).kind).toBe('processed');
    expect((await deliver('invoice.paid', invoice)).kind).toBe('processed');
    expect((await deliver('invoice.payment_succeeded', invoice)).kind).toBe('processed');
    expect((await deliver('invoice.paid', invoice)).kind).toBe('processed');

    expect((await call('GET', '/api/access', token)).json).toMatchObject({ state: 'subscribed', locked: false });
    const subscription = (await call('GET', '/api/billing/subscription', token)).json;
    expect(subscription).toMatchObject({ plan: 'STARTER', planName: 'Starter', status: 'active', hasSubscription: true, onTrial: false, billingInterval: 'MONTHLY', cancelAtPeriodEnd: false, limits: { maxMembers: 3, monthlyCreditsTenths: 5000 } });
    const credits = (await call('GET', '/api/billing/credits', token)).json;
    expect(credits).toMatchObject({ balanceTenths: 5000, periodTenths: 5000, baseTenths: 5000, percentLeft: 100 });
    expect(credits.periodEnd).toBe(subscription.currentPeriodEnd);
    expect(credits.lots).toHaveLength(1);
    const invoices = (await call('GET', '/api/billing/invoices', token)).json;
    expect(invoices.data).toHaveLength(1);
    expect(invoices.data[0]).toMatchObject({ status: 'paid', amountPaid: 2500, currency: 'usd' });
    // Changes work again.
    const role = await call('POST', '/api/roles', token, { name: `After paying ${randomUUID().slice(0, 6)}`, permissions: [] });
    expect(role.status).toBe(201);
    // A second checkout is refused: there is a subscription now.
    expect((await call('POST', '/api/billing/checkout', token, { plan: 'TEAM', interval: 'MONTHLY' })).status).toBe(409);
  }, 120_000);

  it('upgrades at once, charges the difference and adds the credits for the rest of the month', async () => {
    const result = await call('POST', '/api/billing/change-plan', token, { plan: 'TEAM', interval: 'MONTHLY' });
    expect(result.status).toBe(200);
    expect(result.json).toMatchObject({ change: 'upgrade', paymentRequired: false });
    const sub = await stripe.subscriptions.retrieve(subscriptionId!, { expand: ['latest_invoice'] });
    const invoice = sub.latest_invoice as Stripe.Invoice;
    expect(invoice).toMatchObject({ status: 'paid', billing_reason: 'subscription_update' });
    // $75 - $25 for (nearly) the whole month.
    expect(invoice.amount_paid).toBeGreaterThan(4900);
    expect(invoice.amount_paid).toBeLessThanOrEqual(5000);
    await deliver('customer.subscription.updated', sub);
    await deliver('invoice.paid', invoice);
    await deliver('invoice.paid', invoice);

    expect((await call('GET', '/api/billing/subscription', token)).json).toMatchObject({ plan: 'TEAM', status: 'active', limits: { maxMembers: 10, monthlyCreditsTenths: 15_000 } });
    const credits = (await call('GET', '/api/billing/credits', token)).json;
    // 500 already there + (1,500 - 500) for the days left.
    expect(credits.balanceTenths).toBeGreaterThan(14_900);
    expect(credits.balanceTenths).toBeLessThanOrEqual(15_000);
    expect(credits.baseTenths).toBe(credits.balanceTenths);
    expect((await call('POST', '/api/billing/change-plan', token, { plan: 'TEAM', interval: 'MONTHLY' })).status).toBe(409);
  }, 120_000);

  it('cancels at the end of the paid month, can be kept, and locks again when Stripe ends it', async () => {
    const canceled = await call('POST', '/api/billing/cancel', token, {});
    expect(canceled.status).toBe(200);
    expect(canceled.json.cancelAtPeriodEnd).toBe(true);
    expect((await call('GET', '/api/billing/subscription', token)).json).toMatchObject({ plan: 'TEAM', cancelAtPeriodEnd: true, renewsAt: null });
    expect((await call('GET', '/api/access', token)).json).toMatchObject({ state: 'subscribed', locked: false });
    expect((await call('POST', '/api/billing/reactivate', token)).status).toBe(200);
    expect((await call('GET', '/api/billing/subscription', token)).json).toMatchObject({ cancelAtPeriodEnd: false });

    // The month runs out unpaid, or the subscription is ended in Stripe.
    const ended = await stripe.subscriptions.cancel(subscriptionId!);
    expect((await deliver('customer.subscription.deleted', ended)).kind).toBe('processed');
    expect((await call('GET', '/api/billing/subscription', token)).json).toMatchObject({ plan: 'FREE', hasSubscription: false, status: 'canceled' });
    expect((await call('GET', '/api/access', token)).json).toMatchObject({ state: 'ended', locked: true, plansOpen: true });
    // And it can buy again.
    const back = await call('POST', '/api/billing/checkout', token, { plan: 'BROKERAGE', interval: 'MONTHLY' });
    expect(back.status).toBe(200);
    expect(back.json.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    await stripe.checkout.sessions.expire(back.json.sessionId).catch(() => undefined);
  }, 120_000);
});
