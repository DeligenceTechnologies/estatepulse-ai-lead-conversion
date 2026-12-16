import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService } from './admin-dashboard.service';

/** How many months back a report covers, this month included. */
export const REPORT_RANGES = [3, 6, 12] as const;
export type ReportRange = (typeof REPORT_RANGES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_MS = 60_000;
const CACHE_MAX = 32;
const TOP_ORGS = 50;

/*
 * Reports: how the customer base grows and uses RealtyVA, month by month, from live data. No money
 * (billing is not live) and no single lead. The staff organization is left out everywhere, and every
 * number is defined as on the dashboard and SMS & Calls:
 *  - an AI call is answered when its disposition is "connected"; the answer rate leaves out calls still live
 *  - a text is an outbound SMS; the delivery rate counts settled texts only (delivered or failed)
 *  - an office is ACTIVE in a month when, that month, a member signed in or did something (audit log),
 *    or RealtyVA placed a call or sent a text for it, or it asked the Virtual Assistant a question
 * Months are the admin's local months (`tz`).
 */

interface MonthRow {
  month: string;
  customers: number;
  new_customers: number;
  new_members: number;
  active_customers: number;
  calls: number;
  calls_settled: number;
  answered: number;
  talk_seconds: number;
  texts: number;
  delivered: number;
  failed: number;
  replies: number;
  questions: number;
  demos: number;
  tickets_opened: number;
  tickets_solved: number;
}
interface CohortRow { month: string; size: number; offset: number; active: number }
interface FunnelRow { signed_up: number; verified: number; connected: number; outreach: number; active: number }
interface OrgRow {
  id: string;
  name: string;
  status: string;
  created_at: Date;
  members: number;
  calls: number;
  calls_settled: number;
  answered: number;
  texts: number;
  delivered: number;
  failed: number;
  replies: number;
  questions: number;
  apps: number;
  active_months: number;
  last_sign_in: Date | null;
}

export type ReportsData = Awaited<ReturnType<AdminReportsService['build']>>;

const rate = (part: number, whole: number): number | null => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

@Injectable()
export class AdminReportsService {
  private readonly logger = new Logger(AdminReportsService.name);
  private readonly cache = new Map<string, { at: number; value: Promise<ReportsData> }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
  ) {}

  /** The reports for the last `months` months, from the short cache when fresh. A failed build is never cached. */
  reports(months: ReportRange, tz: string): Promise<ReportsData> {
    const key = `${months}|${tz}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const value = this.build(months, tz).catch((error: unknown) => {
      this.cache.delete(key);
      this.logger.error(`Reports (${key}) failed: ${(error as Error).message}`);
      throw error;
    });
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async build(months: ReportRange, tz: string) {
    const [{ since, now }] = await this.prisma.$queryRaw<{ since: Date; now: Date }[]>`
      SELECT ((date_trunc('month', now() AT TIME ZONE ${tz}) - ${months - 1}::int * interval '1 month') AT TIME ZONE ${tz}) AS since, now() AS now`;
    const ago30 = new Date(now.getTime() - 30 * DAY_MS);
    const staff = await this.dashboard.staffOrgIds();
    const customer = (column: string) => Prisma.sql`${Prisma.raw(column)} <> ALL(${staff}::uuid[])`;
    const month = (column: string) => Prisma.sql`date_trunc('month', ${Prisma.raw(column)} AT TIME ZONE ${tz})`;

    /** (org, local month) for every month an office was active, since `from`. */
    const activity = (from: Date) => Prisma.sql`
      SELECT organization_id AS org, ${month('created_at')} AS m FROM calls WHERE created_at >= ${from} AND ${customer('organization_id')}
      UNION
      SELECT organization_id, ${month('created_at')} FROM messages
       WHERE created_at >= ${from} AND channel = 'sms' AND direction = 'outbound' AND ${customer('organization_id')}
      UNION
      SELECT u.organization_id, ${month('s.created_at')} FROM user_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.created_at >= ${from} AND ${customer('u.organization_id')}
      UNION
      SELECT organization_id, ${month('last_login_at')} FROM users WHERE last_login_at >= ${from} AND ${customer('organization_id')}
      UNION
      SELECT organization_id, ${month('created_at')} FROM audit_logs
       WHERE created_at >= ${from} AND actor_type = 'user' AND organization_id IS NOT NULL AND ${customer('organization_id')}
      UNION
      SELECT organization_id, to_date(period || '-01', 'YYYY-MM-DD')::timestamp FROM assistant_usage
       WHERE requests > 0 AND period >= to_char(${from}::timestamptz AT TIME ZONE ${tz}, 'YYYY-MM') AND ${customer('organization_id')}`;

    const q = this.prisma;
    const [monthly, cohorts, [funnel], orgs] = await Promise.all([
      q.$queryRaw<MonthRow[]>`
        WITH b AS (
          SELECT generate_series(date_trunc('month', ${since}::timestamptz AT TIME ZONE ${tz}), ${month('now()')}, interval '1 month') AS m
        ),
        act AS (${activity(since)}),
        nc AS (SELECT ${month('created_at')} AS m, count(*)::int AS n FROM organizations WHERE created_at >= ${since} AND ${customer('id')} GROUP BY 1),
        nm AS (SELECT ${month('created_at')} AS m, count(*)::int AS n FROM users WHERE created_at >= ${since} AND ${customer('organization_id')} GROUP BY 1),
        ac AS (SELECT m, count(DISTINCT org)::int AS n FROM act GROUP BY 1),
        ca AS (
          SELECT ${month('created_at')} AS m, count(*)::int AS n,
                 count(*) FILTER (WHERE status NOT IN ('queued', 'ringing', 'in_progress'))::int AS settled,
                 count(*) FILTER (WHERE disposition = 'connected')::int AS answered,
                 coalesce(sum(duration_seconds), 0)::float8 AS seconds
            FROM calls WHERE created_at >= ${since} AND ${customer('organization_id')} GROUP BY 1
        ),
        tx AS (
          SELECT ${month('created_at')} AS m,
                 count(*) FILTER (WHERE direction = 'outbound')::int AS sent,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered')::int AS delivered,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed')::int AS failed,
                 count(*) FILTER (WHERE direction = 'inbound')::int AS replies
            FROM messages WHERE created_at >= ${since} AND channel = 'sms' AND ${customer('organization_id')} GROUP BY 1
        ),
        qs AS (
          SELECT to_date(period || '-01', 'YYYY-MM-DD')::timestamp AS m, sum(requests)::int AS n FROM assistant_usage
           WHERE ${customer('organization_id')} GROUP BY 1
        ),
        de AS (SELECT ${month('created_at')} AS m, count(*)::int AS n FROM demo_call_requests WHERE created_at >= ${since} GROUP BY 1),
        tk AS (SELECT ${month('created_at')} AS m, count(*)::int AS n FROM support_tickets WHERE created_at >= ${since} GROUP BY 1),
        ts AS (SELECT ${month('resolved_at')} AS m, count(*)::int AS n FROM support_tickets WHERE resolved_at >= ${since} GROUP BY 1)
        SELECT to_char(b.m, 'YYYY-MM') AS month,
               (SELECT count(*)::int FROM organizations o WHERE ${customer('o.id')} AND (o.created_at AT TIME ZONE ${tz}) < b.m + interval '1 month') AS customers,
               coalesce(nc.n, 0) AS new_customers, coalesce(nm.n, 0) AS new_members, coalesce(ac.n, 0) AS active_customers,
               coalesce(ca.n, 0) AS calls, coalesce(ca.settled, 0) AS calls_settled, coalesce(ca.answered, 0) AS answered, coalesce(ca.seconds, 0) AS talk_seconds,
               coalesce(tx.sent, 0) AS texts, coalesce(tx.delivered, 0) AS delivered, coalesce(tx.failed, 0) AS failed, coalesce(tx.replies, 0) AS replies,
               coalesce(qs.n, 0) AS questions, coalesce(de.n, 0) AS demos, coalesce(tk.n, 0) AS tickets_opened, coalesce(ts.n, 0) AS tickets_solved
          FROM b
          LEFT JOIN nc USING (m) LEFT JOIN nm USING (m) LEFT JOIN ac USING (m) LEFT JOIN ca USING (m) LEFT JOIN tx USING (m)
          LEFT JOIN qs USING (m) LEFT JOIN de USING (m) LEFT JOIN tk USING (m) LEFT JOIN ts USING (m)
         ORDER BY b.m`,

      // Each signup month's offices, and how many of them were active 0, 1, 2… months later.
      q.$queryRaw<CohortRow[]>`
        WITH act AS (${activity(since)}),
        c AS (SELECT id AS org, ${month('created_at')} AS cm FROM organizations WHERE created_at >= ${since} AND ${customer('id')})
        SELECT to_char(c.cm, 'YYYY-MM') AS month, k AS "offset", count(DISTINCT c.org)::int AS size,
               count(DISTINCT a.org)::int AS active
          FROM c
         CROSS JOIN generate_series(0, ${months - 1}::int) AS k
          LEFT JOIN act a ON a.org = c.org AND a.m = c.cm + k * interval '1 month'
         WHERE c.cm + k * interval '1 month' <= ${month('now()')}
         GROUP BY c.cm, k
         ORDER BY c.cm, k`,

      // Offices that signed up in the range, and how far each got.
      q.$queryRaw<FunnelRow[]>`
        WITH o AS (SELECT id FROM organizations WHERE created_at >= ${since} AND ${customer('id')}),
        f AS (
          SELECT o.id,
                 EXISTS (SELECT 1 FROM users u WHERE u.organization_id = o.id AND u.email_verified_at IS NOT NULL) AS verified,
                 EXISTS (SELECT 1 FROM integration_connections ic WHERE ic.organization_id = o.id) AS connected,
                 (EXISTS (SELECT 1 FROM calls c WHERE c.organization_id = o.id)
                   OR EXISTS (SELECT 1 FROM messages m WHERE m.organization_id = o.id AND m.channel = 'sms' AND m.direction = 'outbound')) AS outreach,
                 EXISTS (SELECT 1 FROM (${activity(ago30)}) a WHERE a.org = o.id) AS active
            FROM o
        )
        SELECT count(*)::int AS signed_up,
               count(*) FILTER (WHERE verified)::int AS verified,
               count(*) FILTER (WHERE verified AND connected)::int AS connected,
               count(*) FILTER (WHERE verified AND connected AND outreach)::int AS outreach,
               count(*) FILTER (WHERE verified AND connected AND outreach AND active)::int AS active
          FROM f`,

      // Every office's usage over the range, busiest first.
      q.$queryRaw<OrgRow[]>`
        WITH act AS (${activity(since)}),
        ca AS (
          SELECT organization_id AS id, count(*)::int AS calls,
                 count(*) FILTER (WHERE status NOT IN ('queued', 'ringing', 'in_progress'))::int AS settled,
                 count(*) FILTER (WHERE disposition = 'connected')::int AS answered
            FROM calls WHERE created_at >= ${since} GROUP BY 1
        ),
        tx AS (
          SELECT organization_id AS id,
                 count(*) FILTER (WHERE direction = 'outbound')::int AS sent,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered')::int AS delivered,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed')::int AS failed,
                 count(*) FILTER (WHERE direction = 'inbound')::int AS replies
            FROM messages WHERE created_at >= ${since} AND channel = 'sms' GROUP BY 1
        ),
        qs AS (
          SELECT organization_id AS id, sum(requests)::int AS n FROM assistant_usage
           WHERE period >= to_char(${since}::timestamptz AT TIME ZONE ${tz}, 'YYYY-MM') GROUP BY 1
        ),
        am AS (SELECT org AS id, count(DISTINCT m)::int AS n FROM act GROUP BY 1)
        SELECT o.id, o.name, o.status::text AS status, o.created_at,
               (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id AND u.status = 'active') AS members,
               coalesce(ca.calls, 0) AS calls, coalesce(ca.settled, 0) AS calls_settled, coalesce(ca.answered, 0) AS answered,
               coalesce(tx.sent, 0) AS texts, coalesce(tx.delivered, 0) AS delivered, coalesce(tx.failed, 0) AS failed, coalesce(tx.replies, 0) AS replies,
               coalesce(qs.n, 0) AS questions,
               (SELECT count(*)::int FROM integration_connections ic WHERE ic.organization_id = o.id AND ic.status = 'connected') AS apps,
               coalesce(am.n, 0) AS active_months,
               (SELECT max(u.last_login_at) FROM users u WHERE u.organization_id = o.id) AS last_sign_in
          FROM organizations o
          LEFT JOIN ca ON ca.id = o.id LEFT JOIN tx ON tx.id = o.id LEFT JOIN qs ON qs.id = o.id LEFT JOIN am ON am.id = o.id
         WHERE ${customer('o.id')}
         ORDER BY coalesce(ca.calls, 0) + coalesce(tx.sent, 0) + coalesce(qs.n, 0) DESC, coalesce(am.n, 0) DESC, o.name
         LIMIT ${TOP_ORGS}`,
    ]);

    const sum = (k: keyof MonthRow) => monthly.reduce((n, r) => n + Number(r[k]), 0);
    const last = monthly[monthly.length - 1];
    const prev = monthly[monthly.length - 2];

    // One row per signup month, with the share active at each month since (null: not reached yet).
    const cohortMap = new Map<string, { month: string; size: number; active: (number | null)[] }>();
    for (const r of cohorts) {
      const row = cohortMap.get(r.month) ?? { month: r.month, size: r.size, active: Array<number | null>(months).fill(null) };
      row.active[r.offset] = rate(r.active, r.size);
      cohortMap.set(r.month, row);
    }

    return {
      generatedAt: now.toISOString(),
      months,
      timeZone: tz,
      totals: {
        customers: last?.customers ?? 0,
        newCustomers: sum('new_customers'),
        newMembers: sum('new_members'),
        activeThisMonth: last?.active_customers ?? 0,
        activeLastMonth: prev?.active_customers ?? null,
        activeSharePct: rate(last?.active_customers ?? 0, last?.customers ?? 0),
        calls: sum('calls'),
        answeredPct: rate(sum('answered'), sum('calls_settled')),
        talkMinutes: Math.round(sum('talk_seconds') / 60),
        texts: sum('texts'),
        deliveredPct: rate(sum('delivered'), sum('delivered') + sum('failed')),
        replies: sum('replies'),
        questions: sum('questions'),
        demos: sum('demos'),
        ticketsOpened: sum('tickets_opened'),
        ticketsSolved: sum('tickets_solved'),
      },
      monthly: monthly.map((r) => ({
        month: r.month,
        customers: r.customers,
        newCustomers: r.new_customers,
        newMembers: r.new_members,
        activeCustomers: r.active_customers,
        calls: r.calls,
        answeredPct: rate(r.answered, r.calls_settled),
        talkMinutes: Math.round(Number(r.talk_seconds) / 60),
        texts: r.texts,
        deliveredPct: rate(r.delivered, r.delivered + r.failed),
        replies: r.replies,
        questions: r.questions,
        demos: r.demos,
        ticketsOpened: r.tickets_opened,
        ticketsSolved: r.tickets_solved,
      })),
      cohorts: [...cohortMap.values()],
      funnel: [
        { key: 'signed_up', label: 'Signed up', count: funnel?.signed_up ?? 0 },
        { key: 'verified', label: 'Verified email', count: funnel?.verified ?? 0 },
        { key: 'connected', label: 'Connected an app', count: funnel?.connected ?? 0 },
        { key: 'outreach', label: 'First call or text', count: funnel?.outreach ?? 0 },
        { key: 'active', label: 'Active in last 30 days', count: funnel?.active ?? 0 },
      ],
      organizations: orgs.map((o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        createdAt: o.created_at.toISOString(),
        members: o.members,
        calls: o.calls,
        answeredPct: rate(o.answered, o.calls_settled),
        texts: o.texts,
        deliveredPct: rate(o.delivered, o.delivered + o.failed),
        replies: o.replies,
        questions: o.questions,
        apps: o.apps,
        activeMonths: o.active_months,
        lastSignInAt: o.last_sign_in?.toISOString() ?? null,
      })),
    };
  }
}
