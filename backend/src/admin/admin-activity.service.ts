import { Injectable } from '@nestjs/common';
import type { Prisma, SecurityEventKind } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SiteLiveService, type LiveVisitors } from '@/site-activity/site-live.service';
import { trafficSource, type TrafficChannel } from '@/site-activity/traffic-source';
import { readUserAgent } from '@/site-activity/user-agent';
import { AdminDashboardService, type DashboardRange } from './admin-dashboard.service';

const DAY_MS = 86_400_000;
const KINDS: SecurityEventKind[] = ['login_failed', 'login_blocked', 'rate_limited', 'admin_denied', 'bad_signature', 'probe', 'password_reset'];
/** Demo-call refusals that point at abuse rather than a typo. */
const DEMO_ABUSE = ['bot', 'captcha', 'ip_limit', 'number_limit'];

export const SECURITY_PAGE_SIZES = [10, 25, 50, 100] as const;
export const SECURITY_KINDS = KINDS;

/** "Chrome on Windows", or "Bot" for automation, from a user agent. */
const describeClient = (ua: string): string => {
  const c = readUserAgent(ua);
  if (c.bot) return 'Bot or script';
  return c.os && c.os !== 'Other' ? `${c.browser} on ${c.os}` : c.browser;
};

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
interface PageRow { signed_in: boolean; path: string; visitors: number; views: number }
interface AudienceRow { signed_in: boolean; visitors: number }
interface SourceRow { utm_source: string | null; referrer_host: string | null; visitors: number }

/** Channels in the order the console shows them. */
const CHANNELS: TrafficChannel[] = ['direct', 'search', 'social', 'ai', 'email', 'campaign', 'referral'];
/** Rows in the Top pages and Sources lists. */
const LIST_SIZE = 8;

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
    private readonly siteLive: SiteLiveService,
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

    const [[traffic], [live], trend, pages, audiences, sourceRows, dims, [accounts], kinds, [demo], targets] = await Promise.all([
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

      this.live().then((v) => [v]),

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

      // Top pages, apart for the public website (not signed in) and the app (signed-in customers).
      this.prisma.$queryRaw<PageRow[]>`
        WITH g AS (
          SELECT signed_in, path, count(DISTINCT visitor_hash)::int AS visitors, count(*)::int AS views,
                 row_number() OVER (PARTITION BY signed_in ORDER BY count(DISTINCT visitor_hash) DESC, count(*) DESC, path) AS n
            FROM site_visits
           WHERE created_at >= ${since} AND NOT is_bot
           GROUP BY signed_in, path
        )
        SELECT signed_in, path, visitors, views FROM g WHERE n <= ${LIST_SIZE} ORDER BY signed_in, n`,

      // Each audience's visitors, the base of every share on its list.
      this.prisma.$queryRaw<AudienceRow[]>`
        SELECT signed_in, count(DISTINCT visitor_hash)::int AS visitors
          FROM site_visits
         WHERE created_at >= ${since} AND NOT is_bot
         GROUP BY signed_in`,

      // One source per website visitor: their first page view that carries a campaign tag or an outside
      // referrer, or Direct when none does. (Only the landing page carries them; counting every view would
      // put one visitor under both "Google" and "Direct".)
      this.prisma.$queryRaw<SourceRow[]>`
        WITH f AS (
          SELECT DISTINCT ON (visitor_hash) utm_source, referrer_host
            FROM site_visits
           WHERE created_at >= ${since} AND NOT is_bot AND NOT signed_in
           ORDER BY visitor_hash, (utm_source IS NULL AND referrer_host IS NULL), created_at
        )
        SELECT utm_source, referrer_host, count(*)::int AS visitors FROM f GROUP BY 1, 2`,

      this.prisma.$queryRaw<DimRow[]>`
        WITH r AS (SELECT * FROM site_visits WHERE created_at >= ${since} AND NOT is_bot),
        d AS (
          SELECT 'device' AS dim, device AS label, visitor_hash FROM r
          UNION ALL SELECT 'browser', browser, visitor_hash FROM r
          UNION ALL SELECT 'os', os, visitor_hash FROM r
          -- Old browsers report retired zone names; read them as today's, or one city shows as two places.
          UNION ALL SELECT 'place', coalesce(country, CASE time_zone
                                                         WHEN 'Asia/Calcutta' THEN 'Asia/Kolkata'
                                                         WHEN 'Asia/Saigon' THEN 'Asia/Ho_Chi_Minh'
                                                         WHEN 'Asia/Katmandu' THEN 'Asia/Kathmandu'
                                                         WHEN 'Asia/Rangoon' THEN 'Asia/Yangon'
                                                         WHEN 'Asia/Dacca' THEN 'Asia/Dhaka'
                                                         WHEN 'Europe/Kiev' THEN 'Europe/Kyiv'
                                                         WHEN 'America/Buenos_Aires' THEN 'America/Argentina/Buenos_Aires'
                                                         WHEN 'US/Eastern' THEN 'America/New_York'
                                                         WHEN 'US/Central' THEN 'America/Chicago'
                                                         WHEN 'US/Mountain' THEN 'America/Denver'
                                                         WHEN 'US/Pacific' THEN 'America/Los_Angeles'
                                                         ELSE time_zone END, 'Unknown'), visitor_hash FROM r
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

      // What the suspicious requests went after: an account (the email tried at sign-in) or a path.
      // No addresses: none are kept. Password-reset emails alone are not suspicious.
      this.prisma.$queryRaw<{ type: 'account' | 'path'; target: string; events: number; kinds: SecurityEventKind[]; last_at: Date }[]>`
        WITH t AS (
          SELECT CASE WHEN kind IN ('login_failed', 'login_blocked') AND email IS NOT NULL THEN 'account' ELSE 'path' END AS type,
                 CASE WHEN kind IN ('login_failed', 'login_blocked') AND email IS NOT NULL THEN email ELSE path END AS target,
                 kind, count, last_at
            FROM security_events
           WHERE created_at >= ${since} AND kind <> 'password_reset'
        )
        SELECT type, target, sum(count)::int AS events, array_agg(DISTINCT kind) AS kinds, max(last_at) AS last_at
          FROM t
         GROUP BY type, target
         ORDER BY 3 DESC, 5 DESC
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
      live,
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
      topPages: {
        website: {
          visitors: audiences.find((a) => !a.signed_in)?.visitors ?? 0,
          pages: pages.filter((p) => !p.signed_in).map(({ path, visitors, views }) => ({ path, visitors, views })),
        },
        app: {
          visitors: audiences.find((a) => a.signed_in)?.visitors ?? 0,
          pages: pages.filter((p) => p.signed_in).map(({ path, visitors, views }) => ({ path, visitors, views })),
        },
      },
      sources: this.sources(sourceRows),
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
        topTargets: targets.map((r) => ({
          type: r.type,
          target: r.target,
          events: r.events,
          kinds: r.kinds,
          lastAt: r.last_at.toISOString(),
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
    // Attacks first.
    return { level, reasons: [...reasons].sort((a, b) => (a.level === b.level ? 0 : a.level === 'attack' ? -1 : 1)) };
  }

  /** Website visitors by source and by channel; every visitor is in exactly one of each. */
  private sources(rows: SourceRow[]) {
    const bySource = new Map<string, { name: string; channel: TrafficChannel; visitors: number }>();
    const byChannel = new Map<TrafficChannel, number>();
    let total = 0;
    for (const row of rows) {
      const src = trafficSource(row.utm_source, row.referrer_host);
      const key = `${src.channel}|${src.name}`;
      const cur = bySource.get(key) ?? { ...src, visitors: 0 };
      cur.visitors += row.visitors;
      bySource.set(key, cur);
      byChannel.set(src.channel, (byChannel.get(src.channel) ?? 0) + row.visitors);
      total += row.visitors;
    }
    const list = [...bySource.values()].sort((a, b) => b.visitors - a.visitors || a.name.localeCompare(b.name));
    const top = list.slice(0, LIST_SIZE);
    const rest = list.slice(LIST_SIZE);
    return {
      visitors: total,
      channels: CHANNELS.filter((c) => byChannel.has(c)).map((channel) => ({ channel, visitors: byChannel.get(channel)! })),
      list: top,
      /** Everyone after the top rows, so the list still adds up to `visitors`. */
      other: rest.length ? { sources: rest.length, visitors: rest.reduce((sum, s) => sum + s.visitors, 0) } : null,
    };
  }

  /**
   * Who is on the website right now: open tabs that sent their heartbeat in the last 75 seconds
   * (SiteLiveService). If Redis cannot answer, page views in the last 2 minutes stand in.
   */
  async live(): Promise<LiveVisitors & { generatedAt: string }> {
    const generatedAt = new Date().toISOString();
    const fromHeartbeat = await this.siteLive.current();
    if (fromHeartbeat) return { ...fromHeartbeat, generatedAt };
    const [row] = await this.prisma.$queryRaw<{ visitors: number; signed_in: number; pages: { path: string; visitors: number }[] | null }[]>`
      WITH r AS (
        SELECT path, visitor_hash, signed_in FROM site_visits WHERE created_at >= now() - interval '2 minutes' AND NOT is_bot
      )
      SELECT (SELECT count(DISTINCT visitor_hash) FROM r)::int AS visitors,
             (SELECT count(DISTINCT visitor_hash) FROM r WHERE signed_in)::int AS signed_in,
             (SELECT json_agg(p) FROM (SELECT path, count(DISTINCT visitor_hash)::int AS visitors FROM r GROUP BY path ORDER BY 2 DESC, 1 LIMIT 6) p) AS pages`;
    return { visitors: row?.visitors ?? 0, signedIn: row?.signed_in ?? 0, pages: row?.pages ?? [], generatedAt };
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
        method: r.method,
        path: r.path,
        status: r.status,
        email: r.email,
        userAgent: r.userAgent,
        client: r.userAgent ? describeClient(r.userAgent) : null,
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
