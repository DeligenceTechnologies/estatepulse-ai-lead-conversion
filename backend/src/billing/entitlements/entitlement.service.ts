import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { BaseStatus, SubscriptionPlan, type Prisma, type SubscriptionStatus } from '@prisma/client';
import { httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { resolveAccess, type Access } from '../access-policy';
import { BillingConfig } from '../billing.config';
import { BillingErrorCode } from '../billing.constants';
import { lowestPlanForMembers, type Feature, type PlanLimits } from '../billing-plans';
import { BillingCatalogService } from '../credits/billing-catalog.service';

export interface Entitlements {
  subscribedPlan: SubscriptionPlan;
  status: SubscriptionStatus | null;
  access: Access;
  features: readonly Feature[];
  limits: PlanLimits;
  /** False while BILLING_ENFORCEMENT_ENABLED is off: blocks are only logged. */
  enforced: boolean;
  /** The plan's name as customers see it ("Free trial" during the trial). */
  planName: string;
  /** True while the free trial runs and no paid plan applies: the trial's features and limits are in force. */
  onTrial: boolean;
  /** Users paid for on top of the plan's own; counted in limits.maxMembers. */
  extraUsers: number;
}

type Db = Pick<PrismaService, 'subscription' | 'user' | 'organizationTrial'> | Prisma.TransactionClient;

/**
 * The single answer to "may this organization do X?". What each plan includes is
 * a setting (BillingCatalogService), the status rules are in access-policy.ts;
 * nothing else in the app compares plan names. An organization with no paid plan
 * that is still in its free trial has the trial's features and limits. Services with a limit (members) call
 * assertCanAddMembers directly.
 *
 * With enforcement off the checks still run and log what they would have
 * blocked, so a rollout can be watched before it is switched on.
 */
@Injectable()
export class EntitlementService {
  private readonly logger = new Logger('Entitlements');

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: BillingConfig,
    private readonly catalog: BillingCatalogService,
  ) {}

  async get(orgId: string, db: Db = this.prisma): Promise<Entitlements> {
    const [sub, catalog] = await Promise.all([
      db.subscription.findUnique({ where: { orgId }, select: { plan: true, status: true, pastDueSince: true, extraUsers: true } }),
      this.catalog.catalog(),
    ]);
    const now = new Date();
    // The days of grace come from the .env, as in common/utils/org-access.ts: one source for both answers.
    const access = resolveAccess(sub, now, this.config.pastDueGraceDays);
    const paid = access.plan !== SubscriptionPlan.FREE;
    // No paid plan in force: the free trial's features and limits apply while it runs.
    const trial = paid ? null : await db.organizationTrial.findUnique({ where: { orgId }, select: { endsAt: true } });
    const onTrial = !!trial && trial.endsAt > now;
    const plan = onTrial ? catalog.trial : catalog.plans[access.plan];
    const extraUsers = paid ? (sub?.extraUsers ?? 0) : 0;
    return {
      subscribedPlan: sub?.plan ?? SubscriptionPlan.FREE,
      status: sub?.status ?? null,
      access,
      features: plan.features,
      limits: { ...plan.limits, maxMembers: plan.limits.maxMembers + extraUsers },
      enforced: this.config.enforcementEnabled,
      planName: plan.name,
      onTrial,
      extraUsers,
    };
  }

  async hasFeature(orgId: string, feature: Feature): Promise<boolean> {
    return (await this.get(orgId)).features.includes(feature);
  }

  /**
   * Throws PLAN_LIMIT_REACHED (403) when `adding` more active members would
   * pass the plan's limit. Existing members are never removed by a downgrade;
   * only adding is blocked.
   */
  async assertCanAddMembers(orgId: string, adding = 1, db: Db = this.prisma): Promise<void> {
    const entitlements = await this.get(orgId, db);
    const used = await db.user.count({ where: { orgId, status: BaseStatus.active } });
    const limit = entitlements.limits.maxMembers;
    if (used + adding <= limit) return;
    const { plans, settings } = await this.catalog.catalog();
    const paid = entitlements.access.plan !== SubscriptionPlan.FREE;
    const requiredPlan = lowestPlanForMembers(used + adding, plans);
    const extraUser = `$${(settings.extraUserPriceCents / 100).toFixed(settings.extraUserPriceCents % 100 ? 2 : 0)}/month`;
    const message =
      `${entitlements.onTrial ? 'The free trial allows' : paid ? `Your ${entitlements.planName} plan allows` : 'Without a plan you can have'} ${limit} team member${limit === 1 ? '' : 's'}. ` +
      (!paid
        ? 'Choose a plan to add more.'
        : requiredPlan && requiredPlan !== entitlements.access.plan
          ? `Add an extra user for ${extraUser}, or upgrade to ${plans[requiredPlan].name}.`
          : `Add an extra user for ${extraUser}.`);
    this.block(orgId, message, BillingErrorCode.PLAN_LIMIT_REACHED, {
      limit: 'maxMembers',
      used,
      max: limit,
      requiredPlan,
      currentPlan: entitlements.access.plan,
    });
  }

  private block(orgId: string, message: string, code: BillingErrorCode, details: Record<string, unknown>): void {
    if (!this.config.enforcementEnabled) {
      this.logger.warn(`[not enforced] organization ${orgId} would be blocked: ${message}`);
      return;
    }
    throw httpError(HttpStatus.FORBIDDEN, code, message, details);
  }
}
