import { Injectable } from '@nestjs/common';
import { SubscriptionPlan } from '@prisma/client';
import type { ListQuery } from '@/common/pagination/pagination.types';
import { BillingConfig } from './billing.config';
import { TERMINAL_STATUSES } from './billing.constants';
import { BillingRepository } from './billing.repository';
import { Feature, FEATURE_LABELS, INTERVALS, lowestPlanForMembers, PAID_PLANS } from './billing-plans';
import { BillingCatalogService } from './credits/billing-catalog.service';
import { CreditLedgerService } from './credits/credit-ledger.service';
import { EntitlementService } from './entitlements/entitlement.service';

const iso = (date: Date | null | undefined): string | null => (date ? date.toISOString() : null);

@Injectable()
export class BillingService {
  constructor(
    private readonly config: BillingConfig,
    private readonly repo: BillingRepository,
    private readonly entitlements: EntitlementService,
    private readonly catalog: BillingCatalogService,
    private readonly ledger: CreditLedgerService,
  ) {}

  /** What is on sale, as the admin console last saved it. Stripe Price IDs never leave the server. */
  async plans() {
    const { plans, trial, packs, settings } = await this.catalog.catalog();
    const limits = (l: { maxMembers: number; monthlyCreditsTenths: number }) => ({ maxMembers: l.maxMembers, monthlyCreditsTenths: l.monthlyCreditsTenths });
    return {
      currency: plans[SubscriptionPlan.STARTER].currency,
      mode: this.config.mode,
      checkoutConfigured: this.config.stripeConfigured,
      features: Object.values(Feature).map((key) => ({ key, label: FEATURE_LABELS[key] })),
      trial: { name: trial.name, description: trial.description, days: settings.trialDays, features: trial.features, limits: limits(trial.limits) },
      plans: PAID_PLANS.filter((key) => plans[key].active).map((key) => {
        const plan = plans[key];
        return {
          key,
          name: plan.name,
          description: plan.description,
          recommended: plan.recommended ?? false,
          prices: plan.prices,
          checkoutAvailable: Object.fromEntries(INTERVALS.map((interval) => [interval, this.config.checkoutEnabled && this.config.checkoutAvailable(key, interval)])),
          features: plan.features,
          limits: limits(plan.limits),
        };
      }),
      extraUser: { priceCents: settings.extraUserPriceCents, creditsTenths: settings.extraUserCreditsTenths },
      creditPacks: packs
        .filter((p) => p.active)
        .map((p) => ({ id: p.id, creditsTenths: p.creditsTenths, priceCents: p.priceCents, currency: p.currency, validMonths: p.validMonths })),
    };
  }

  /** The organization's AI credits: what is left, of which kind, and until when. */
  credits(orgId: string) {
    return this.ledger.status(orgId);
  }

  async subscription(orgId: string) {
    const [row, entitlements] = await Promise.all([this.repo.findByOrg(orgId), this.entitlements.get(orgId)]);
    const live = !!row?.stripeSubscriptionId && !TERMINAL_STATUSES.includes(row.status);
    return {
      plan: entitlements.access.plan,
      subscribedPlan: row?.plan ?? SubscriptionPlan.FREE,
      accessReason: entitlements.access.reason,
      graceEndsAt: iso(entitlements.access.graceEndsAt),
      status: row?.stripeSubscriptionId ? row.status : null,
      hasSubscription: live,
      hasBillingAccount: !!row?.stripeCustomerId,
      billingInterval: live ? row!.billingInterval : null,
      currentPeriodStart: live ? iso(row!.currentPeriodStart) : null,
      currentPeriodEnd: live ? iso(row!.currentPeriodEnd) : null,
      renewsAt: live && !row!.cancelAtPeriodEnd ? iso(row!.currentPeriodEnd) : null,
      trialEnd: live ? iso(row!.trialEnd) : null,
      cancelAtPeriodEnd: live ? row!.cancelAtPeriodEnd : false,
      canceledAt: iso(row?.canceledAt),
      endedAt: iso(row?.endedAt),
      pendingChange:
        live && row!.pendingPlan
          ? { plan: row!.pendingPlan, interval: row!.pendingInterval, effectiveAt: iso(row!.pendingChangeAt) }
          : null,
      checkoutPending: !!row?.checkoutSessionId && !!row.checkoutExpiresAt && row.checkoutExpiresAt > new Date(),
      planName: entitlements.planName,
      onTrial: entitlements.onTrial,
      extraUsers: entitlements.extraUsers,
      features: entitlements.features,
      limits: entitlements.limits,
      enforced: entitlements.enforced,
      mode: this.config.mode,
      immediateCancelAllowed: this.config.allowImmediateCancel,
      lastSyncedAt: iso(row?.syncedAt),
    };
  }

  async usage(orgId: string) {
    const [entitlements, members] = await Promise.all([this.entitlements.get(orgId), this.repo.countActiveMembers(orgId)]);
    const max = entitlements.limits.maxMembers;
    const atLimit = members >= max;
    const { plans } = await this.catalog.catalog();
    const recommended = atLimit ? lowestPlanForMembers(members + 1, plans) : null;
    return {
      plan: entitlements.access.plan,
      planName: entitlements.planName,
      onTrial: entitlements.onTrial,
      enforced: entitlements.enforced,
      members: { used: members, limit: max, atLimit, overLimit: members > max, extraUsers: entitlements.extraUsers },
      features: entitlements.features,
      upgradeRecommendation:
        recommended && recommended !== entitlements.access.plan
          ? { plan: recommended, reason: `${entitlements.planName} allows ${max} team member${max === 1 ? '' : 's'}.` }
          : null,
    };
  }

  invoices(orgId: string, query: ListQuery) {
    return this.repo.listInvoices(orgId, query);
  }
}
