import { AssistantSettingsService, usdToMicros } from './assistant-settings.service';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PLANS } from '@/billing/billing-plans';
import { BillingCatalogService } from '@/billing/credits/billing-catalog.service';
import { CreditLedgerService } from '@/billing/credits/credit-ledger.service';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { AppError } from '@/common/errors/app-error';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import { AiConnectionService } from './byok/ai-connection.service';
import { AiPlatformService } from './platform/ai-platform.service';
import { BUILT_IN_PRICES, costMicrosIn, promptTokens } from './platform/pricing';
import type { TokenUsage } from './providers/model-provider';

/** Every input token of one request, whether billed fresh, read from the cache or written to it. */
export { promptTokens } from './platform/pricing';

/** The highest plan allowance, used as a safety cap while billing is not enforced. */
const UNENFORCED_BUDGET_MICROS = Math.max(...Object.values(PLANS).map((p) => p.limits.assistantMonthlyBudgetMicros));

export interface UsageSummary {
  period: string;
  usedMicros: number;
  /** What this month may spend: the office's allowance, or its own limit when lower. */
  budgetMicros: number;
  /** The office's allowance before its own limit: staff's for the office, else the plan's (the default while billing is off). */
  planBudgetMicros: number;
  /** The owner's monthly limit, null when the plan's allowance applies. */
  officeLimitMicros: number | null;
  /** The allowance RealtyVA staff set for this office in place of the plan's; null when none. */
  adminBudgetMicros: number | null;
  /** Which of these decides budgetMicros. */
  budgetSource: BudgetSource;
  requests: number;
}

const currentPeriod = (now = new Date()) => now.toISOString().slice(0, 7);

/** The cost at the built-in prices (tests, and when the price list cannot be read); requests use the admin console's list. */
export const costMicros = (model: string, u: TokenUsage): number => costMicrosIn(BUILT_IN_PRICES, model, u);

/** Where an office's allowance comes from. */
export type BudgetSource = 'plan' | 'default' | 'admin' | 'office';

export interface BudgetInput {
  /** Billing is enforced: the plan's allowance applies. */
  enforced: boolean;
  planLimitMicros: number;
  /** The admin console's allowance for every office while billing is not enforced; null = the highest plan's. */
  defaultBudgetMicros: number | null;
  /** RealtyVA staff's allowance for this office, in place of the plan's. */
  adminBudgetMicros: number | null;
  /** The owner's own monthly limit, which can only lower the allowance. */
  officeLimitMicros: number | null;
}

/** An office's monthly allowance: staff's own for the office, else the plan's (the default while billing is off); the owner may set it lower. */
export function resolveBudget(i: BudgetInput): { budgetMicros: number; planBudgetMicros: number; budgetSource: BudgetSource } {
  const planBudgetMicros = i.enforced ? i.planLimitMicros : (i.defaultBudgetMicros ?? UNENFORCED_BUDGET_MICROS);
  const allowance = i.adminBudgetMicros ?? planBudgetMicros;
  if (i.officeLimitMicros !== null && i.officeLimitMicros < allowance) return { budgetMicros: i.officeLimitMicros, planBudgetMicros, budgetSource: 'office' };
  const budgetSource: BudgetSource = i.adminBudgetMicros !== null ? 'admin' : !i.enforced && i.defaultBudgetMicros !== null ? 'default' : 'plan';
  return { budgetMicros: allowance, planBudgetMicros, budgetSource };
}

/** The highest plan's allowance: what every office gets while billing is not enforced, until the admin console sets a default. */
export const UNENFORCED_ALLOWANCE_MICROS = (): number => UNENFORCED_BUDGET_MICROS;

@Injectable()
export class AssistantUsageService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma,
    private readonly entitlements: EntitlementService,
    private readonly settings: AssistantSettingsService,
    @Optional() private readonly platform?: AiPlatformService,
    @Optional() private readonly connection?: AiConnectionService,
    @Optional() private readonly catalog?: BillingCatalogService,
    @Optional() private readonly credits?: CreditLedgerService,
  ) {}

  async summary(orgId: string): Promise<UsageSummary> {
    const period = currentPeriod();
    const [entitlements, row, settings, runtime, adminBudgetMicros] = await Promise.all([
      this.entitlements.get(orgId),
      this.prisma.assistantUsage.findUnique({ where: { orgId_period: { orgId, period } }, select: { costMicros: true, requests: true } }),
      this.settings.get(orgId),
      this.platform?.runtime() ?? null,
      this.platform?.adminBudgetMicros(orgId) ?? null,
    ]);
    const officeLimitMicros = settings.monthlyLimitUsd === null ? null : usdToMicros(settings.monthlyLimitUsd);
    const budget = resolveBudget({
      enforced: entitlements.enforced,
      planLimitMicros: entitlements.limits.assistantMonthlyBudgetMicros,
      defaultBudgetMicros: runtime?.defaultBudgetMicros ?? null,
      adminBudgetMicros,
      officeLimitMicros,
    });
    return {
      period,
      usedMicros: Number(row?.costMicros ?? 0n),
      budgetMicros: budget.budgetMicros,
      // The office's allowance before its own limit (what Settings > Ask RealtyVA compares that limit with).
      planBudgetMicros: adminBudgetMicros ?? budget.planBudgetMicros,
      budgetSource: budget.budgetSource,
      officeLimitMicros,
      adminBudgetMicros,
      requests: row?.requests ?? 0,
    };
  }

  /**
   * Stops a request the office cannot pay for. An office on its own API key is never stopped: its provider
   * bills it. On RealtyVA's key, once credits are enforced the credit balance decides (nothing left, or at
   * the pause level); until then the monthly dollar allowance stays as the safety cap.
   */
  async assertWithinBudget(orgId: string): Promise<void> {
    if (this.connection && (await this.connection.usesOwnKey(orgId))) return;
    if (this.catalog && this.credits && (await this.catalog.settings()).creditsEnforced) {
      if (await this.credits.canSpend(orgId)) return;
      throw new AppError(
        'AI_CREDITS_EXHAUSTED',
        'Your AI credits are used up, so the assistant is paused. An owner can buy credits in Plans & Billing, or connect your own Anthropic or OpenAI key in Settings > AI Connection.',
        undefined,
        402,
      );
    }
    const { usedMicros, budgetMicros } = await this.summary(orgId);
    if (usedMicros >= budgetMicros) {
      throw new AppError('ASSISTANT_BUDGET_EXCEEDED', "The assistant has reached this month's limit. It resets on the 1st; an owner can change the limit in Settings > Ask RealtyVA.", undefined, 429);
    }
  }

  /**
   * Refs an answer named that its chat never issued: the model made them up. Counted per office per
   * month next to the number of model replies (requests), as a quality alarm: more than 1 per 100 is bad.
   */
  async countMadeUpRefs(orgId: string, count: number): Promise<void> {
    if (count <= 0) return;
    const period = currentPeriod();
    await this.prisma.assistantUsage.upsert({
      where: { orgId_period: { orgId, period } },
      create: { orgId, period, madeUpRefs: count },
      update: { madeUpRefs: { increment: count } },
    });
  }

  /** Claims in answers the grounding check found nothing to support (grounding.ts). */
  async countUngroundedClaims(orgId: string, count: number): Promise<void> {
    if (count <= 0) return;
    const period = currentPeriod();
    await this.prisma.assistantUsage.upsert({
      where: { orgId_period: { orgId, period } },
      create: { orgId, period, ungroundedClaims: count },
      update: { ungroundedClaims: { increment: count } },
    });
  }

  /** Adds one model request to the office's month and returns what it cost, in micro-dollars. */
  async record(orgId: string, model: string, usage: TokenUsage): Promise<number> {
    const period = currentPeriod();
    // inputTokens is every input token; the cache columns say how much of it came from or went to
    // the cache, so cacheReadTokens / inputTokens is the office's cache hit share for the month.
    const totals = {
      inputTokens: BigInt(promptTokens(usage)),
      outputTokens: BigInt(usage.outputTokens),
      cacheReadTokens: BigInt(usage.cacheReadTokens),
      cacheWriteTokens: BigInt(usage.cacheWriteTokens + usage.cacheWrite1hTokens),
      thinkingTokens: BigInt(usage.thinkingTokens),
      costMicros: BigInt(this.platform ? await this.platform.costMicros(model, usage) : costMicros(model, usage)),
    };
    await this.prisma.assistantUsage.upsert({
      where: { orgId_period: { orgId, period } },
      create: { orgId, period, ...totals, requests: 1 },
      update: {
        inputTokens: { increment: totals.inputTokens },
        outputTokens: { increment: totals.outputTokens },
        cacheReadTokens: { increment: totals.cacheReadTokens },
        cacheWriteTokens: { increment: totals.cacheWriteTokens },
        thinkingTokens: { increment: totals.thinkingTokens },
        costMicros: { increment: totals.costMicros },
        requests: { increment: 1 },
      },
    });
    return Number(totals.costMicros);
  }
}
