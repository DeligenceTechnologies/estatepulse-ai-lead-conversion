import { Injectable } from '@nestjs/common';
import type { Prisma, SecurityEventKind } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService, type DashboardRange } from './admin-dashboard.service';

const DAY_MS = 86_400_000;
const KINDS: SecurityEventKind[] = ['login_failed', 'login_blocked', 'rate_limited', 'admin_denied', 'bad_signature', 'probe', 'password_reset'];
/** Demo-call refusals that point at abuse rather than a typo. */
const DEMO_ABUSE = ['bot', 'captcha', 'ip_limit', 'number_limit'];

export const SECURITY_PAGE_SIZES = [10, 25, 50, 100] as const;
export const SECURITY_KINDS = KINDS;

const pctChange = (cur: number, prev: number): number | null => (prev > 0 ? ((cur - prev) / prev) * 100 : null);

interface TrafficRow {
  visitors: number;
  visitors_prev: number;
  views: number;
  views_prev: number;
  home_visitors: number;
  home_visitors_prev: number;
  bot_views: number;
  signed_in_visitors: number;
}
interface DimRow { dim: string; label: string; visitors: number; views: number }
interface KindRow { kind: SecurityEventKind; n: number; n_prev: number; n_hour: number; n_day: number }

export interface SecurityListQuery {
  page: number;
  pageSize: number;
  kind: SecurityEventKind | null;
  /** An address, email or path. */
  q: string;
  days: DashboardRange | null;
  tz: string;
}

/**
 * The admin console's Site activity: who visits the website (site_visits), what accounts do
 * (sign-ups, sign-ins) and what looks like misuse (security_events, demo-call abuse), with a
 * plain status for "is anything wrong right now". Same range rules as the dashboard.
 */
@Injectable()
export class AdminActivityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
  ) {}

  async overview(days: DashboardRange, tz: string) {
    const now = new Date();
    const since = await this.rangeStart(days, tz);
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    const prevEnd = new Date(now.getTime() - days * DAY_MS);
    const unit = days === 1 ? 'hour' : 'day';
    const hourAgo = new Date(now.getTime() - 3_600_000);
    const dayAgo = new Date(now.getTime() - DAY_MS);
    const staff = await this.dashboard.staffOrgIds();

    const [[traffic], [live], trend, pages, dims, [accounts], kinds, [demo], ips] = await Promise.all([
      // A visitor hash changes every UTC day, so distinct hashes are visitors per day, summed: the usual way to count without cookies.
      this.prisma.$queryRaw<TrafficRow[]>`
        SELECT count(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${since} AND NOT is_bot)::int AS visitors,
               count(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd} AND NOT is_bot)::int AS visitors_prev,
               count(*) FILTER (WHERE created_at >= ${since} AND NOT is_bot)::int AS views,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd} AND NOT is_bot)::int AS views_prev,
               count(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${since} AND NOT is_bot AND path = '/')::int AS home_visitors,
               count(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd} AND NOT is_bot AND path = '/')::int AS home_visitors_prev,
               count(*) FILTER (WHERE created_at >= ${since} AND is_bot)::int AS bot_views,
               count(DISTINCT visitor_hash) FILTER (WHERE created_at >= ${since} AND NOT is_bot AND signed_in)::int AS signed_in_visitors
          FROM site_visits
         WHERE created_at >= ${prevSince}`,

      this.prisma.$queryRaw<{ visitors: number; pages: { path: string; visitors: number }[] | null }[]>`
        WITH r AS (
          SELECT path, visitor_hash FROM site_visits WHERE created_at >= now() - interval '5 minutes' AND NOT is_bot
        )
        SELECT (SELECT count(DISTINCT visitor_hash) FROM r)::int AS visitors,
               (SELECT json_agg(p) FROM (SELECT path, count(DISTINCT visitor_hash)::int AS visitors FROM r GROUP BY path ORDER BY 2 DESC LIMIT 5) p) AS pages`,

      this.prisma.$queryRaw<{ at: string; visitors: number; views: number; threats: number }[]>`
        WITH b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, now() AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        v AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t,
                 count(DISTINCT visitor_hash)::int AS visitors, count(*)::int AS views
            FROM site_visits WHERE created_at >= ${since} AND NOT is_bot GROUP BY 1
        ),
        s AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, sum(count)::int AS threats
            FROM security_events WHERE created_at >= ${since} AND kind <> 'password_reset' GROUP BY 1
        )
        SELECT to_char(b.t, 'YYYY-MM-DD"T"HH24:MI') AS at,
               coalesce(v.visitors, 0) AS visitors, coalesce(v.views, 0) AS views, coalesce(s.threats, 0) AS threats
          FROM b LEFT JOIN v USING (t) LEFT JOIN s USING (t)
         ORDER BY b.t`,

      this.prisma.$queryRaw<{ path: string; visitors: number; views: number }[]>`
        SELECT path, count(DISTINCT visitor_hash)::int AS visitors, count(*)::int AS views
          FROM site_visits
         WHERE created_at >= ${since} AND NOT is_bot
         GROUP BY path
         ORDER BY 2 DESC, 3 DESC
         LIMIT 10`,

      this.prisma.$queryRaw<DimRow[]>`
        WITH r AS (SELECT * FROM site_visits WHERE created_at >= ${since} AND NOT is_bot),
        d AS (
          SELECT 'source' AS dim, coalesce(utm_source, referrer_host, 'Direct') AS label, visitor_hash FROM r
          UNION ALL SELECT 'device', device, visitor_hash FROM r
          UNION ALL SELECT 'browser', browser, visitor_hash FROM r
          UNION ALL SELECT 'os', os, visitor_hash FROM r
          UNION ALL SELECT 'place', coalesce(country, time_zone, 'Unknown'), visitor_hash FROM r
        ),
        g AS (
          SELECT dim, label, count(DISTINCT visitor_hash)::int AS visitors, count(*)::int AS views,
                 row_number() OVER (PARTITION BY dim ORDER BY count(DISTINCT visitor_hash) DESC, label) AS n
            FROM d GROUP BY dim, label
        )
        SELECT dim, label, visitors, views FROM g WHERE n <= 8 ORDER BY dim, n`,

      this.prisma.$queryRaw<{ signups: number; signups_prev: number; signins: number; signins_prev: number; active: number }[]>`
        SELECT (SELECT count(*) FROM users WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${since})::int AS signups,
               (SELECT count(*) FROM users WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS signups_prev,
               (SELECT count(*) FROM user_sessions s JOIN users u ON u.id = s.user_id
                 WHERE u.organization_id <> ALL(${staff}::uuid[]) AND s.created_at >= ${since})::int AS signins,
               (SELECT count(*) FROM user_sessions s JOIN users u ON u.id = s.user_id
                 WHERE u.organization_id <> ALL(${staff}::uuid[]) AND s.created_at >= ${prevSince} AND s.created_at < ${prevEnd})::int AS signins_prev,
               (SELECT count(DISTINCT s.user_id) FROM user_sessions s JOIN users u ON u.id = s.user_id
                 WHERE u.organization_id <> ALL(${staff}::uuid[]) AND s.last_seen_at >= ${since})::int AS active`,

      this.prisma.$queryRaw<KindRow[]>`
        SELECT kind,
               coalesce(sum(count) FILTER (WHERE created_at >= ${since}), 0)::int AS n,
               coalesce(sum(count) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd}), 0)::int AS n_prev,
               coalesce(sum(count) FILTER (WHERE last_at >= ${hourAgo}), 0)::int AS n_hour,
               coalesce(sum(count) FILTER (WHERE last_at >= ${dayAgo}), 0)::int AS n_day
          FROM security_events
         WHERE created_at >= least(${prevSince}::timestamptz, ${dayAgo}::timestamptz)
         GROUP BY kind`,

      this.prisma.$queryRaw<{ requests: number; abuse: number; abuse_day: number }[]>`
        SELECT count(*) FILTER (WHERE created_at >= ${since} AND refusal_reason IS DISTINCT FROM 'bot')::int AS requests,
               count(*) FILTER (WHERE created_at >= ${since} AND refusal_reason = ANY(${DEMO_ABUSE}))::int AS abuse,
               count(*) FILTER (WHERE created_at >= ${dayAgo} AND refusal_reason = ANY(${DEMO_ABUSE}))::int AS abuse_day
          FROM demo_call_requests
         WHERE created_at >= least(${since}::timestamptz, ${dayAgo}::timestamptz)`,

      // The addresses behind the most suspicious requests (password-reset emails alone are not suspicious).
      this.prisma.$queryRaw<{ ip: string; events: number; kinds: SecurityEventKind[]; emails: number; last_at: Date; user_agent: string | null }[]>`
        SELECT ip, sum(count)::int AS events, array_agg(DISTINCT kind) AS kinds,
               count(DISTINCT email)::int AS emails, max(last_at) AS last_at,
               (array_agg(user_agent ORDER BY last_at DESC))[1] AS user_agent
          FROM security_events
         WHERE created_at >= ${since} AND ip IS NOT NULL AND kind <> 'password_reset'
         GROUP BY ip
         ORDER BY 2 DESC
         LIMIT 10`,
    ]);

    const byKind = Object.fromEntries(KINDS.map((k) => [k, { count: 0, prev: 0, lastHour: 0, lastDay: 0 }])) as Record<
      SecurityEventKind,
      { count: number; prev: number; lastHour: number; lastDay: number }
    >;
    for (const r of kinds) byKind[r.kind] = { count: r.n, prev: r.n_prev, lastHour: r.n_hour, lastDay: r.n_day };

    const group = (dim: string) => dims.filter((d) => d.dim === dim).map((d) => ({ label: d.label, visitors: d.visitors, views: d.views }));
    const threats = KINDS.filter((k) => k !== 'password_reset').reduce((s, k) => s + byKind[k].count, 0);
    const threatsPrev = KINDS.filter((k) => k !== 'password_reset').reduce((s, k) => s + byKind[k].prev, 0);

    return {
      generatedAt: now.toISOString(),
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      live: { visitors: live?.visitors ?? 0, pages: live?.pages ?? [] },
      traffic: {
        visitors: traffic.visitors,
        visitorsChangePct: pctChange(traffic.visitors, traffic.visitors_prev),
        pageViews: traffic.views,
        pageViewsChangePct: pctChange(traffic.views, traffic.views_prev),
        homeVisitors: traffic.home_visitors,
        homeVisitorsChangePct: pctChange(traffic.home_visitors, traffic.home_visitors_prev),
        viewsPerVisitor: traffic.visitors ? traffic.views / traffic.visitors : null,
        signedInVisitors: traffic.signed_in_visitors,
        botViews: traffic.bot_views,
      },
      accounts: {
        signUps: accounts.signups,
        signUpsChangePct: pctChange(accounts.signups, accounts.signups_prev),
        signIns: accounts.signins,
        signInsChangePct: pctChange(accounts.signins, accounts.signins_prev),
        activeUsers: accounts.active,
        demoRequests: demo.requests,
      },
      trend,
      topPages: pages,
      sources: group('source'),
      devices: group('device'),
      browsers: group('browser'),
      systems: group('os'),
      places: group('place'),
      security: {
        status: this.status(byKind, demo.abuse_day),
        threats,
        threatsChangePct: pctChange(threats, threatsPrev),
        byKind,
        demoAbuse: demo.abuse,
        topAddresses: ips.map((r) => ({
          ip: r.ip,
          events: r.events,
          kinds: r.kinds,
          emails: r.emails,
          lastAt: r.last_at.toISOString(),
          userAgent: r.user_agent,
        })),
      },
    };
  }

  /**
   * "Is anything wrong right now", from the last hour and the last day, whatever range is on screen.
   * attack: an attack in progress. watch: something to look at. clear: nothing unusual.
   */
  private status(k: Record<SecurityEventKind, { lastHour: number; lastDay: number }>, demoAbuseDay: number) {
    const reasons: { level: 'attack' | 'watch'; text: string }[] = [];
    const hourLogins = k.login_failed.lastHour + k.login_blocked.lastHour;
    if (hourLogins >= 30) reasons.push({ level: 'attack', text: `${hourLogins} failed sign-ins in the last hour` });
    if (k.probe.lastHour >= 50) reasons.push({ level: 'attack', text: `${k.probe.lastHour} scanner probes in the last hour` });
    if (k.rate_limited.lastHour >= 300) reasons.push({ level: 'attack', text: `${k.rate_limited.lastHour} rate-limited requests in the last hour` });
    if (k.bad_signature.lastHour >= 20) reasons.push({ level: 'attack', text: `${k.bad_signature.lastHour} forged webhooks in the last hour` });
    if (k.admin_denied.lastHour >= 5) reasons.push({ level: 'attack', text: `${k.admin_denied.lastHour} admin API attempts by non-staff in the last hour` });
    if (k.password_reset.lastHour >= 30) reasons.push({ level: 'attack', text: `${k.password_reset.lastHour} password-reset requests in the last hour` });

    if (k.login_blocked.lastDay > 0) reasons.push({ level: 'watch', text: `${k.login_blocked.lastDay} sign-ins blocked today` });
    if (k.login_failed.lastDay >= 20 && hourLogins < 30) reasons.push({ level: 'watch', text: `${k.login_failed.lastDay} failed sign-ins today` });
    if (k.admin_denied.lastDay > 0 && k.admin_denied.lastHour < 5) reasons.push({ level: 'watch', text: `${k.admin_denied.lastDay} admin API attempts by non-staff today` });
    if (k.bad_signature.lastDay > 0 && k.bad_signature.lastHour < 20) reasons.push({ level: 'watch', text: `${k.bad_signature.lastDay} webhooks with a bad signature today` });
    if (k.probe.lastDay >= 10 && k.probe.lastHour < 50) reasons.push({ level: 'watch', text: `${k.probe.lastDay} scanner probes today` });
    if (k.rate_limited.lastDay >= 100 && k.rate_limited.lastHour < 300) reasons.push({ level: 'watch', text: `${k.rate_limited.lastDay} rate-limited requests today` });
    if (demoAbuseDay >= 10) reasons.push({ level: 'watch', text: `${demoAbuseDay} demo-call requests stopped as abuse today` });

    const level = reasons.some((r) => r.level === 'attack') ? 'attack' : reasons.length ? 'watch' : 'clear';
    return { level, reasons: reasons.map((r) => r.text) };
  }

  /** The security log, newest first, a page at a time. */
  async events(query: SecurityListQuery) {
    const since = query.days === null ? null : await this.rangeStart(query.days, query.tz);
    const q = query.q.trim().slice(0, 100);
    const where: Prisma.SecurityEventWhereInput = {
      ...(since ? { createdAt: { gte: since } } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(q
        ? {
            OR: [
              { ip: { startsWith: q } },
              { email: { contains: q, mode: 'insensitive' } },
              { path: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.securityEvent.findMany({
        where,
        orderBy: [{ lastAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.securityEvent.count({ where }),
    ]);
    return {
      items: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        ip: r.ip,
        method: r.method,
        path: r.path,
        status: r.status,
        email: r.email,
        userAgent: r.userAgent,
        count: r.count,
        firstAt: r.createdAt.toISOString(),
        lastAt: r.lastAt.toISOString(),
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / query.pageSize)),
    };
  }

  private async rangeStart(days: DashboardRange, tz: string): Promise<Date> {
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    return since;
  }
}
