import { BillingInterval, SubscriptionPlan } from '@prisma/client';

/**
 * The plans RealtyVA sells: a 30-day free trial, then Starter, Team or Brokerage, billed monthly in US dollars.
 *
 * What each plan costs and includes is a setting: the admin console edits billing_plans, and
 * BillingCatalogService reads it. The values here are the same catalog built into the code, used when that
 * table cannot be read and by tests. Feature keys live here only: a plan row lists which of them it unlocks.
 */

export enum Feature {
  AI_CALLS_TEXTS = 'ai_calls_texts',
  LEAD_SCORING = 'lead_scoring',
  BOOKING = 'booking',
  AI_ASSISTANT = 'ai_assistant',
  LIVE_TRANSFER = 'live_transfer',
  SLACK = 'slack',
  CRM_SYNC = 'crm_sync',
  AGENT_ROLES = 'agent_roles',
  PRIORITY_SUPPORT = 'priority_support',
  ONBOARDING_HELP = 'onboarding_help',
}

export const FEATURE_LABELS: Readonly<Record<Feature, string>> = {
  [Feature.AI_CALLS_TEXTS]: 'AI calls and texts',
  [Feature.LEAD_SCORING]: 'Lead scoring',
  [Feature.BOOKING]: 'Appointment booking',
  [Feature.AI_ASSISTANT]: 'Ask RealtyVA assistant',
  [Feature.LIVE_TRANSFER]: 'Live transfer',
  [Feature.SLACK]: 'Slack',
  [Feature.CRM_SYNC]: 'CRM sync',
  [Feature.AGENT_ROLES]: 'Agent roles',
  [Feature.PRIORITY_SUPPORT]: 'Priority support',
  [Feature.ONBOARDING_HELP]: 'Onboarding help',
};

const ALL_FEATURES = new Set<string>(Object.values(Feature));
export const isFeature = (value: unknown): value is Feature => typeof value === 'string' && ALL_FEATURES.has(value);

/** The key of a row of billing_plans. `trial` is the free month; it is never a subscription. */
export type PlanKey = 'trial' | 'starter' | 'team' | 'brokerage';
export const PLAN_KEYS: readonly PlanKey[] = ['trial', 'starter', 'team', 'brokerage'];
export const isPlanKey = (value: unknown): value is PlanKey => typeof value === 'string' && (PLAN_KEYS as readonly string[]).includes(value);

/** What one credit pays for until billing_settings says otherwise: US dollars x 1,000,000. */
export const DEFAULT_CREDIT_VALUE_MICROS = 25_000;

export interface PlanLimits {
  /** Users the plan includes; extra users a subscription pays for are added by EntitlementService. */
  maxMembers: number;
  /** Credits per month, in tenths of a credit; for the trial, the one-time total. */
  monthlyCreditsTenths: number;
  /**
   * What the plan's credits are worth in AI cost, US dollars x 1,000,000. Until credits are enforced it is
   * also the assistant's monthly safety cap.
   */
  assistantMonthlyBudgetMicros: number;
}

export interface PlanDefinition {
  key: SubscriptionPlan;
  /** The billing_plans row it is read from; null for FREE, which is no plan at all. */
  catalogKey: PlanKey | null;
  name: string;
  description: string;
  /** Minor units (cents). Monthly only. Null when the plan is not sold. */
  prices: Partial<Record<BillingInterval, number>> | null;
  currency: string;
  features: readonly Feature[];
  limits: PlanLimits;
  recommended?: boolean;
}

const STARTER_FEATURES: readonly Feature[] = [Feature.AI_CALLS_TEXTS, Feature.LEAD_SCORING, Feature.BOOKING, Feature.AI_ASSISTANT];
const TEAM_FEATURES: readonly Feature[] = [...STARTER_FEATURES, Feature.LIVE_TRANSFER, Feature.SLACK, Feature.CRM_SYNC, Feature.AGENT_ROLES];
const BROKERAGE_FEATURES: readonly Feature[] = [...TEAM_FEATURES, Feature.PRIORITY_SUPPORT, Feature.ONBOARDING_HELP];

/** What a number of credits (in tenths) pays for in AI cost, in micro-dollars. */
export const creditsWorthMicros = (tenths: number, creditValueMicros = DEFAULT_CREDIT_VALUE_MICROS): number => Math.round((tenths * creditValueMicros) / 10);

const limits = (maxMembers: number, monthlyCreditsTenths: number): PlanLimits => ({
  maxMembers,
  monthlyCreditsTenths,
  assistantMonthlyBudgetMicros: creditsWorthMicros(monthlyCreditsTenths),
});

/** The free trial: Starter's features, 3 users, 300 credits once. */
export const TRIAL_PLAN: Readonly<Omit<PlanDefinition, 'key'> & { catalogKey: 'trial' }> = {
  catalogKey: 'trial',
  name: 'Free trial',
  description: 'Everything in Starter, free for the first month.',
  prices: null,
  currency: 'usd',
  features: STARTER_FEATURES,
  limits: limits(3, 3000),
};

export const PLANS: Readonly<Record<SubscriptionPlan, PlanDefinition>> = {
  [SubscriptionPlan.FREE]: {
    key: SubscriptionPlan.FREE,
    catalogKey: null,
    name: 'No plan',
    description: 'No paid plan.',
    prices: null,
    currency: 'usd',
    features: [],
    limits: limits(1, 0),
  },
  [SubscriptionPlan.STARTER]: {
    key: SubscriptionPlan.STARTER,
    catalogKey: 'starter',
    name: 'Starter',
    description: 'AI calls and texts, scoring, booking and the assistant.',
    prices: { [BillingInterval.MONTHLY]: 2500 },
    currency: 'usd',
    features: STARTER_FEATURES,
    limits: limits(3, 5000),
  },
  [SubscriptionPlan.TEAM]: {
    key: SubscriptionPlan.TEAM,
    catalogKey: 'team',
    name: 'Team',
    description: 'Starter, plus live transfer, Slack, CRM sync and agent roles.',
    prices: { [BillingInterval.MONTHLY]: 7500 },
    currency: 'usd',
    features: TEAM_FEATURES,
    limits: limits(10, 15_000),
    recommended: true,
  },
  [SubscriptionPlan.BROKERAGE]: {
    key: SubscriptionPlan.BROKERAGE,
    catalogKey: 'brokerage',
    name: 'Brokerage',
    description: 'Team, plus priority support and onboarding help.',
    prices: { [BillingInterval.MONTHLY]: 19_900 },
    currency: 'usd',
    features: BROKERAGE_FEATURES,
    limits: limits(25, 40_000),
  },
};

/** Cheapest first; also the upgrade order. */
export const PLAN_ORDER: readonly SubscriptionPlan[] = [SubscriptionPlan.FREE, SubscriptionPlan.STARTER, SubscriptionPlan.TEAM, SubscriptionPlan.BROKERAGE];
export const PAID_PLANS: readonly SubscriptionPlan[] = PLAN_ORDER.filter((p) => p !== SubscriptionPlan.FREE);
/** Plans are sold monthly only. YEARLY stays in the database type for subscriptions made before that. */
export const INTERVALS: readonly BillingInterval[] = [BillingInterval.MONTHLY];

/** The subscription plan a billing_plans row describes; null for the trial. */
export const SUBSCRIPTION_PLAN_OF: Readonly<Record<PlanKey, SubscriptionPlan | null>> = {
  trial: null,
  starter: SubscriptionPlan.STARTER,
  team: SubscriptionPlan.TEAM,
  brokerage: SubscriptionPlan.BROKERAGE,
};

const planRank = (plan: SubscriptionPlan): number => PLAN_ORDER.indexOf(plan);

type Catalog = Readonly<Record<SubscriptionPlan, PlanDefinition>>;

export const lowestPlanWith = (feature: Feature, catalog: Catalog = PLANS): SubscriptionPlan | null =>
  PLAN_ORDER.find((plan) => catalog[plan].features.includes(feature)) ?? null;

export const lowestPlanForMembers = (members: number, catalog: Catalog = PLANS): SubscriptionPlan | null =>
  PAID_PLANS.find((plan) => catalog[plan].limits.maxMembers >= members) ?? null;

export enum PlanChange {
  SAME = 'same',
  UPGRADE = 'upgrade',
  DOWNGRADE = 'downgrade',
}

/** Higher plan = upgrade. Same plan: monthly→yearly upgrade, yearly→monthly downgrade. */
export function classifyPlanChange(
  from: { plan: SubscriptionPlan; interval: BillingInterval | null },
  to: { plan: SubscriptionPlan; interval: BillingInterval },
): PlanChange {
  const diff = planRank(to.plan) - planRank(from.plan);
  if (diff !== 0) return diff > 0 ? PlanChange.UPGRADE : PlanChange.DOWNGRADE;
  if (from.interval === to.interval) return PlanChange.SAME;
  return to.interval === BillingInterval.YEARLY ? PlanChange.UPGRADE : PlanChange.DOWNGRADE;
}
