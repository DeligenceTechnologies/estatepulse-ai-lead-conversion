import { ApiError, apiFetch } from '../lib/api';

/**
 * The backend's /billing API. The browser only ever chooses a plan and an
 * interval: prices shown here are the server's catalog, the amount charged is
 * Stripe's, and a subscription counts as paid only when the server says so
 * (after Stripe's webhook, or the server's own read of Stripe) — never because
 * the success page opened.
 */

/** FREE is "no paid plan": the free trial, or nothing once it has ended. It is never sold. */
export type PlanKey = 'FREE' | 'STARTER' | 'TEAM' | 'BROKERAGE';
export type PaidPlanKey = Exclude<PlanKey, 'FREE'>;
/** Plans are billed monthly only. */
export type BillingInterval = 'MONTHLY';
export type SubscriptionStatus =
  | 'trialing'
  | 'active'
  | 'past_due'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'incomplete_expired'
  | 'paused';

export type AccessReason =
  | 'free_plan'
  | 'paid'
  | 'trial'
  | 'past_due_grace'
  | 'past_due_expired'
  | 'unpaid'
  | 'canceled'
  | 'incomplete'
  | 'paused';

export interface PlanInfo {
  key: PlanKey;
  name: string;
  description: string;
  recommended: boolean;
  /** Cents per month. */
  prices: Record<BillingInterval, number>;
  /** Whether the server has a Stripe Price for it — false means "not available yet". */
  checkoutAvailable: Record<BillingInterval, boolean>;
  features: string[];
  limits: PlanLimits;
}

/** Credits are whole tenths of a credit everywhere: 5000 = 500 credits. */
export interface PlanLimits {
  maxMembers: number;
  monthlyCreditsTenths: number;
}

export interface CreditPackInfo {
  id: string;
  creditsTenths: number;
  priceCents: number;
  currency: string;
  validMonths: number;
}

export interface PlansResponse {
  currency: string;
  mode: 'test' | 'live';
  checkoutConfigured: boolean;
  features: { key: string; label: string }[];
  /** The free trial every new organization starts on. */
  trial: { name: string; description: string; days: number; features: string[]; limits: PlanLimits };
  /** The paid plans, cheapest first. */
  plans: PlanInfo[];
  /** One more user on any paid plan, per month, and the credits that come with them. */
  extraUser: { priceCents: number; creditsTenths: number };
  creditPacks: CreditPackInfo[];
}

export interface SubscriptionInfo {
  /** The plan whose features apply now. */
  plan: PlanKey;
  subscribedPlan: PlanKey;
  accessReason: AccessReason;
  graceEndsAt: string | null;
  status: SubscriptionStatus | null;
  hasSubscription: boolean;
  hasBillingAccount: boolean;
  billingInterval: BillingInterval | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  renewsAt: string | null;
  trialEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  endedAt: string | null;
  pendingChange: { plan: PlanKey; interval: BillingInterval | null; effectiveAt: string | null } | null;
  checkoutPending: boolean;
  /** What to call the plan that applies now: a paid plan's name, "Free trial" or "No plan". */
  planName: string;
  onTrial: boolean;
  /** Users paid for on top of the plan's own. */
  extraUsers: number;
  features: string[];
  limits: PlanLimits;
  enforced: boolean;
  mode: 'test' | 'live';
  immediateCancelAllowed: boolean;
  lastSyncedAt: string | null;
}

export interface UsageInfo {
  plan: PlanKey;
  planName: string;
  onTrial: boolean;
  extraUsers: number;
  enforced: boolean;
  members: { used: number; limit: number; atLimit: boolean; overLimit: boolean };
  features: string[];
  upgradeRecommendation: { plan: PlanKey; reason: string } | null;
}

export type CreditLotKind = 'monthly' | 'extra_user' | 'trial' | 'purchased' | 'staff_grant';

/** The organization's AI credits (GET /billing/credits). */
export interface CreditStatus {
  balanceTenths: number;
  /** Of the balance: this month's plan credits, or the trial's. */
  periodTenths: number;
  /** Of the balance: bought packs and credits given by RealtyVA. */
  purchasedTenths: number;
  /** The month's plan credits, which the percentage is measured against. */
  baseTenths: number;
  percentLeft: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** AI on RealtyVA's key is stopped for this organization right now. */
  paused: boolean;
  /** False: credits are only counted, and nothing is stopped. */
  enforced: boolean;
  alertLevel: number | null;
  lots: { id: string; kind: CreditLotKind; grantedTenths: number; remainingTenths: number; expiresAt: string }[];
}

export interface InvoiceRow {
  id: string;
  stripeInvoiceId: string;
  number: string | null;
  amountDue: number;
  amountPaid: number;
  currency: string;
  status: string;
  invoiceUrl: string | null;
  invoicePdf: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  dueDate: string | null;
  paidAt: string | null;
  issuedAt: string;
}

export interface InvoicePage {
  data: InvoiceRow[];
  meta: { page: number; limit: number; count: number; total: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };
}

export interface PlanChangeResult {
  change: 'upgrade' | 'downgrade' | 'kept';
  effectiveAt: string | null;
  paymentRequired: boolean;
  invoiceUrl: string | null;
}

export type CheckoutState = 'open' | 'complete' | 'expired';

// --- Calls ------------------------------------------------------------------

export const billingApi = {
  plans: () => apiFetch<PlansResponse>('/billing/plans'),
  subscription: () => apiFetch<SubscriptionInfo>('/billing/subscription', { auth: true }),
  usage: () => apiFetch<UsageInfo>('/billing/usage', { auth: true }),
  credits: () => apiFetch<CreditStatus>('/billing/credits', { auth: true }),
  invoices: (page = 1, limit = 10) => apiFetch<InvoicePage>(`/billing/invoices?page=${page}&limit=${limit}`, { auth: true }),
  checkout: (plan: PaidPlanKey, interval: BillingInterval) =>
    apiFetch<{ url: string; sessionId: string; reused: boolean }>('/billing/checkout', { method: 'POST', body: { plan, interval }, auth: true }),
  checkoutStatus: (sessionId: string) =>
    apiFetch<{ status: CheckoutState; paymentStatus: string }>(`/billing/checkout/${encodeURIComponent(sessionId)}`, { auth: true }),
  portal: () => apiFetch<{ url: string }>('/billing/portal', { method: 'POST', auth: true }),
  changePlan: (plan: PaidPlanKey, interval: BillingInterval) =>
    apiFetch<PlanChangeResult>('/billing/change-plan', { method: 'POST', body: { plan, interval }, auth: true }),
  cancel: (immediately = false) =>
    apiFetch<{ cancelAtPeriodEnd: boolean; endsAt: string | null }>('/billing/cancel', { method: 'POST', body: { immediately }, auth: true }),
  reactivate: () => apiFetch<{ reactivated: true }>('/billing/reactivate', { method: 'POST', auth: true }),
};

// --- Pure helpers (tested in billingApi.spec.ts) -----------------------------

export const PLAN_ORDER: readonly PlanKey[] = ['FREE', 'STARTER', 'TEAM', 'BROKERAGE'];

/** $25 — cents to a display string. Whole amounts drop the decimals. */
export function formatMoney(minor: number, currency: string): string {
  const major = minor / 100;
  const code = currency.toUpperCase();
  try {
    return new Intl.NumberFormat(code === 'INR' ? 'en-IN' : undefined, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: Number.isInteger(major) ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(major);
  } catch {
    return `${code} ${major.toFixed(2)}`;
  }
}

/** 5000 tenths -> "500"; 18 tenths -> "1.8". */
export function formatCredits(tenths: number): string {
  return (Math.round(tenths) / 10).toLocaleString('en-US', { maximumFractionDigits: 1 });
}

const LOT_LABELS: Record<CreditLotKind, string> = {
  monthly: 'Plan credits',
  extra_user: 'Extra-user credits',
  trial: 'Free trial credits',
  purchased: 'Credit pack',
  staff_grant: 'Added by RealtyVA',
};
export const creditLotLabel = (kind: CreditLotKind): string => LOT_LABELS[kind] ?? 'Credits';

export type PlanAction =
  | { kind: 'current'; label: string }
  | { kind: 'checkout'; label: string }
  | { kind: 'upgrade'; label: string }
  | { kind: 'downgrade'; label: string }
  | { kind: 'unavailable'; label: string };

/**
 * What a plan card's button does for this organization:
 *  - no live subscription → Subscribe (Stripe Checkout)
 *  - live subscription    → Upgrade now / Downgrade at period end (change-plan)
 */
export function planAction(
  target: Pick<PlanInfo, 'key' | 'checkoutAvailable'>,
  interval: BillingInterval,
  sub: Pick<SubscriptionInfo, 'plan' | 'hasSubscription' | 'billingInterval' | 'cancelAtPeriodEnd'> | null,
): PlanAction {
  const current = sub?.plan ?? 'FREE';
  const subscribed = !!sub?.hasSubscription;

  if (subscribed && current === target.key) return { kind: 'current', label: 'Current plan' };
  if (!target.checkoutAvailable[interval]) return { kind: 'unavailable', label: 'Not available yet' };
  if (!subscribed) return { kind: 'checkout', label: current === target.key ? 'Resubscribe' : 'Subscribe' };

  return PLAN_ORDER.indexOf(target.key) > PLAN_ORDER.indexOf(current) ? { kind: 'upgrade', label: 'Upgrade' } : { kind: 'downgrade', label: 'Downgrade' };
}

export interface StatusMeta {
  label: string;
  tone: 'good' | 'warn' | 'bad' | 'neutral';
  description: string;
}

export function statusMeta(sub: (Pick<SubscriptionInfo, 'status' | 'accessReason' | 'cancelAtPeriodEnd' | 'graceEndsAt'> & { onTrial?: boolean }) | null): StatusMeta {
  if (!sub?.status) {
    return sub?.onTrial
      ? { label: 'Free trial', tone: 'good', description: 'You are on the free trial. Choose a plan any time to keep going after it ends.' }
      : { label: 'No plan', tone: 'neutral', description: 'You have no plan right now. Choose one to use RealtyVA.' };
  }
  switch (sub.status) {
    case 'active':
      return sub.cancelAtPeriodEnd
        ? { label: 'Cancels at period end', tone: 'warn', description: 'Your plan stays on until the end of the period you paid for.' }
        : { label: 'Active', tone: 'good', description: 'Your subscription is active.' };
    case 'trialing':
      return { label: 'Trial', tone: 'good', description: 'You are on a free trial.' };
    case 'past_due':
      return sub.accessReason === 'past_due_grace'
        ? { label: 'Payment failed', tone: 'warn', description: 'Your last payment failed. Update your payment method to keep your plan.' }
        : { label: 'Payment failed', tone: 'bad', description: 'Your last payment failed and paid features are paused until it is paid.' };
    case 'unpaid':
      return { label: 'Unpaid', tone: 'bad', description: 'Payments failed repeatedly. Paid features are paused.' };
    case 'incomplete':
      return { label: 'Payment pending', tone: 'warn', description: 'The first payment has not completed yet. Paid features unlock once it does.' };
    case 'incomplete_expired':
      return { label: 'Expired', tone: 'neutral', description: 'The first payment was never completed.' };
    case 'paused':
      return { label: 'Paused', tone: 'warn', description: 'Your subscription is paused.' };
    case 'canceled':
      return { label: 'Canceled', tone: 'neutral', description: 'Your subscription has ended. Choose a plan to continue.' };
  }
}

export const planName = (plans: PlanInfo[] | undefined, key: PlanKey): string =>
  plans?.find((p) => p.key === key)?.name ?? (key === 'FREE' ? 'No plan' : key.charAt(0) + key.slice(1).toLowerCase());

/** Errors the backend raises for plan limits (403 PLAN_*); the UI turns them into an upgrade prompt. */
export const isPlanRestriction = (err: unknown): boolean =>
  err instanceof ApiError && (err.code === 'PLAN_LIMIT_REACHED' || err.code === 'PLAN_UPGRADE_REQUIRED');

/**
 * The success page's answer: has the server confirmed a paid subscription?
 * Only a live subscription on a paid plan counts — not the checkout's
 * `session_id` in the URL, and not an incomplete first payment.
 */
export function confirmedPaid(sub: Pick<SubscriptionInfo, 'hasSubscription' | 'plan' | 'status'> | null): boolean {
  return !!sub && sub.hasSubscription && sub.plan !== 'FREE' && (sub.status === 'active' || sub.status === 'trialing');
}

/**
 * Polls until `done` says yes, or gives up after `attempts`. Resolves with
 * the last value, so the caller can show "still processing" if it never settled.
 */
export async function pollUntil<T>(
  load: () => Promise<T>,
  done: (value: T) => boolean,
  { attempts = 15, intervalMs = 2000, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) } = {},
): Promise<{ value: T | null; settled: boolean }> {
  let last: T | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      last = await load();
      if (done(last)) return { value: last, settled: true };
    } catch {
      /* a failed poll is retried like an unsettled one */
    }
    if (i < attempts - 1) await wait(intervalMs);
  }
  return { value: last, settled: false };
}

/** Sends the browser to Stripe; split out so a test can see where it would go. */
export async function startCheckout(
  plan: PaidPlanKey,
  interval: BillingInterval,
  deps: { checkout?: typeof billingApi.checkout; redirect?: (url: string) => void } = {},
): Promise<string> {
  const { url } = await (deps.checkout ?? billingApi.checkout)(plan, interval);
  // Only ever Stripe's own hosted page.
  if (!/^https:\/\/([a-z0-9-]+\.)*stripe\.com\//.test(url)) throw new Error('Unexpected checkout address');
  (deps.redirect ?? ((u) => window.location.assign(u)))(url);
  return url;
}
