import { describe, expect, it, vi } from 'vitest';
import { ApiError, messageFor } from '../lib/api';
import {
  confirmedPaid,
  creditLotLabel,
  formatCredits,
  formatMoney,
  isPlanRestriction,
  planAction,
  pollUntil,
  startCheckout,
  statusMeta,
  type SubscriptionInfo,
} from './billingApi';

const available = { MONTHLY: true };
const sub = (over: Partial<SubscriptionInfo> = {}) =>
  ({ plan: 'FREE', hasSubscription: false, billingInterval: null, cancelAtPeriodEnd: false, status: null, accessReason: 'free_plan', graceEndsAt: null, ...over }) as SubscriptionInfo;

describe('formatMoney', () => {
  it('shows cents as dollars, with no decimals for whole dollars', () => {
    expect(formatMoney(2500, 'usd')).toBe('$25');
    expect(formatMoney(19_900, 'usd')).toBe('$199');
    expect(formatMoney(16_500, 'USD')).toBe('$165');
    expect(formatMoney(0, 'usd')).toBe('$0');
    expect(formatMoney(1995, 'usd')).toBe('$19.95');
  });
});

describe('formatCredits', () => {
  it('shows tenths of a credit as credits', () => {
    expect(formatCredits(5000)).toBe('500');
    expect(formatCredits(40_000)).toBe('4,000');
    expect(formatCredits(18)).toBe('1.8');
    expect(formatCredits(0)).toBe('0');
  });

  it('names where credits came from', () => {
    expect(creditLotLabel('monthly')).toBe('Plan credits');
    expect(creditLotLabel('trial')).toBe('Free trial credits');
    expect(creditLotLabel('purchased')).toBe('Credit pack');
    expect(creditLotLabel('staff_grant')).toBe('Added by RealtyVA');
  });
});

describe('planAction (what a plan card’s button does)', () => {
  it('subscribes through checkout when there is no subscription', () => {
    expect(planAction({ key: 'TEAM', checkoutAvailable: available }, 'MONTHLY', sub())).toEqual({ kind: 'checkout', label: 'Subscribe' });
    expect(planAction({ key: 'STARTER', checkoutAvailable: available }, 'MONTHLY', null).kind).toBe('checkout');
  });

  it('marks the current plan, and upgrades or downgrades from it', () => {
    const team = sub({ plan: 'TEAM', hasSubscription: true, billingInterval: 'MONTHLY', status: 'active' });
    expect(planAction({ key: 'TEAM', checkoutAvailable: available }, 'MONTHLY', team).kind).toBe('current');
    expect(planAction({ key: 'BROKERAGE', checkoutAvailable: available }, 'MONTHLY', team).kind).toBe('upgrade');
    expect(planAction({ key: 'STARTER', checkoutAvailable: available }, 'MONTHLY', team).kind).toBe('downgrade');
  });

  it('is unavailable when the server cannot sell it yet', () => {
    expect(planAction({ key: 'BROKERAGE', checkoutAvailable: { MONTHLY: false } }, 'MONTHLY', sub())).toEqual({ kind: 'unavailable', label: 'Not available yet' });
  });
});

describe('confirmedPaid (the success page’s test)', () => {
  it('needs a live paid subscription from the server', () => {
    expect(confirmedPaid(sub({ plan: 'TEAM', hasSubscription: true, status: 'active' }))).toBe(true);
    expect(confirmedPaid(sub({ plan: 'BROKERAGE', hasSubscription: true, status: 'trialing' }))).toBe(true);
  });

  it('is not fooled by an incomplete first payment or a still-free plan', () => {
    expect(confirmedPaid(sub({ plan: 'FREE', hasSubscription: true, status: 'incomplete' }))).toBe(false);
    expect(confirmedPaid(sub())).toBe(false);
    expect(confirmedPaid(null)).toBe(false);
  });
});

describe('statusMeta', () => {
  it('describes each lifecycle state', () => {
    expect(statusMeta(sub()).label).toBe('No plan');
    expect(statusMeta(sub({ onTrial: true }))).toMatchObject({ label: 'Free trial', tone: 'good' });
    expect(statusMeta(null).label).toBe('No plan');
    expect(statusMeta(sub({ status: 'active' }))).toMatchObject({ label: 'Active', tone: 'good' });
    expect(statusMeta(sub({ status: 'active', cancelAtPeriodEnd: true })).label).toBe('Cancels at period end');
    expect(statusMeta(sub({ status: 'past_due', accessReason: 'past_due_grace' })).tone).toBe('warn');
    expect(statusMeta(sub({ status: 'past_due', accessReason: 'past_due_expired' })).tone).toBe('bad');
    expect(statusMeta(sub({ status: 'incomplete' })).label).toBe('Payment pending');
    expect(statusMeta(sub({ status: 'canceled' })).label).toBe('Canceled');
  });
});

describe('pollUntil', () => {
  it('stops as soon as the value is confirmed', async () => {
    const load = vi.fn().mockResolvedValueOnce(1).mockResolvedValueOnce(2).mockResolvedValueOnce(3);
    const result = await pollUntil(load, (v) => v === 2, { attempts: 5, wait: async () => undefined });
    expect(result).toEqual({ value: 2, settled: true });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('reports "not settled" (still processing) after the last attempt, surviving failed polls', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue('pending');
    const result = await pollUntil(load, (v) => v === 'paid', { attempts: 3, wait: async () => undefined });
    expect(result).toEqual({ value: 'pending', settled: false });
  });
});

describe('startCheckout (the Subscribe button)', () => {
  it('posts only plan and interval, then goes to Stripe’s page', async () => {
    const checkout = vi.fn().mockResolvedValue({ url: 'https://checkout.stripe.com/c/pay/cs_test_1', sessionId: 'cs_test_1', reused: false });
    const redirect = vi.fn();
    await startCheckout('TEAM', 'MONTHLY', { checkout, redirect });
    expect(checkout).toHaveBeenCalledWith('TEAM', 'MONTHLY');
    expect(redirect).toHaveBeenCalledWith('https://checkout.stripe.com/c/pay/cs_test_1');
  });

  it('refuses to send the browser anywhere but Stripe', async () => {
    const checkout = vi.fn().mockResolvedValue({ url: 'https://evil.example/stripe.com/', sessionId: 'x', reused: false });
    const redirect = vi.fn();
    await expect(startCheckout('STARTER', 'MONTHLY', { checkout, redirect })).rejects.toThrow();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('surfaces the server’s "not configured" error instead of redirecting', async () => {
    const checkout = vi.fn().mockRejectedValue(new ApiError('BILLING_NOT_CONFIGURED', 'Checkout for Brokerage is not configured yet.', 503));
    const redirect = vi.fn();
    const error = await startCheckout('BROKERAGE', 'MONTHLY', { checkout, redirect }).catch((e) => e);
    expect(messageFor(error)).toBe('Checkout for Brokerage is not configured yet.');
    expect(redirect).not.toHaveBeenCalled();
  });
});

describe('plan restriction errors', () => {
  it('are recognised and keep the server’s wording', () => {
    const err = new ApiError('PLAN_LIMIT_REACHED', 'Your Starter plan allows 3 users. Add an extra user for $5/month, or upgrade to Team.', 403);
    expect(isPlanRestriction(err)).toBe(true);
    expect(messageFor(err)).toContain('upgrade to Team');
    expect(isPlanRestriction(new ApiError('FORBIDDEN', 'x', 403))).toBe(false);
  });
});
