import { AssistantSettingsService, usdToMicros } from './assistant-settings.service';
import { Inject, Injectable } from '@nestjs/common';
import { PLANS } from '@/billing/billing-plans';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { AppError } from '@/common/errors/app-error';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import type { TokenUsage } from './providers/model-provider';

/** US dollars per million tokens. */
interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  /** A 5-minute cache write. */
  cacheWrite: number;
  /** A 1-hour cache write. */
  cacheWrite1h: number;
  /** A model priced by prompt length: above `tokens` (input, cache reads and writes together), every token costs `rates`. */
  longPrompt?: { tokens: number; rates: Rates };
}

const gpt = (input: number, output: number, cacheRead: number): Rates => ({ input, output, cacheRead, cacheWrite: 0, cacheWrite1h: 0 });

/**
 * Matched by longest prefix, since providers answer with dated model ids. Unknown models are charged
 * at the highest rate. Claude rates from platform.claude.com/docs/en/about-claude/pricing, 2026-11-30.
 */
const RATES: [prefix: string, rates: Rates][] = (
  [
    ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 }],
    ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 }],
    [
      'claude-haiku-5-5',
      {
        input: 0.1,
        output: 0.5,
        cacheRead: 0.01,
        cacheWrite: 0.125,
        cacheWrite1h: 0.2,
        longPrompt: { tokens: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } },
      },
    ],
    ['gpt-5-nano', gpt(0.05, 0.4, 0.005)],
    ['gpt-5-mini', gpt(0.25, 2, 0.025)],
    ['gpt-5', gpt(1.25, 10, 0.125)],
    ['gpt-4.1-mini', gpt(0.4, 1.6, 0.1)],
    ['gpt-4.1', gpt(2, 8, 0.5)],
    ['gpt-4o-mini', gpt(0.15, 0.6, 0.075)],
    ['gpt-4o', gpt(2.5, 10, 1.25)],
  ] satisfies [string, Rates][]
).sort((a, b) => b[0].length - a[0].length);
const HIGHEST: Rates = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 };

/** Every input token of one request, whether billed fresh, read from the cache or written to it. */
export const promptTokens = (u: TokenUsage): number => u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.cacheWrite1hTokens;

const ratesFor = (model: string, u: TokenUsage): Rates => {
  const rates = RATES.find(([prefix]) => model.startsWith(prefix))?.[1] ?? HIGHEST;
  return rates.longPrompt && promptTokens(u) > rates.longPrompt.tokens ? rates.longPrompt.rates : rates;
};

/** The highest plan allowance, used as a safety cap while billing is not enforced. */
const UNENFORCED_BUDGET_MICROS = Math.max(...Object.values(PLANS).map((p) => p.limits.assistantMonthlyBudgetMicros));

export interface UsageSummary {
  period: string;
  usedMicros: number;
  /** What this month may spend: the plan's allowance, or the office's own limit when lower. */
  budgetMicros: number;
  planBudgetMicros: number;
  /** The owner's monthly limit, null when the plan's allowance applies. */
  officeLimitMicros: number | null;
  requests: number;
}

const currentPeriod = (now = new Date()) => now.toISOString().slice(0, 7);

/** Dollars per million tokens times tokens is exactly micro-dollars. */
export const costMicros = (model: string, u: TokenUsage): number => {
  const r = ratesFor(model, u);
  return Math.ceil(
    u.inputTokens * r.input + u.outputTokens * r.output + u.cacheReadTokens * r.cacheRead + u.cacheWriteTokens * r.cacheWrite + u.cacheWrite1hTokens * r.cacheWrite1h,
  );
};

@Injectable()
export class AssistantUsageService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma,
    private readonly entitlements: EntitlementService,
    private readonly settings: AssistantSettingsService,
  ) {}

  async summary(orgId: string): Promise<UsageSummary> {
    const period = currentPeriod();
    const [entitlements, row, settings] = await Promise.all([
      this.entitlements.get(orgId),
      this.prisma.assistantUsage.findUnique({ where: { orgId_period: { orgId, period } }, select: { costMicros: true, requests: true } }),
      this.settings.get(orgId),
    ]);
    const planBudgetMicros = entitlements.enforced ? entitlements.limits.assistantMonthlyBudgetMicros : UNENFORCED_BUDGET_MICROS;
    const officeLimitMicros = settings.monthlyLimitUsd === null ? null : usdToMicros(settings.monthlyLimitUsd);
    return {
      period,
      usedMicros: Number(row?.costMicros ?? 0n),
      budgetMicros: officeLimitMicros === null ? planBudgetMicros : Math.min(planBudgetMicros, officeLimitMicros),
      planBudgetMicros,
      officeLimitMicros,
      requests: row?.requests ?? 0,
    };
  }

  async assertWithinBudget(orgId: string): Promise<void> {
    const { usedMicros, budgetMicros } = await this.summary(orgId);
    if (usedMicros >= budgetMicros) {
      throw new AppError('ASSISTANT_BUDGET_EXCEEDED', "The assistant has reached this month's limit. It resets on the 1st; an owner can change the limit in Settings > Ask EstatePulse.", undefined, 429);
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

  async record(orgId: string, model: string, usage: TokenUsage): Promise<void> {
    const period = currentPeriod();
    // inputTokens is every input token; the cache columns say how much of it came from or went to
    // the cache, so cacheReadTokens / inputTokens is the office's cache hit share for the month.
    const totals = {
      inputTokens: BigInt(promptTokens(usage)),
      outputTokens: BigInt(usage.outputTokens),
      cacheReadTokens: BigInt(usage.cacheReadTokens),
      cacheWriteTokens: BigInt(usage.cacheWriteTokens + usage.cacheWrite1hTokens),
      thinkingTokens: BigInt(usage.thinkingTokens),
      costMicros: BigInt(costMicros(model, usage)),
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
  }
}
