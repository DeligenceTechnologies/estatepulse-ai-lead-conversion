import { Injectable, Logger } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/common/prisma/prisma.service';
import { TELNYX_API } from '@/telnyx/telnyx-api';
import type { DashboardRange } from './admin-dashboard.service';

const DAY_MS = 24 * 60 * 60 * 1000;
const BALANCE_TTL_MS = 60_000;

interface StatsRow {
  requests: number;
  requests_prev: number;
  visitors: number;
  placed: number;
  placed_prev: number;
  failed: number;
  refused: number;
  answered: number;
  talk_seconds: number;
  avg_talk_seconds: number | null;
  in_progress: number;
  placed_today_utc: number;
}
interface ReasonRow { reason: string; n: number }
interface TrendRow { at: string; requests: number; placed: number; answered: number }
interface RecentRow {
  id: string;
  created_at: Date;
  first_name: string | null;
  last_name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  outcome: string;
  refusal_reason: string | null;
  answered_at: Date | null;
  ended_at: Date | null;
  duration_seconds: number | null;
  hangup_cause: string | null;
}

export interface TelnyxBalance {
  balance: number;
  availableCredit: number | null;
  creditLimit: number | null;
  currency: string;
}

/** The full list's status tabs. Bots (the hidden form field) are never listed. */
export const DEMO_STATUSES = ['all', 'answered', 'not_answered', 'in_progress', 'refused', 'failed'] as const;
export type DemoStatus = (typeof DEMO_STATUSES)[number];
export const DEMO_PAGE_SIZES = [10, 25, 50, 100] as const;

export interface DemoListQuery {
  page: number;
  pageSize: number;
  status: DemoStatus;
  /** Name, company, email or phone digits. */
  q: string;
  /** 1, 7, 30, 90, or null for all time. */
  days: DashboardRange | null;
  tz: string;
}

const pctChange = (cur: number, prev: number): number | null => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

/**
 * The homepage "Call me now" demo for the admin console: who tried it, how many calls went out on
 * RealtyVA's own Telnyx account (DEMO_TELNYX_API_KEY), how long people talked, and that account's
 * balance. Same range rules as the dashboard: local days in `tz`, compared with the stretch before.
 */
@Injectable()
export class AdminDemoCallsService {
  private readonly logger = new Logger(AdminDemoCallsService.name);
  private balanceCache: { at: number; value: TelnyxBalance | null; error: string | null } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async overview(days: DashboardRange, tz: string) {
    const now = new Date();
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    const prevEnd = new Date(now.getTime() - days * DAY_MS);
    const unit = days === 1 ? 'hour' : 'day';
    // The daily cap is counted per UTC day in Redis (demo-call:day:YYYY-MM-DD); "used today" follows it.
    const utcDayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

    const [[stats], reasons, trend, recent, balance] = await Promise.all([
      this.prisma.$queryRaw<StatsRow[]>`
        SELECT count(*) FILTER (WHERE created_at >= ${since})::int AS requests,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS requests_prev,
               count(DISTINCT ip_hash) FILTER (WHERE created_at >= ${since} AND refusal_reason IS DISTINCT FROM 'bot')::int AS visitors,
               count(*) FILTER (WHERE created_at >= ${since} AND outcome = 'placed')::int AS placed,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd} AND outcome = 'placed')::int AS placed_prev,
               count(*) FILTER (WHERE created_at >= ${since} AND outcome = 'failed')::int AS failed,
               count(*) FILTER (WHERE created_at >= ${since} AND outcome = 'refused')::int AS refused,
               count(*) FILTER (WHERE created_at >= ${since} AND answered_at IS NOT NULL)::int AS answered,
               coalesce(sum(duration_seconds) FILTER (WHERE created_at >= ${since}), 0)::float8 AS talk_seconds,
               avg(duration_seconds) FILTER (WHERE created_at >= ${since} AND answered_at IS NOT NULL AND ended_at IS NOT NULL)::float8 AS avg_talk_seconds,
               -- Dialed in the last hour and no hang-up yet: ringing or talking now.
               count(*) FILTER (WHERE outcome = 'placed' AND ended_at IS NULL AND created_at >= now() - interval '1 hour')::int AS in_progress,
               count(*) FILTER (WHERE created_at >= ${utcDayStart} AND outcome = 'placed')::int AS placed_today_utc
          FROM demo_call_requests
         WHERE created_at >= least(${prevSince}::timestamptz, ${utcDayStart}::timestamptz)`,

      this.prisma.$queryRaw<ReasonRow[]>`
        SELECT refusal_reason AS reason, count(*)::int AS n
          FROM demo_call_requests
         WHERE created_at >= ${since} AND outcome = 'refused' AND refusal_reason IS NOT NULL
         GROUP BY 1
         ORDER BY 2 DESC`,

      this.prisma.$queryRaw<TrendRow[]>`
        WITH b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, now() AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        r AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t,
                 count(*)::int AS requests,
                 count(*) FILTER (WHERE outcome = 'placed')::int AS placed,
                 count(*) FILTER (WHERE answered_at IS NOT NULL)::int AS answered
            FROM demo_call_requests
           WHERE created_at >= ${since}
           GROUP BY 1
        )
        SELECT to_char(b.t, 'YYYY-MM-DD"T"HH24:MI') AS at,
               coalesce(r.requests, 0) AS requests, coalesce(r.placed, 0) AS placed, coalesce(r.answered, 0) AS answered
          FROM b LEFT JOIN r USING (t)
         ORDER BY b.t`,

      // Bots (the hidden field) are left out of the list: nobody follows up on them.
      this.prisma.$queryRaw<RecentRow[]>`
        SELECT id, created_at, first_name, last_name, company, email, phone, outcome::text AS outcome, refusal_reason,
               answered_at, ended_at, duration_seconds, hangup_cause
          FROM demo_call_requests
         WHERE created_at >= ${since} AND refusal_reason IS DISTINCT FROM 'bot'
         ORDER BY created_at DESC
         LIMIT 5`,

      this.balance(),
    ]);

    const dailyLimit = Number(this.config.get('DEMO_CALL_DAILY_LIMIT') ?? 50);

    return {
      generatedAt: now.toISOString(),
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      configured: !!this.config.get<string>('DEMO_TELNYX_API_KEY')?.trim(),
      requests: stats.requests,
      requestsChangePct: pctChange(stats.requests, stats.requests_prev),
      visitors: stats.visitors,
      placed: stats.placed,
      placedChangePct: pctChange(stats.placed, stats.placed_prev),
      failed: stats.failed,
      refused: stats.refused,
      refusedBy: reasons.map((r) => ({ reason: r.reason, count: r.n })),
      answered: stats.answered,
      answerRatePct: stats.placed ? (stats.answered / stats.placed) * 100 : null,
      talkMinutes: Math.round(stats.talk_seconds / 60),
      avgTalkSeconds: stats.avg_talk_seconds === null ? null : Math.round(stats.avg_talk_seconds),
      inProgress: stats.in_progress,
      today: { placed: stats.placed_today_utc, limit: dailyLimit },
      balance: balance.value,
      balanceError: balance.error,
      trend,
      recent: recent.map((r) => ({
        id: r.id,
        createdAt: r.created_at.toISOString(),
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || null,
        company: r.company,
        email: r.email,
        phone: r.phone,
        outcome: r.outcome,
        reason: r.refusal_reason,
        answered: !!r.answered_at,
        ended: !!r.ended_at,
        durationSeconds: r.duration_seconds,
        hangupCause: r.hangup_cause,
      })),
    };
  }

  /** Every request, newest first, a page at a time, with the count behind each status tab. */
  async list(query: DemoListQuery) {
    const since = query.days === null ? null : await this.rangeStart(query.days, query.tz);
    // `not: 'bot'` alone would also drop rows with no reason (SQL NULL), i.e. every dialed call.
    const notBot: Prisma.DemoCallRequestWhereInput = { OR: [{ refusalReason: null }, { refusalReason: { not: 'bot' } }] };
    const inRange: Prisma.DemoCallRequestWhereInput = since ? { createdAt: { gte: since } } : {};
    const where = (status: DemoStatus): Prisma.DemoCallRequestWhereInput => ({
      AND: [notBot, inRange, this.search(query.q), this.status(status)],
    });

    const skip = (query.page - 1) * query.pageSize;
    const [rows, ...counts] = await Promise.all([
      this.prisma.demoCallRequest.findMany({
        where: where(query.status),
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.pageSize,
      }),
      ...DEMO_STATUSES.map((s) => this.prisma.demoCallRequest.count({ where: where(s) })),
    ]);
    const tabCounts = Object.fromEntries(DEMO_STATUSES.map((s, i) => [s, counts[i]])) as Record<DemoStatus, number>;
    const total = tabCounts[query.status];

    return {
      items: rows.map((r) => ({
        id: r.id,
        createdAt: r.createdAt.toISOString(),
        firstName: r.firstName,
        lastName: r.lastName,
        name: [r.firstName, r.lastName].filter(Boolean).join(' ') || null,
        company: r.company,
        email: r.email,
        phone: r.phone,
        outcome: r.outcome,
        reason: r.refusalReason,
        answered: !!r.answeredAt,
        ended: !!r.endedAt,
        answeredAt: r.answeredAt?.toISOString() ?? null,
        endedAt: r.endedAt?.toISOString() ?? null,
        durationSeconds: r.durationSeconds,
        hangupCause: r.hangupCause,
        callControlId: r.callControlId,
        visitorId: r.ipHash ? r.ipHash.slice(0, 10) : null,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / query.pageSize)),
      counts: tabCounts,
      range: { days: query.days, since: since?.toISOString() ?? null },
    };
  }

  private status(status: DemoStatus): Prisma.DemoCallRequestWhereInput {
    switch (status) {
      case 'answered':
        return { answeredAt: { not: null } };
      case 'not_answered':
        return { outcome: 'placed', answeredAt: null, endedAt: { not: null } };
      case 'in_progress':
        // No hang-up yet, dialed in the last hour: ringing or talking now.
        return { outcome: 'placed', endedAt: null, createdAt: { gte: new Date(Date.now() - 3_600_000) } };
      case 'refused':
        return { outcome: 'refused' };
      case 'failed':
        return { outcome: 'failed' };
      default:
        return {};
    }
  }

  private search(raw: string): Prisma.DemoCallRequestWhereInput {
    const q = raw.trim().replace(/\s+/g, ' ').slice(0, 100);
    if (!q) return {};
    const digits = q.replace(/\D/g, '');
    if (digits.length >= 3 && /^[\d\s()+.-]+$/.test(q)) return { phone: { contains: digits } };
    const c = (v: string) => ({ contains: v, mode: 'insensitive' as const });
    return {
      AND: q.split(' ').slice(0, 5).map((w) => ({
        OR: [{ firstName: c(w) }, { lastName: c(w) }, { company: c(w) }, { email: c(w) }],
      })),
    };
  }

  private async rangeStart(days: DashboardRange, tz: string): Promise<Date> {
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    return since;
  }

  /** The demo Telnyx account's balance (GET /v2/balance), cached for a minute. Never throws. */
  private async balance(): Promise<{ value: TelnyxBalance | null; error: string | null }> {
    if (this.balanceCache && Date.now() - this.balanceCache.at < BALANCE_TTL_MS) return this.balanceCache;
    const apiKey = this.config.get<string>('DEMO_TELNYX_API_KEY')?.trim();
    let result: { value: TelnyxBalance | null; error: string | null };
    if (!apiKey) {
      result = { value: null, error: 'DEMO_TELNYX_API_KEY is not set' };
    } else {
      try {
        const res = await fetch(`${TELNYX_API}/balance`, {
          headers: { Authorization: `Bearer ${apiKey}` },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) throw new Error(`Telnyx answered ${res.status}`);
        const json = (await res.json()) as {
          data?: { balance?: string; available_credit?: string; credit_limit?: string; currency?: string };
        };
        const num = (v: string | undefined) => (v === undefined || v === null || v === '' ? null : Number(v));
        const balance = num(json.data?.balance);
        if (balance === null || !Number.isFinite(balance)) throw new Error('Telnyx sent no balance');
        result = {
          value: {
            balance,
            availableCredit: num(json.data?.available_credit),
            creditLimit: num(json.data?.credit_limit),
            currency: json.data?.currency || 'USD',
          },
          error: null,
        };
      } catch (error) {
        this.logger.warn(`Telnyx balance unavailable: ${(error as Error).message}`);
        result = { value: null, error: 'Could not read the Telnyx balance' };
      }
    }
    this.balanceCache = { at: Date.now(), ...result };
    return result;
  }
}
