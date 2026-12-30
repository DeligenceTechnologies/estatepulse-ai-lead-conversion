import { describe, expect, it } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PricingPlans } from './PricingPlans';
import { CreditsPanel, InvoiceTable, SubscriptionSummary, UsagePanel } from './BillingSettings';
import type { CreditStatus, InvoicePage, PlansResponse, SubscriptionInfo, UsageInfo } from '../../utils/billingApi';

/**
 * Rendering checks for the billing screens, as static HTML (react-dom/server):
 * what each state shows, which buttons exist and what they would do.
 */

const ALL = { MONTHLY: true };
const FEATURES = ['ai_calls_texts', 'ai_assistant'];
const CATALOG: PlansResponse = {
  currency: 'usd',
  mode: 'test',
  checkoutConfigured: true,
  features: [
    { key: 'ai_calls_texts', label: 'AI calls and texts' },
    { key: 'ai_assistant', label: 'AI assistant' },
    { key: 'priority_support', label: 'Priority support' },
  ],
  trial: { name: 'Free trial', description: '', days: 30, features: FEATURES, limits: { maxMembers: 3, monthlyCreditsTenths: 3000 } },
  plans: [
    { key: 'STARTER', name: 'Starter', description: '', recommended: false, prices: { MONTHLY: 2500 }, checkoutAvailable: ALL, features: FEATURES, limits: { maxMembers: 3, monthlyCreditsTenths: 5000 } },
    { key: 'TEAM', name: 'Team', description: '', recommended: true, prices: { MONTHLY: 7500 }, checkoutAvailable: ALL, features: FEATURES, limits: { maxMembers: 10, monthlyCreditsTenths: 15_000 } },
    { key: 'BROKERAGE', name: 'Brokerage', description: '', recommended: false, prices: { MONTHLY: 19_900 }, checkoutAvailable: { MONTHLY: false }, features: [...FEATURES, 'priority_support'], limits: { maxMembers: 25, monthlyCreditsTenths: 40_000 } },
  ],
  extraUser: { priceCents: 500, creditsTenths: 500 },
  creditPacks: [
    { id: 'pack-1', creditsTenths: 5000, priceCents: 1900, currency: 'usd', validMonths: 12 },
    { id: 'pack-2', creditsTenths: 50_000, priceCents: 16_500, currency: 'usd', validMonths: 12 },
  ],
};

const SUB: SubscriptionInfo = {
  plan: 'FREE',
  subscribedPlan: 'FREE',
  accessReason: 'free_plan',
  graceEndsAt: null,
  status: null,
  hasSubscription: false,
  hasBillingAccount: false,
  billingInterval: null,
  currentPeriodStart: null,
  currentPeriodEnd: null,
  renewsAt: null,
  trialEnd: null,
  cancelAtPeriodEnd: false,
  canceledAt: null,
  endedAt: null,
  pendingChange: null,
  checkoutPending: false,
  planName: 'Free trial',
  onTrial: true,
  extraUsers: 0,
  features: FEATURES,
  limits: { maxMembers: 3, monthlyCreditsTenths: 3000 },
  enforced: true,
  mode: 'test',
  immediateCancelAllowed: false,
  lastSyncedAt: null,
};
const TEAM_SUB: SubscriptionInfo = { ...SUB, plan: 'TEAM', subscribedPlan: 'TEAM', planName: 'Team', onTrial: false, hasSubscription: true, status: 'active', billingInterval: 'MONTHLY', limits: { maxMembers: 10, monthlyCreditsTenths: 15_000 } };

const render = (el: React.ReactElement) => renderToStaticMarkup(el);
const noop = () => undefined;
/** The button on one plan's card. */
const cardButton = (html: string, plan: string) => {
  const card = html.split(`data-plan="${plan}"`)[1].split('</section>')[0];
  return { action: /data-action="([a-z_]+)"/.exec(card)?.[1], disabled: /<button[^>]*disabled=""/.test(card), text: card };
};

describe('Pricing page', () => {
  const pricing = (over: Partial<React.ComponentProps<typeof PricingPlans>> = {}) =>
    render(<PricingPlans catalog={CATALOG} subscription={SUB} interval="MONTHLY" onIntervalChange={noop} onSelect={noop} {...over} />);

  it('shows the three plans with price, users and credits, the recommended badge and the comparison', () => {
    const html = pricing();
    for (const name of ['Starter', 'Team', 'Brokerage']) expect(html).toContain(`aria-label="${name} plan"`);
    expect(html).not.toContain('aria-label="Free plan"');
    expect(cardButton(html, 'STARTER').text).toContain('$25');
    expect(cardButton(html, 'TEAM').text).toContain('$75');
    expect(cardButton(html, 'BROKERAGE').text).toContain('$199');
    expect(cardButton(html, 'TEAM').text).toContain('1,500</strong> AI credits a month');
    expect(cardButton(html, 'TEAM').text).toContain('Recommended');
    expect(html).toContain('Feature comparison');
    expect(html).toContain('Priority support');
  });

  it('is monthly only: no yearly toggle and no yearly price', () => {
    const html = pricing();
    expect(html).not.toMatch(/Yearly|\/ year/);
    expect(html).toContain('/ month');
  });

  it('tells a new office about the free trial, and stops once it subscribes', () => {
    expect(pricing()).toContain('30-day free trial: 3 users and 300 AI credits');
    expect(pricing({ subscription: TEAM_SUB })).not.toContain('data-testid="trial-note"');
  });

  it('shows what an extra user costs and every credit pack', () => {
    const html = pricing();
    expect(html).toContain('<strong class="text-white">$5</strong> a month for each user above your plan, with 50 more AI credits a month');
    expect(html).toMatch(/500 credits .*valid 12 months.*\$19/);
    expect(html).toMatch(/5,000 credits .*\$165/);
    expect(html).toContain('Connect your own Anthropic or OpenAI key');
  });

  it('offers Subscribe to an organization on the trial, with no plan marked as theirs', () => {
    const html = pricing();
    expect(cardButton(html, 'TEAM')).toMatchObject({ action: 'checkout', disabled: false });
    expect(cardButton(html, 'STARTER')).toMatchObject({ action: 'checkout', disabled: false });
    expect(html).not.toContain('data-testid="current-plan-badge"');
  });

  it('shows the current plan and upgrade/downgrade buttons for a subscriber', () => {
    const html = pricing({ subscription: TEAM_SUB, catalog: { ...CATALOG, plans: CATALOG.plans.map((p) => ({ ...p, checkoutAvailable: ALL })) } });
    expect(cardButton(html, 'TEAM')).toMatchObject({ action: 'current', disabled: true });
    expect(cardButton(html, 'TEAM').text).toContain('Your plan');
    expect(cardButton(html, 'BROKERAGE').action).toBe('upgrade');
    expect(cardButton(html, 'STARTER').action).toBe('downgrade');
  });

  it('disables a plan the server cannot sell yet, and warns when checkout is off entirely', () => {
    expect(cardButton(pricing(), 'BROKERAGE')).toMatchObject({ action: 'unavailable', disabled: true });
    expect(pricing({ catalog: { ...CATALOG, checkoutConfigured: false } })).toContain('data-testid="checkout-not-configured"');
  });

  it('shows a spinner on the plan being bought and locks the others', () => {
    const html = pricing({ busyPlan: 'TEAM' });
    expect(cardButton(html, 'TEAM').text).toContain('aria-busy="true"');
    expect(cardButton(html, 'STARTER').disabled).toBe(true);
  });

  it('renders loading and error states', () => {
    expect(pricing({ catalog: null, loading: true })).toContain('Loading plans');
    const error = pricing({ catalog: null, error: 'Cannot reach the server.', onRetry: noop });
    expect(error).toContain('role="alert"');
    expect(error).toContain('Try again');
  });

  it('hides every buy button from a read-only viewer', () => {
    expect(pricing({ canManage: false })).not.toContain('data-action=');
  });
});

describe('Billing settings', () => {
  it('shows plan, price, extra users and dates for an active subscription', () => {
    const html = render(
      <SubscriptionSummary
        catalog={CATALOG}
        subscription={{ ...TEAM_SUB, hasBillingAccount: true, extraUsers: 2, currentPeriodStart: '2027-01-01T00:00:00Z', currentPeriodEnd: '2027-02-01T00:00:00Z', renewsAt: '2027-02-01T00:00:00Z' }}
      />,
    );
    expect(html).toContain('data-testid="current-plan">Team');
    expect(html).toContain('data-testid="subscription-status"');
    expect(html).toContain('Active');
    expect(html).toContain('$75 / month');
    expect(html).toContain('2 extra users');
    expect(html).toContain('Next billing date');
    expect(html).toContain('2027');
  });

  it('names the free trial, and "No plan" once it is over', () => {
    const trial = render(<SubscriptionSummary catalog={CATALOG} subscription={SUB} />);
    expect(trial).toContain('data-testid="current-plan">Free trial');
    expect(trial).toContain('You are on the free trial');
    const none = render(<SubscriptionSummary catalog={CATALOG} subscription={{ ...SUB, planName: 'No plan', onTrial: false }} />);
    expect(none).toContain('data-testid="current-plan">No plan');
    expect(none).toContain('Choose one to use RealtyVA');
  });

  it('shows cancellation and a scheduled downgrade', () => {
    const html = render(
      <SubscriptionSummary
        catalog={CATALOG}
        subscription={{ ...TEAM_SUB, cancelAtPeriodEnd: true, currentPeriodEnd: '2027-02-01T00:00:00Z', pendingChange: { plan: 'STARTER', interval: 'MONTHLY', effectiveAt: '2027-02-01T00:00:00Z' } }}
      />,
    );
    expect(html).toContain('Cancels at period end');
    expect(html).toContain('Ends on');
    expect(html).toContain('Changes to Starter');
  });

  it('shows paid features paused when the payment has not cleared', () => {
    const html = render(
      <SubscriptionSummary catalog={CATALOG} subscription={{ ...SUB, plan: 'FREE', subscribedPlan: 'TEAM', planName: 'No plan', onTrial: false, hasSubscription: true, status: 'incomplete', accessReason: 'incomplete' }} />,
    );
    expect(html).toContain('data-testid="current-plan">No plan');
    expect(html).toContain('Payment pending');
    expect(html).toContain('Your Team features are paused');
  });

  it('shows member usage and recommends an upgrade at the limit', () => {
    const usage: UsageInfo = {
      plan: 'STARTER',
      planName: 'Starter',
      onTrial: false,
      extraUsers: 0,
      enforced: true,
      members: { used: 3, limit: 3, atLimit: true, overLimit: false },
      features: FEATURES,
      upgradeRecommendation: { plan: 'TEAM', reason: 'Your plan allows 3 users.' },
    };
    const html = render(<UsagePanel usage={usage} catalog={CATALOG} onUpgrade={noop} />);
    expect(html).toContain('data-testid="member-usage">3 of 3');
    expect(html).toContain('data-testid="upgrade-recommendation"');
    expect(html).toContain('Team fits your team');
    expect(html).toContain('Included in Starter');
    expect(html).toContain('See plans');
  });

  const CREDITS: CreditStatus = {
    balanceTenths: 5200,
    periodTenths: 200,
    purchasedTenths: 5000,
    baseTenths: 5000,
    percentLeft: 104,
    periodStart: '2027-01-01T00:00:00Z',
    periodEnd: '2027-02-01T00:00:00Z',
    paused: false,
    enforced: true,
    alertLevel: null,
    lots: [
      { id: 'lot-1', kind: 'monthly', grantedTenths: 5000, remainingTenths: 200, expiresAt: '2027-02-01T00:00:00Z' },
      { id: 'lot-2', kind: 'purchased', grantedTenths: 5000, remainingTenths: 5000, expiresAt: '2028-01-10T00:00:00Z' },
    ],
  };

  it('shows the credits left, each lot and when it ends', () => {
    const html = render(<CreditsPanel credits={CREDITS} onBuy={noop} />);
    expect(html).toContain('data-testid="credit-balance">520<');
    expect(html).toContain('500 a month with your plan');
    expect(html).toContain('aria-valuenow="100"');
    expect(html).toContain('Plan credits');
    expect(html).toMatch(/20 of 500/);
    expect(html).toContain('Credit pack');
    expect(html).toContain('2028');
    expect(html).toContain('See credit packs');
    expect(html).not.toContain('paused');
  });

  it('warns when credits run low, and says the assistant is paused at zero', () => {
    const low = render(<CreditsPanel credits={{ ...CREDITS, balanceTenths: 450, percentLeft: 9, alertLevel: 10, lots: [] }} />);
    expect(low).toContain('Less than 10% of this month');
    expect(low).not.toContain('See credit packs');
    const out = render(<CreditsPanel credits={{ ...CREDITS, balanceTenths: 0, percentLeft: 0, alertLevel: 0, paused: true, lots: [] }} />);
    expect(out).toContain('data-testid="credit-balance">0<');
    expect(out).toContain('the assistant is paused');
    expect(out).toContain('connect your own Anthropic or OpenAI key');
  });

  it('says so while credits are only counted', () => {
    expect(render(<CreditsPanel credits={{ ...CREDITS, enforced: false }} />)).toContain('Counted only: nothing is paused yet');
  });

  it('lists invoices with amount, currency, status and both links', () => {
    const page: InvoicePage = {
      data: [
        {
          id: 'inv-1',
          stripeInvoiceId: 'in_1',
          number: 'EP-0001',
          amountDue: 7500,
          amountPaid: 7500,
          currency: 'usd',
          status: 'paid',
          invoiceUrl: 'https://invoice.stripe.com/i/1',
          invoicePdf: 'https://pay.stripe.com/invoice/1/pdf',
          periodStart: null,
          periodEnd: null,
          dueDate: null,
          paidAt: '2026-11-01T00:00:00Z',
          issuedAt: '2026-11-01T00:00:00Z',
        },
      ],
      meta: { page: 1, limit: 10, count: 1, total: 1, totalPages: 1, hasNextPage: false, hasPrevPage: false },
    };
    const html = render(<InvoiceTable page={page} loading={false} error={null} />);
    expect(html).toContain('EP-0001');
    expect(html).toContain('$75');
    expect(html).toContain('usd');
    expect(html).toContain('paid');
    expect(html).toContain('href="https://pay.stripe.com/invoice/1/pdf"');
    expect(html).toContain('href="https://invoice.stripe.com/i/1"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it('has empty, loading and error states for invoices', () => {
    expect(render(<InvoiceTable page={null} loading error={null} />)).toContain('Loading invoices');
    expect(render(<InvoiceTable page={{ data: [], meta: { page: 1, limit: 10, count: 0, total: 0, totalPages: 0, hasNextPage: false, hasPrevPage: false } }} loading={false} error={null} />)).toContain('No invoices yet');
    expect(render(<InvoiceTable page={null} loading={false} error="Forbidden" />)).toContain('role="alert"');
  });
});
