import { Injectable, Logger } from '@nestjs/common';
import { AiKeyMode, AiUsageStatus, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { fullName } from '@/lead/lead-scope';
import type { AiErrorCategory } from '../platform/ai-errors';
import { promptTokens } from '../platform/pricing';
import type { TokenUsage } from '../providers/model-provider';

/** What asked the model. */
export type AiFeature = 'virtual_assistant' | 'chat_summary';

export interface UsageEventInput {
  orgId: string;
  userId: string;
  provider: string;
  model: string;
  feature: AiFeature;
  mode: AiKeyMode;
  status: AiUsageStatus;
  /** As the provider reported it; absent on a failure, which then records no tokens. */
  usage?: TokenUsage;
  costMicros?: number | null;
  errorCategory?: AiErrorCategory | null;
  /** The message this request was a step of (credit_charges.id), on RealtyVA's key. */
  chargeId?: string | null;
}

export type UsageScope = 'me' | 'organization';

export interface UsageQuery {
  scope: UsageScope;
  from: Date;
  to: Date;
}

/**
 * Tokens as the provider billed them. inputTokens is everything the model read, in three parts:
 * newInputTokens (read fresh, full price) + cacheReadTokens (reused from the provider's cache, much
 * cheaper) + cacheWriteTokens (stored in the cache for the next requests; Anthropic charges a little extra
 * once, OpenAI nothing). totalTokens = inputTokens + outputTokens.
 */
interface TokenTotals {
  requests: number;
  inputTokens: number;
  newInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface UsageSummary {
  scope: UsageScope;
  from: string;
  to: string;
  totals: TokenTotals & { successful: number; failed: number };
  byProvider: (TokenTotals & { provider: string })[];
  byModel: (TokenTotals & { provider: string; model: string })[];
  byMode: (TokenTotals & { mode: AiKeyMode })[];
  byFeature: (TokenTotals & { feature: string })[];
  /** Per day in the asked time zone, oldest first; days without requests are left out. */
  byDay: (TokenTotals & { day: string })[];
  /** Organization scope only: who used it, most tokens first (top 20). */
  byUser?: (TokenTotals & { userId: string | null; name: string })[];
}

export interface UsageHistoryRow {
  id: string;
  at: string;
  provider: string;
  model: string;
  feature: string;
  mode: AiKeyMode;
  status: AiUsageStatus;
  errorCategory: string | null;
  inputTokens: number;
  newInputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  totalTokens: number;
  /** Organization scope only. */
  user?: string | null;
}

const BY_USER_LIMIT = 20;

/**
 * One row per AI request (ai_usage_events): who, with whose key, which provider and model, and the tokens
 * the provider reported. Never the prompt or the answer. Writing a row never fails or slows the request
 * it describes beyond one insert: an error is logged and the answer goes on.
 */
@Injectable()
export class AiUsageLogService {
  private readonly logger = new Logger(AiUsageLogService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(event: UsageEventInput): Promise<void> {
    try {
      const u = event.usage;
      const input = u ? promptTokens(u) : 0;
      const output = u?.outputTokens ?? 0;
      await this.prisma.aiUsageEvent.create({
        data: {
          orgId: event.orgId,
          userId: event.userId,
          provider: event.provider.slice(0, 20),
          model: event.model.slice(0, 64),
          feature: event.feature,
          mode: event.mode,
          status: event.status,
          inputTokens: input,
          outputTokens: output,
          cacheReadTokens: u?.cacheReadTokens ?? 0,
          cacheWriteTokens: u ? u.cacheWriteTokens + u.cacheWrite1hTokens : 0,
          totalTokens: input + output,
          costMicros: event.mode === AiKeyMode.APP_KEY && typeof event.costMicros === 'number' ? event.costMicros : null,
          errorCategory: event.status === AiUsageStatus.FAILED ? (event.errorCategory ?? 'provider_error') : null,
          chargeId: event.mode === AiKeyMode.APP_KEY ? (event.chargeId ?? null) : null,
        },
      });
    } catch (error) {
      this.logger.error(`could not record AI usage for user ${event.userId}: ${(error as Error)?.message ?? String(error)}`);
    }
  }

  async summary(orgId: string, userId: string, q: UsageQuery, timeZone: string): Promise<UsageSummary> {
    const where = this.where(orgId, userId, q);
    const sum = { inputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, outputTokens: true, totalTokens: true } as const;
    const [all, byStatus, byProvider, byModel, byMode, byFeature, byDay, byUser] = await Promise.all([
      this.prisma.aiUsageEvent.aggregate({ where, _count: { _all: true }, _sum: sum }),
      this.prisma.aiUsageEvent.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.aiUsageEvent.groupBy({ by: ['provider'], where, _count: { _all: true }, _sum: sum }),
      this.prisma.aiUsageEvent.groupBy({ by: ['provider', 'model'], where, _count: { _all: true }, _sum: sum }),
      this.prisma.aiUsageEvent.groupBy({ by: ['mode'], where, _count: { _all: true }, _sum: sum }),
      this.prisma.aiUsageEvent.groupBy({ by: ['feature'], where, _count: { _all: true }, _sum: sum }),
      this.daily(orgId, userId, q, timeZone),
      q.scope === 'organization'
        ? this.prisma.aiUsageEvent.groupBy({ by: ['userId'], where, _count: { _all: true }, _sum: sum, orderBy: { _sum: { totalTokens: 'desc' } }, take: BY_USER_LIMIT })
        : Promise.resolve(null),
    ]);

    const totals = (g: { _count: { _all: number }; _sum: Partial<Record<keyof typeof sum, number | null>> }): TokenTotals =>
      tokenTotals(g._count._all, g._sum.inputTokens, g._sum.cacheReadTokens, g._sum.cacheWriteTokens, g._sum.outputTokens, g._sum.totalTokens);
    const byTokens = <T extends TokenTotals>(rows: T[]) => rows.sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests);
    const count = (s: AiUsageStatus) => byStatus.find((r) => r.status === s)?._count._all ?? 0;

    const summary: UsageSummary = {
      scope: q.scope,
      from: q.from.toISOString(),
      to: q.to.toISOString(),
      totals: { ...totals(all), successful: count(AiUsageStatus.SUCCESS), failed: count(AiUsageStatus.FAILED) },
      byProvider: byTokens(byProvider.map((r) => ({ provider: r.provider, ...totals(r) }))),
      byModel: byTokens(byModel.map((r) => ({ provider: r.provider, model: r.model, ...totals(r) }))),
      byMode: byTokens(byMode.map((r) => ({ mode: r.mode, ...totals(r) }))),
      byFeature: byTokens(byFeature.map((r) => ({ feature: r.feature, ...totals(r) }))),
      byDay,
    };
    if (byUser) {
      const names = await this.names(orgId, byUser.map((r) => r.userId));
      summary.byUser = byUser.map((r) => ({ userId: r.userId, name: r.userId ? (names.get(r.userId) ?? 'Former member') : 'Former member', ...totals(r) }));
    }
    return summary;
  }

  async history(
    orgId: string,
    userId: string,
    q: UsageQuery & { page: number; pageSize: number; mode?: AiKeyMode; status?: AiUsageStatus },
  ): Promise<{ items: UsageHistoryRow[]; page: number; pageSize: number; total: number; totalPages: number }> {
    const where: Prisma.AiUsageEventWhereInput = {
      ...this.where(orgId, userId, q),
      ...(q.mode ? { mode: q.mode } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.aiUsageEvent.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: {
          id: true,
          createdAt: true,
          userId: true,
          provider: true,
          model: true,
          feature: true,
          mode: true,
          status: true,
          errorCategory: true,
          inputTokens: true,
          outputTokens: true,
          cacheReadTokens: true,
          cacheWriteTokens: true,
          totalTokens: true,
        },
      }),
      this.prisma.aiUsageEvent.count({ where }),
    ]);
    const names = q.scope === 'organization' ? await this.names(orgId, rows.map((r) => r.userId)) : null;
    return {
      items: rows.map(({ userId: who, createdAt, ...r }) => ({
        ...r,
        newInputTokens: newInput(r.inputTokens, r.cacheReadTokens, r.cacheWriteTokens),
        at: createdAt.toISOString(),
        ...(names ? { user: who ? (names.get(who) ?? 'Former member') : 'Former member' } : {}),
      })),
      page: q.page,
      pageSize: q.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / q.pageSize)),
    };
  }

  /** Organization scope is the whole organization; otherwise only the user's own rows. orgId is always part of it. */
  private where(orgId: string, userId: string, q: UsageQuery): Prisma.AiUsageEventWhereInput {
    return { orgId, ...(q.scope === 'organization' ? {} : { userId }), createdAt: { gte: q.from, lt: q.to } };
  }

  private async daily(orgId: string, userId: string, q: UsageQuery, timeZone: string): Promise<(TokenTotals & { day: string })[]> {
    const who = q.scope === 'organization' ? Prisma.empty : Prisma.sql`AND "user_id" = ${userId}::uuid`;
    const rows = await this.prisma.$queryRaw<
      { day: string; requests: bigint; input: bigint | null; cache_read: bigint | null; cache_write: bigint | null; output: bigint | null; total: bigint | null }[]
    >(Prisma.sql`
      SELECT to_char(date_trunc('day', "created_at" AT TIME ZONE ${timeZone}), 'YYYY-MM-DD') AS day,
             count(*) AS requests, sum("input_tokens") AS input, sum("cache_read_tokens") AS cache_read,
             sum("cache_write_tokens") AS cache_write, sum("output_tokens") AS output, sum("total_tokens") AS total
        FROM "ai_usage_events"
       WHERE "organization_id" = ${orgId}::uuid ${who}
         AND "created_at" >= ${q.from} AND "created_at" < ${q.to}
       GROUP BY 1
       ORDER BY 1`);
    return rows.map((r) => ({
      day: r.day,
      ...tokenTotals(Number(r.requests), Number(r.input ?? 0), Number(r.cache_read ?? 0), Number(r.cache_write ?? 0), Number(r.output ?? 0), Number(r.total ?? 0)),
    }));
  }

  /** Everyone in the organization, by name, for the AI Usage member picker. */
  async members(orgId: string): Promise<{ id: string; name: string }[]> {
    const users = await this.prisma.user.findMany({ where: { orgId }, select: { id: true, firstName: true, lastName: true, email: true } });
    return users.map((u) => ({ id: u.id, name: fullName(u.firstName, u.lastName, u.email) })).sort((a, b) => a.name.localeCompare(b.name));
  }

  private async names(orgId: string, ids: (string | null)[]): Promise<Map<string, string>> {
    const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!wanted.length) return new Map();
    const users = await this.prisma.user.findMany({ where: { orgId, id: { in: wanted } }, select: { id: true, firstName: true, lastName: true, email: true } });
    return new Map(users.map((u) => [u.id, fullName(u.firstName, u.lastName, u.email)]));
  }
}

/** The input read fresh, at full price: all input less what came from or went into the cache. Never below 0. */
const newInput = (input: number, cacheRead: number, cacheWrite: number): number => Math.max(0, input - cacheRead - cacheWrite);

function tokenTotals(requests: number, input?: number | null, cacheRead?: number | null, cacheWrite?: number | null, output?: number | null, total?: number | null): TokenTotals {
  const inputTokens = input ?? 0;
  const cacheReadTokens = cacheRead ?? 0;
  const cacheWriteTokens = cacheWrite ?? 0;
  return {
    requests,
    inputTokens,
    newInputTokens: newInput(inputTokens, cacheReadTokens, cacheWriteTokens),
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens: output ?? 0,
    totalTokens: total ?? 0,
  };
}
