import { Injectable, Logger } from '@nestjs/common';
import { BillingInterval, SubscriptionPlan, type BillingPlan, type BillingSettings as SettingsRow, type CreditPack } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import {
  creditsWorthMicros,
  DEFAULT_CREDIT_VALUE_MICROS,
  isFeature,
  PLAN_ORDER,
  PLANS,
  SUBSCRIPTION_PLAN_OF,
  TRIAL_PLAN,
  type Feature,
  type PlanDefinition,
  type PlanKey,
} from '../billing-plans';

/** How long a read of the settings is reused. A change in the admin console clears it on the server that made it. */
const TTL_MS = 10_000;

export interface BillingSettingsValue {
  creditValueMicros: number;
  roundingStepTenths: number;
  extraUserPriceCents: number;
  extraUserCreditsTenths: number;
  extraUserStripePriceId: string | null;
  reminderLevels: number[];
  assistantPausePercent: number;
  trialDays: number;
  trialUsers: number;
  pastDueGraceDays: number;
  creditsEnforced: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const DEFAULT_BILLING_SETTINGS: Readonly<BillingSettingsValue> = {
  creditValueMicros: DEFAULT_CREDIT_VALUE_MICROS,
  roundingStepTenths: 1,
  extraUserPriceCents: 500,
  extraUserCreditsTenths: 500,
  extraUserStripePriceId: null,
  reminderLevels: [40, 20, 10],
  assistantPausePercent: 0,
  trialDays: 30,
  trialUsers: 3,
  pastDueGraceDays: 7,
  creditsEnforced: false,
  updatedAt: null,
  updatedBy: null,
};

export interface CatalogPlan extends PlanDefinition {
  /** The billing_plans row; null when the built-in catalog is in use. */
  id: string | null;
  stripePriceId: string | null;
  active: boolean;
  sortOrder: number;
}

export interface CatalogPack {
  id: string;
  creditsTenths: number;
  priceCents: number;
  currency: string;
  validMonths: number;
  stripePriceId: string | null;
  sortOrder: number;
  active: boolean;
}

export interface Catalog {
  plans: Readonly<Record<SubscriptionPlan, CatalogPlan>>;
  trial: CatalogPlan & { catalogKey: 'trial' };
  packs: CatalogPack[];
  settings: BillingSettingsValue;
  /** 'built_in' when the tables could not be read. */
  source: 'database' | 'built_in';
}

const builtIn = (plan: PlanDefinition): CatalogPlan => ({ ...plan, id: null, stripePriceId: null, active: true, sortOrder: PLAN_ORDER.indexOf(plan.key) });

const BUILT_IN_CATALOG: Catalog = {
  plans: Object.fromEntries(PLAN_ORDER.map((key) => [key, builtIn(PLANS[key])])) as Record<SubscriptionPlan, CatalogPlan>,
  trial: { ...builtIn({ ...TRIAL_PLAN, key: SubscriptionPlan.FREE }), catalogKey: 'trial' },
  packs: [],
  settings: { ...DEFAULT_BILLING_SETTINGS },
  source: 'built_in',
};

const featuresOf = (value: unknown, fallback: readonly Feature[]): readonly Feature[] => (Array.isArray(value) ? value.filter(isFeature) : fallback);

/**
 * What RealtyVA sells, as the admin console last saved it: plans, credit packs and the settings that turn
 * AI cost into credits. Read once every few seconds and shared by every request; when the tables cannot be
 * read, the last read (or the catalog built into the code) is used, so a database hiccup never stops the app.
 */
@Injectable()
export class BillingCatalogService {
  private readonly logger = new Logger(BillingCatalogService.name);
  private cache: { at: number; value: Catalog } | null = null;
  private loading: Promise<Catalog> | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** Forget the cached read: called after the admin console saves a change. */
  invalidate(): void {
    this.cache = null;
  }

  async catalog(): Promise<Catalog> {
    const cached = this.cache;
    if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
    // One read at a time: a burst of requests after the cache ends shares it.
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  async settings(): Promise<BillingSettingsValue> {
    return (await this.catalog()).settings;
  }

  async plan(plan: SubscriptionPlan): Promise<CatalogPlan> {
    return (await this.catalog()).plans[plan];
  }

  async trialPlan(): Promise<CatalogPlan> {
    return (await this.catalog()).trial;
  }

  async pack(id: string): Promise<CatalogPack | null> {
    return (await this.catalog()).packs.find((p) => p.id === id) ?? null;
  }

  private async load(): Promise<Catalog> {
    try {
      const [plans, packs, settings] = await Promise.all([
        this.prisma.billingPlan.findMany(),
        this.prisma.creditPack.findMany({ orderBy: [{ sortOrder: 'asc' }, { creditsTenths: 'asc' }] }),
        this.prisma.billingSettings.findUnique({ where: { id: 1 } }),
      ]);
      const value = this.build(plans, packs, settings);
      this.cache = { at: Date.now(), value };
      return value;
    } catch (error) {
      const last = this.cache?.value;
      this.logger.warn(`Billing settings unavailable, using ${last ? 'the last ones read' : 'the ones built into the code'}: ${(error as Error).message}`);
      return last ?? BUILT_IN_CATALOG;
    }
  }

  private build(rows: BillingPlan[], packs: CreditPack[], row: SettingsRow | null): Catalog {
    const settings: BillingSettingsValue = row
      ? {
          creditValueMicros: row.creditValueMicros,
          roundingStepTenths: row.roundingStepTenths,
          extraUserPriceCents: row.extraUserPriceCents,
          extraUserCreditsTenths: row.extraUserCreditsTenths,
          extraUserStripePriceId: row.extraUserStripePriceId,
          reminderLevels: [...row.reminderLevels],
          assistantPausePercent: row.assistantPausePercent,
          trialDays: row.trialDays,
          trialUsers: row.trialUsers,
          pastDueGraceDays: row.pastDueGraceDays,
          creditsEnforced: row.creditsEnforced,
          updatedAt: row.updatedAt.toISOString(),
          updatedBy: row.updatedBy,
        }
      : { ...DEFAULT_BILLING_SETTINGS };
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const from = (base: PlanDefinition, key: PlanKey | null, maxMembers?: number): CatalogPlan => {
      const r = key ? byKey.get(key) : undefined;
      if (!r) return builtIn(base);
      return {
        key: base.key,
        catalogKey: base.catalogKey,
        id: r.id,
        name: r.name,
        description: r.description,
        prices: r.priceCents > 0 ? { [BillingInterval.MONTHLY]: r.priceCents } : null,
        currency: r.currency.toLowerCase(),
        features: featuresOf(r.features, base.features),
        limits: {
          maxMembers: maxMembers ?? r.usersIncluded,
          monthlyCreditsTenths: r.creditsTenths,
          assistantMonthlyBudgetMicros: creditsWorthMicros(r.creditsTenths, settings.creditValueMicros),
        },
        recommended: r.recommended,
        stripePriceId: r.stripePriceId,
        active: r.active,
        sortOrder: r.sortOrder,
      };
    };
    const plans = Object.fromEntries(
      PLAN_ORDER.map((key) => [key, from(PLANS[key], (Object.keys(SUBSCRIPTION_PLAN_OF) as PlanKey[]).find((k) => SUBSCRIPTION_PLAN_OF[k] === key) ?? null)]),
    ) as Record<SubscriptionPlan, CatalogPlan>;
    // The trial's user limit is a billing setting of its own; the trial row keeps its credits and features.
    const trial = { ...from({ ...TRIAL_PLAN, key: SubscriptionPlan.FREE }, 'trial', settings.trialUsers), catalogKey: 'trial' as const };
    return {
      plans,
      trial,
      packs: packs.map((p) => ({
        id: p.id,
        creditsTenths: p.creditsTenths,
        priceCents: p.priceCents,
        currency: p.currency.toLowerCase(),
        validMonths: p.validMonths,
        stripePriceId: p.stripePriceId,
        sortOrder: p.sortOrder,
        active: p.active,
      })),
      settings,
      source: 'database',
    };
  }
}
