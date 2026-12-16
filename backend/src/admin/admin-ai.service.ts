import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type SubscriptionPlan, type SubscriptionStatus } from '@prisma/client';
import { assistantSettings, usdToMicros } from '@/assistant/assistant-settings.service';
import { resolveBudget, UNENFORCED_ALLOWANCE_MICROS, type BudgetSource } from '@/assistant/assistant-usage.service';
import { AI_EFFORTS, AiPlatformService, type AiEffort, type PriceRow } from '@/assistant/platform/ai-platform.service';
import type { AiProvider } from '@/assistant/platform/ai-keys';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { resolveAccess } from '@/billing/access-policy';
import { BillingConfig } from '@/billing/billing.config';
import { PLAN_ORDER, PLANS } from '@/billing/billing-plans';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService, type DashboardRange } from './admin-dashboard.service';
import type { CreateAiPriceDto, UpdateAiPriceDto, UpdateAiSettingsDto } from './dto/ai.dto';

const DAY_MS = 86_400_000;
/** At or above this share of its allowance an office is "near its limit". */
export const NEAR_LIMIT_PCT = 80;

export const AI_ORG_FILTERS = ['all', 'active', 'near', 'over', 'custom', 'off'] as const;
export type AiOrgFilter = (typeof AI_ORG_FILTERS)[number];
export const AI_ORG_SORTS = ['spend', 'share', 'requests', 'last', 'name'] as const;
export type AiOrgSort = (typeof AI_ORG_SORTS)[number];

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);
const currentPeriod = (now = new Date()) => now.toISOString().slice(0, 7);
const monthStart = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

/** One office's assistant month: what it spent against what it may spend, and who decides that. */
export interface AiOrgRow {
  id: string;
  name: string;
  plan: string;
  /** The owner's switch in Settings > Ask RealtyVA. */
  officeEnabled: boolean;
  usedMicros: number;
  requests: number;
  budgetMicros: number;
  budgetSource: BudgetSource;
  /** What the plan (or the default, while billing is off) allows, before staff's or the owner's own limit. */
  planBudgetMicros: number;
  adminBudgetMicros: number | null;
  officeLimitMicros: number | null;
  /** usedMicros as a share of budgetMicros; null when the budget is 0. */
  share: number | null;
  /** People who asked the assistant something this month. */
  users: number;
  lastUsedAt: string | null;
}

export interface AiOrgQuery {
  filter: AiOrgFilter;
  sort: AiOrgSort;
  q: string;
  page: number;
  pageSize: number;
}

/**
 * Ask RealtyVA across every customer organization (RealtyVA staff's own left out), and its platform
 * setup: the provider, model and effort that answer, the price list every request is costed with, a
 * default monthly allowance and each office's own. Changes take effect on the next message, no deploy,
 * and every one of them is in the audit log. The API keys stay in the server's .env.
 */
@Injectable()
export class AdminAiService {
  private readonly logger = new Logger(AdminAiService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly platform: AiPlatformService,
    private readonly audit: AuditService,
    private readonly dashboard: AdminDashboardService,
    private readonly billing: BillingConfig,
  ) {}

  // ---------------------------------------------------------------- overview

  async overview(days: DashboardRange, tz: string) {
    const staff = await this.dashboard.staffOrgIds();
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    const now = new Date();
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    const prevEnd = new Date(now.getTime() - days * DAY_MS);
    const unit = days === 1 ? 'hour' : 'day';
    const cur = Prisma.sql`created_at >= ${since}`;
    const prev = Prisma.sql`created_at >= ${prevSince} AND created_at < ${prevEnd}`;
    const priced = pricedRequests(staff, prevSince);
    const period = currentPeriod(now);
    const lastPeriod = currentPeriod(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));

    const [[k], [q], trend, byModel, [fb], reasons, tools, [month], [lastMonth], runtime, offices] = await Promise.all([
      this.prisma.$queryRaw<
        {
          requests: number;
          prev_requests: number;
          cost: number;
          prev_cost: number;
          estimated: number;
          chats: number;
          prev_chats: number;
          offices: number;
          prev_offices: number;
          input: number;
          output: number;
          cache_read: number;
          cache_write: number;
          thinking: number;
          refusals: number;
          cut_off: number;
        }[]
      >`
        WITH pm AS (${priced})
        SELECT count(*) FILTER (WHERE ${cur})::int AS requests,
               count(*) FILTER (WHERE ${prev})::int AS prev_requests,
               coalesce(sum(cost) FILTER (WHERE ${cur}), 0)::float8 AS cost,
               coalesce(sum(cost) FILTER (WHERE ${prev}), 0)::float8 AS prev_cost,
               coalesce(sum(cost) FILTER (WHERE ${cur} AND estimated), 0)::float8 AS estimated,
               count(DISTINCT thread_id) FILTER (WHERE ${cur})::int AS chats,
               count(DISTINCT thread_id) FILTER (WHERE ${prev})::int AS prev_chats,
               count(DISTINCT organization_id) FILTER (WHERE ${cur})::int AS offices,
               count(DISTINCT organization_id) FILTER (WHERE ${prev})::int AS prev_offices,
               coalesce(sum(input_tokens) FILTER (WHERE ${cur}), 0)::float8 AS input,
               coalesce(sum(output_tokens) FILTER (WHERE ${cur}), 0)::float8 AS output,
               coalesce(sum(cache_read_tokens) FILTER (WHERE ${cur}), 0)::float8 AS cache_read,
               coalesce(sum(cache_write_tokens) FILTER (WHERE ${cur}), 0)::float8 AS cache_write,
               coalesce(sum(thinking_tokens) FILTER (WHERE ${cur}), 0)::float8 AS thinking,
               count(*) FILTER (WHERE ${cur} AND stop_reason = 'refusal')::int AS refusals,
               count(*) FILTER (WHERE ${cur} AND stop_reason = 'max_tokens')::int AS cut_off
          FROM pm`,
      this.prisma.$queryRaw<{ questions: number; prev_questions: number; users: number; prev_users: number }[]>`
        SELECT count(*) FILTER (WHERE m.created_at >= ${since})::int AS questions,
               count(*) FILTER (WHERE m.created_at >= ${prevSince} AND m.created_at < ${prevEnd})::int AS prev_questions,
               count(DISTINCT t.user_id) FILTER (WHERE m.created_at >= ${since})::int AS users,
               count(DISTINCT t.user_id) FILTER (WHERE m.created_at >= ${prevSince} AND m.created_at < ${prevEnd})::int AS prev_users
          FROM assistant_messages m
          JOIN assistant_threads t ON t.id = m.thread_id
         WHERE m.role = 'user' AND m.text IS NOT NULL AND m.organization_id <> ALL(${staff}::uuid[]) AND m.created_at >= ${prevSince}`,
      this.prisma.$queryRaw<{ t: Date; cost: number; requests: number; questions: number }[]>`
        WITH pm AS (${priced}),
        b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, now() AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        r AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, sum(cost) AS cost, count(*) AS requests
            FROM pm WHERE ${cur} GROUP BY 1
        ),
        u AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*) AS questions
            FROM assistant_messages
           WHERE role = 'user' AND text IS NOT NULL AND organization_id <> ALL(${staff}::uuid[]) AND ${cur}
           GROUP BY 1
        )
        SELECT b.t, coalesce(r.cost, 0)::float8 AS cost, coalesce(r.requests, 0)::int AS requests, coalesce(u.questions, 0)::int AS questions
          FROM b LEFT JOIN r ON r.t = b.t LEFT JOIN u ON u.t = b.t
         ORDER BY b.t`,
      this.prisma.$queryRaw<{ model: string | null; requests: number; cost: number; input: number; output: number; cache_read: number; cache_write: number; estimated: number }[]>`
        WITH pm AS (${priced})
        SELECT model, count(*)::int AS requests, coalesce(sum(cost), 0)::float8 AS cost,
               coalesce(sum(input_tokens), 0)::float8 AS input, coalesce(sum(output_tokens), 0)::float8 AS output,
               coalesce(sum(cache_read_tokens), 0)::float8 AS cache_read, coalesce(sum(cache_write_tokens), 0)::float8 AS cache_write,
               coalesce(sum(cost) FILTER (WHERE estimated), 0)::float8 AS estimated
          FROM pm WHERE ${cur}
         GROUP BY model ORDER BY 3 DESC`,
      this.prisma.$queryRaw<{ up: number; down: number; prev_up: number; prev_down: number }[]>`
        SELECT count(*) FILTER (WHERE rating = 'up' AND ${cur})::int AS up,
               count(*) FILTER (WHERE rating = 'down' AND ${cur})::int AS down,
               count(*) FILTER (WHERE rating = 'up' AND ${prev})::int AS prev_up,
               count(*) FILTER (WHERE rating = 'down' AND ${prev})::int AS prev_down
          FROM assistant_feedback WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${prevSince}`,
      this.prisma.$queryRaw<{ reason: string | null; n: number }[]>`
        SELECT reason, count(*)::int AS n FROM assistant_feedback
         WHERE rating = 'down' AND organization_id <> ALL(${staff}::uuid[]) AND ${cur}
         GROUP BY reason ORDER BY n DESC`,
      this.prisma.$queryRaw<{ tool: string; calls: number; failed: number; writes: number; done: number; declined: number }[]>`
        SELECT tool_name AS tool, count(*)::int AS calls,
               count(*) FILTER (WHERE status = 'failed')::int AS failed,
               count(*) FILTER (WHERE tier = 'write')::int AS writes,
               count(*) FILTER (WHERE tier = 'write' AND status = 'executed')::int AS done,
               count(*) FILTER (WHERE status = 'rejected')::int AS declined
          FROM assistant_actions
         WHERE organization_id <> ALL(${staff}::uuid[]) AND ${cur}
         GROUP BY tool_name ORDER BY calls DESC LIMIT 12`,
      this.prisma.$queryRaw<{ cost: number; requests: number; offices: number; input: number; cache_read: number; made_up: number; ungrounded: number }[]>`
        SELECT coalesce(sum(cost_micros), 0)::float8 AS cost, coalesce(sum(requests), 0)::int AS requests,
               count(*) FILTER (WHERE requests > 0)::int AS offices,
               coalesce(sum(input_tokens), 0)::float8 AS input, coalesce(sum(cache_read_tokens), 0)::float8 AS cache_read,
               coalesce(sum(made_up_refs), 0)::int AS made_up, coalesce(sum(ungrounded_claims), 0)::int AS ungrounded
          FROM assistant_usage WHERE period = ${period} AND organization_id <> ALL(${staff}::uuid[])`,
      this.prisma.$queryRaw<{ cost: number }[]>`
        SELECT coalesce(sum(cost_micros), 0)::float8 AS cost FROM assistant_usage
         WHERE period = ${lastPeriod} AND organization_id <> ALL(${staff}::uuid[])`,
      this.platform.runtime(),
      this.officeRows(staff),
    ]);

    const start = monthStart(now).getTime();
    const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    const elapsed = Math.max((now.getTime() - start) / (end - start), 1 / 31);
    const promptAll = k.input + k.cache_read + k.cache_write;
    const usedThisMonth = offices.filter((o) => o.usedMicros > 0);

    return {
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      runtime: { provider: runtime.provider, model: runtime.model, effort: runtime.effort, enabled: runtime.enabled, source: runtime.source },
      month: {
        period,
        costMicros: month.cost,
        requests: month.requests,
        offices: month.offices,
        lastMonthCostMicros: lastMonth.cost,
        /** This month's spend if the rest of it goes like the days so far. */
        projectedMicros: Math.round(month.cost / elapsed),
        cacheHitPct: pct(month.cache_read, month.input),
        madeUpRefs: month.made_up,
        ungroundedClaims: month.ungrounded,
        near: usedThisMonth.filter((o) => o.share !== null && o.share >= NEAR_LIMIT_PCT && o.share < 100).length,
        over: usedThisMonth.filter((o) => o.budgetMicros > 0 && o.usedMicros >= o.budgetMicros).length,
      },
      kpis: {
        costMicros: k.cost,
        prevCostMicros: k.prev_cost,
        /** Of costMicros, worked out from tokens at today's prices (requests made before costs were stored). */
        estimatedMicros: k.estimated,
        requests: k.requests,
        prevRequests: k.prev_requests,
        questions: q.questions,
        prevQuestions: q.prev_questions,
        chats: k.chats,
        prevChats: k.prev_chats,
        users: q.users,
        prevUsers: q.prev_users,
        offices: k.offices,
        prevOffices: k.prev_offices,
        costPerQuestionMicros: q.questions > 0 ? Math.round(k.cost / q.questions) : null,
        tokens: { input: k.input, output: k.output, cacheRead: k.cache_read, cacheWrite: k.cache_write, thinking: k.thinking },
        cacheHitPct: pct(k.cache_read, promptAll),
        refusals: k.refusals,
        cutOff: k.cut_off,
      },
      trend: trend.map((r) => ({ t: r.t.toISOString(), costMicros: r.cost, requests: r.requests, questions: r.questions })),
      byModel: byModel.map((m) => ({
        model: m.model ?? 'unknown',
        requests: m.requests,
        costMicros: m.cost,
        estimatedMicros: m.estimated,
        tokens: { input: m.input, output: m.output, cacheRead: m.cache_read, cacheWrite: m.cache_write },
      })),
      feedback: {
        up: fb.up,
        down: fb.down,
        prevUp: fb.prev_up,
        prevDown: fb.prev_down,
        helpfulPct: pct(fb.up, fb.up + fb.down),
        reasons: reasons.map((r) => ({ reason: r.reason ?? 'none', count: r.n })),
      },
      tools,
      topOffices: [...usedThisMonth].sort((a, b) => b.usedMicros - a.usedMicros).slice(0, 6),
    };
  }

  // ---------------------------------------------------------------- settings

  async settings() {
    const [runtime, prices] = await Promise.all([this.platform.runtime(), this.platform.prices()]);
    const updatedBy = runtime.updatedBy
      ? await this.prisma.user.findUnique({ where: { id: runtime.updatedBy }, select: { firstName: true, lastName: true, email: true } })
      : null;
    return {
      runtime: {
        ...runtime,
        updatedByName: updatedBy ? [updatedBy.firstName, updatedBy.lastName].filter(Boolean).join(' ') || updatedBy.email : null,
      },
      env: this.platform.envDefaults(),
      keys: { claude: this.platform.keyInfo('claude'), openai: this.platform.keyInfo('openai') },
      efforts: AI_EFFORTS,
      models: prices.map((p) => ({ provider: p.provider, model: p.model, label: p.label, inputUsd: p.inputUsd, outputUsd: p.outputUsd })),
      billing: {
        enforced: this.billing.enforcementEnabled,
        /** What every office gets while billing is off and no default is set. */
        fallbackDefaultMicros: UNENFORCED_ALLOWANCE_MICROS(),
        plans: PLAN_ORDER.map((p) => ({ plan: p, name: PLANS[p].name, budgetMicros: PLANS[p].limits.assistantMonthlyBudgetMicros })),
      },
    };
  }

  async updateSettings(auth: AuthContext, dto: UpdateAiSettingsDto) {
    const before = await this.platform.runtime();
    const prices = await this.platform.prices();
    const next = {
      enabled: dto.enabled ?? before.adminEnabled,
      provider: dto.provider ?? before.provider,
      claudeModel: dto.claudeModel ?? before.claudeModel,
      openaiModel: dto.openaiModel ?? before.openaiModel,
      effort: (dto.effort ?? before.effort) as AiEffort,
      defaultBudgetMicros: dto.defaultBudgetUsd === undefined ? before.defaultBudgetMicros : dto.defaultBudgetUsd === null ? null : usdToMicros(dto.defaultBudgetUsd),
    };

    // Only priced models can be picked, so every request can be costed and held to the allowances.
    for (const [provider, model, changed] of [
      ['claude', next.claudeModel, dto.claudeModel !== undefined],
      ['openai', next.openaiModel, dto.openaiModel !== undefined],
    ] as const) {
      if (changed && !prices.some((p) => p.provider === provider && p.model === model)) {
        throw new AppError('VALIDATION_ERROR', `"${model}" is not on the price list. Add its prices first, so its requests can be costed.`, undefined, 422);
      }
    }
    if (dto.provider && dto.provider !== before.provider && !this.platform.keyInfo(dto.provider).set) {
      const variable = this.platform.keyInfo(dto.provider).variable;
      throw new AppError('AI_KEY_MISSING', `${variable} is not set in the server's .env. Add it there first; no restart is needed.`, undefined, 422);
    }

    const changes = diff(
      {
        enabled: before.adminEnabled,
        provider: before.provider,
        claudeModel: before.claudeModel,
        openaiModel: before.openaiModel,
        effort: before.effort,
        defaultBudgetMicros: before.defaultBudgetMicros,
      },
      next,
    );
    if (Object.keys(changes).length === 0) return this.settings();

    const data = { ...next, defaultBudgetMicros: next.defaultBudgetMicros === null ? null : BigInt(next.defaultBudgetMicros), updatedBy: auth.userId };
    await this.prisma.$transaction(async (tx) => {
      await tx.aiPlatformSettings.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
      await this.audit.record(
        {
          orgId: auth.organizationId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'ai.settings_updated',
          entityType: 'ai_platform_settings',
          payload: { changes } as unknown as Prisma.InputJsonObject,
        },
        tx,
      );
    });
    this.platform.invalidate();
    this.logger.log(`AI settings changed by user ${auth.userId}: ${Object.keys(changes).join(', ')}`);
    return this.settings();
  }

  checkModel(provider: AiProvider, model: string) {
    return this.platform.checkModel(provider, model);
  }

  // ---------------------------------------------------------------- prices

  async prices() {
    const [rows, runtime] = await Promise.all([this.platform.prices(), this.platform.runtime()]);
    const usage = await this.prisma.$queryRaw<{ model: string; requests: number; last_at: Date | null }[]>`
      SELECT p.model, count(m.id)::int AS requests, max(m.created_at) AS last_at
        FROM ai_model_prices p
        LEFT JOIN assistant_messages m ON m.role = 'assistant' AND m.model LIKE p.model || '%' AND m.created_at >= now() - interval '30 days'
       GROUP BY p.model`;
    const used = new Map(usage.map((u) => [u.model, u]));
    return {
      prices: rows.map((r) => ({
        ...r,
        inUse: (r.provider === 'claude' && r.model === runtime.claudeModel) || (r.provider === 'openai' && r.model === runtime.openaiModel),
        active: r.provider === runtime.provider && r.model === runtime.model,
        requests30d: used.get(r.model)?.requests ?? 0,
        lastUsedAt: used.get(r.model)?.last_at?.toISOString() ?? null,
      })),
    };
  }

  async createPrice(auth: AuthContext, dto: CreateAiPriceDto) {
    longPromptPair(dto.longPromptTokens, dto.longPromptMultiplier);
    if (await this.prisma.aiModelPrice.findUnique({ where: { model: dto.model }, select: { id: true } })) {
      throw new AppError('CONFLICT', `"${dto.model}" is already on the price list.`, undefined, 409);
    }
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.aiModelPrice.create({
        data: {
          provider: dto.provider,
          model: dto.model,
          label: dto.label || null,
          inputUsd: dto.inputUsd,
          outputUsd: dto.outputUsd,
          cacheReadUsd: dto.cacheReadUsd ?? 0,
          cacheWriteUsd: dto.cacheWriteUsd ?? 0,
          cacheWrite1hUsd: dto.cacheWrite1hUsd ?? 0,
          longPromptTokens: dto.longPromptTokens ?? null,
          longPromptMultiplier: dto.longPromptMultiplier ?? null,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          orgId: auth.organizationId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'ai.price_added',
          entityType: 'ai_model_price',
          entityId: created.id,
          payload: { ...dto } as unknown as Prisma.InputJsonObject,
        },
        tx,
      );
      return created;
    });
    this.platform.invalidate();
    return { id: row.id, ...(await this.prices()) };
  }

  async updatePrice(auth: AuthContext, id: string, dto: UpdateAiPriceDto) {
    const current = (await this.platform.prices()).find((p) => p.id === id);
    if (!current) throw new AppError('NOT_FOUND', 'That model is not on the price list.', undefined, 404);
    const merged = {
      label: dto.label === undefined ? current.label : dto.label || null,
      inputUsd: dto.inputUsd ?? current.inputUsd,
      outputUsd: dto.outputUsd ?? current.outputUsd,
      cacheReadUsd: dto.cacheReadUsd ?? current.cacheReadUsd,
      cacheWriteUsd: dto.cacheWriteUsd ?? current.cacheWriteUsd,
      cacheWrite1hUsd: dto.cacheWrite1hUsd ?? current.cacheWrite1hUsd,
      longPromptTokens: dto.longPromptTokens === undefined ? current.longPromptTokens : dto.longPromptTokens,
      longPromptMultiplier: dto.longPromptMultiplier === undefined ? current.longPromptMultiplier : dto.longPromptMultiplier,
    };
    longPromptPair(merged.longPromptTokens, merged.longPromptMultiplier);
    const changes = diff(pickPrice(current), merged);
    if (Object.keys(changes).length === 0) return this.prices();
    await this.prisma.$transaction(async (tx) => {
      await tx.aiModelPrice.update({ where: { id }, data: merged });
      await this.audit.record(
        {
          orgId: auth.organizationId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'ai.price_updated',
          entityType: 'ai_model_price',
          entityId: id,
          payload: { model: current.model, changes } as unknown as Prisma.InputJsonObject,
        },
        tx,
      );
    });
    this.platform.invalidate();
    return this.prices();
  }

  async deletePrice(auth: AuthContext, id: string) {
    const [current, runtime] = await Promise.all([this.platform.prices().then((all) => all.find((p) => p.id === id)), this.platform.runtime()]);
    if (!current) throw new AppError('NOT_FOUND', 'That model is not on the price list.', undefined, 404);
    if ((current.provider === 'claude' && current.model === runtime.claudeModel) || (current.provider === 'openai' && current.model === runtime.openaiModel)) {
      throw new AppError('CONFLICT', `"${current.model}" is the selected ${current.provider === 'claude' ? 'Claude' : 'OpenAI'} model. Pick another model first.`, undefined, 409);
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.aiModelPrice.delete({ where: { id } });
      await this.audit.record(
        {
          orgId: auth.organizationId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'ai.price_removed',
          entityType: 'ai_model_price',
          entityId: id,
          payload: { model: current.model, provider: current.provider, ...pickPrice(current) } as unknown as Prisma.InputJsonObject,
        },
        tx,
      );
    });
    this.platform.invalidate();
    return this.prices();
  }

  // ---------------------------------------------------------------- offices

  async organizations(query: AiOrgQuery) {
    const staff = await this.dashboard.staffOrgIds();
    const all = await this.officeRows(staff);
    const counts: Record<AiOrgFilter, number> = { all: 0, active: 0, near: 0, over: 0, custom: 0, off: 0 };
    for (const o of all) for (const f of AI_ORG_FILTERS) if (matches(o, f)) counts[f]++;

    const needle = query.q.toLowerCase();
    const rows = all.filter((o) => matches(o, query.filter) && (!needle || o.name.toLowerCase().includes(needle) || o.id === query.q));
    const by: Record<AiOrgSort, (a: AiOrgRow, b: AiOrgRow) => number> = {
      spend: (a, b) => b.usedMicros - a.usedMicros,
      share: (a, b) => (b.share ?? -1) - (a.share ?? -1),
      requests: (a, b) => b.requests - a.requests,
      last: (a, b) => (b.lastUsedAt ?? '').localeCompare(a.lastUsedAt ?? ''),
      name: (a, b) => a.name.localeCompare(b.name),
    };
    rows.sort((a, b) => by[query.sort](a, b) || a.name.localeCompare(b.name));
    const pages = Math.max(1, Math.ceil(rows.length / query.pageSize));
    const page = Math.min(query.page, pages);
    return {
      period: currentPeriod(),
      nearLimitPct: NEAR_LIMIT_PCT,
      counts,
      total: rows.length,
      page,
      pageSize: query.pageSize,
      rows: rows.slice((page - 1) * query.pageSize, page * query.pageSize),
    };
  }

  async setOrgBudget(auth: AuthContext, orgId: string, monthlyBudgetUsd: number | null) {
    const org = await this.prisma.organization.findUnique({ where: { id: orgId }, select: { id: true, name: true } });
    if (!org) throw new AppError('NOT_FOUND', 'Organization not found.', undefined, 404);
    const micros = monthlyBudgetUsd === null ? null : usdToMicros(monthlyBudgetUsd);
    const before = await this.platform.adminBudgetMicros(orgId);
    if (before === micros) return this.officeRow(orgId);
    await this.prisma.$transaction(async (tx) => {
      await tx.organizationSetting.upsert({
        where: { orgId },
        create: { orgId, assistantAdminBudgetMicros: micros === null ? null : BigInt(micros) },
        update: { assistantAdminBudgetMicros: micros === null ? null : BigInt(micros) },
      });
      await this.audit.record(
        {
          orgId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'organization.assistant_budget_set_by_staff',
          entityType: 'organization',
          entityId: orgId,
          payload: { beforeMicros: before, afterMicros: micros },
        },
        tx,
      );
    });
    this.logger.log(`Assistant allowance of ${org.name} set to ${micros === null ? "the plan's" : `$${monthlyBudgetUsd}`} by user ${auth.userId}`);
    return this.officeRow(orgId);
  }

  private async officeRow(orgId: string): Promise<AiOrgRow | null> {
    return (await this.officeRows([], orgId))[0] ?? null;
  }

  /** Every customer office's assistant month, with its allowance resolved exactly as the assistant does. */
  private async officeRows(staff: string[], onlyOrgId?: string): Promise<AiOrgRow[]> {
    const now = new Date();
    const period = currentPeriod(now);
    const [runtime, rows] = await Promise.all([
      this.platform.runtime(),
      this.prisma.$queryRaw<
        {
          id: string;
          name: string;
          plan: SubscriptionPlan | null;
          status: SubscriptionStatus | null;
          past_due_since: Date | null;
          assistant: unknown;
          admin_budget: number | null;
          cost: number;
          requests: number;
          users: number;
          last_at: Date | null;
        }[]
      >`
        SELECT o.id, o.name, s.plan, s.status, s.past_due_since,
               os.assistant, os.assistant_admin_budget_micros::float8 AS admin_budget,
               coalesce(u.cost_micros, 0)::float8 AS cost, coalesce(u.requests, 0)::int AS requests,
               (SELECT count(DISTINCT t.user_id)::int FROM assistant_threads t
                 WHERE t.organization_id = o.id AND t.last_message_at >= ${monthStart(now)}) AS users,
               (SELECT max(m.created_at) FROM assistant_messages m WHERE m.organization_id = o.id AND m.role = 'assistant') AS last_at
          FROM organizations o
          LEFT JOIN subscriptions s ON s.organization_id = o.id
          LEFT JOIN org_settings os ON os.organization_id = o.id
          LEFT JOIN assistant_usage u ON u.organization_id = o.id AND u.period = ${period}
         WHERE o.id <> ALL(${staff.length ? staff : ['00000000-0000-0000-0000-000000000000']}::uuid[])
           ${onlyOrgId ? Prisma.sql`AND o.id = ${onlyOrgId}::uuid` : Prisma.empty}`,
    ]);
    const enforced = this.billing.enforcementEnabled;
    return rows.map((r) => {
      const access = resolveAccess(r.plan && r.status ? { plan: r.plan, status: r.status, pastDueSince: r.past_due_since } : null, now, this.billing.pastDueGraceDays);
      const office = assistantSettings(r.assistant);
      const officeLimitMicros = office.monthlyLimitUsd === null ? null : usdToMicros(office.monthlyLimitUsd);
      const budget = resolveBudget({
        enforced,
        planLimitMicros: PLANS[access.plan].limits.assistantMonthlyBudgetMicros,
        defaultBudgetMicros: runtime.defaultBudgetMicros,
        adminBudgetMicros: r.admin_budget,
        officeLimitMicros,
      });
      return {
        id: r.id,
        name: r.name,
        plan: PLANS[access.plan].name,
        officeEnabled: office.enabled,
        usedMicros: r.cost,
        requests: r.requests,
        ...budget,
        adminBudgetMicros: r.admin_budget,
        officeLimitMicros,
        share: pct(r.cost, budget.budgetMicros),
        users: r.users,
        lastUsedAt: r.last_at?.toISOString() ?? null,
      };
    });
  }
}

/**
 * Every model request (an assistant row) since `from`, with what it cost: the cost stored when it ran,
 * else worked out from its tokens at today's price of the longest matching model prefix (estimated).
 */
function pricedRequests(staff: string[], from: Date): Prisma.Sql {
  return Prisma.sql`
    SELECT m.created_at, m.organization_id, m.thread_id, m.model, m.stop_reason,
           m.input_tokens, m.output_tokens, m.cache_read_tokens, m.cache_write_tokens, m.thinking_tokens,
           m.cost_micros IS NULL AS estimated,
           coalesce(m.cost_micros::numeric,
                    ceil(m.input_tokens * p.input_usd + m.output_tokens * p.output_usd
                         + m.cache_read_tokens * p.cache_read_usd + m.cache_write_tokens * p.cache_write_usd),
                    0) AS cost
      FROM assistant_messages m
      LEFT JOIN LATERAL (
        SELECT * FROM ai_model_prices p
         WHERE m.cost_micros IS NULL AND m.model LIKE p.model || '%'
         ORDER BY length(p.model) DESC LIMIT 1
      ) p ON true
     WHERE m.role = 'assistant' AND m.organization_id <> ALL(${staff}::uuid[]) AND m.created_at >= ${from}`;
}

function matches(o: AiOrgRow, filter: AiOrgFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'active':
      return o.requests > 0;
    case 'near':
      return o.share !== null && o.share >= NEAR_LIMIT_PCT && o.share < 100;
    case 'over':
      return o.usedMicros > 0 && o.usedMicros >= o.budgetMicros;
    case 'custom':
      return o.adminBudgetMicros !== null;
    case 'off':
      return !o.officeEnabled || o.budgetMicros === 0;
  }
}

function longPromptPair(tokens: number | null | undefined, multiplier: number | null | undefined): void {
  if ((tokens == null) !== (multiplier == null)) {
    throw new AppError('VALIDATION_ERROR', 'Set both the long-prompt threshold and its multiplier, or neither.', undefined, 422);
  }
}

const pickPrice = (p: PriceRow) => ({
  label: p.label,
  inputUsd: p.inputUsd,
  outputUsd: p.outputUsd,
  cacheReadUsd: p.cacheReadUsd,
  cacheWriteUsd: p.cacheWriteUsd,
  cacheWrite1hUsd: p.cacheWrite1hUsd,
  longPromptTokens: p.longPromptTokens,
  longPromptMultiplier: p.longPromptMultiplier,
});

/** { field: { from, to } } for each field that changed. */
function diff<T extends Record<string, unknown>>(before: T, after: T): Record<string, { from: unknown; to: unknown }> {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) if (before[key] !== after[key]) out[key] = { from: before[key], to: after[key] };
  return out;
}
