import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PLATFORM_ADMIN_PERMISSION } from './platform-admin';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Stands in for "no staff organization yet", so `<> ALL(...)` always has an array to read. */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** 1 is "today": since midnight in the admin's zone, by the hour. The others are whole days ending today. */
export const DASHBOARD_RANGES = [1, 7, 30, 90] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

/*
 * The platform owner's view of RealtyVA: customers, growth, engagement, support and platform health.
 * No money: billing is not live yet. What happens inside one office (its leads, appointments) belongs
 * on the organization's own page.
 *
 * Every number is defined exactly as on the page it links to, so the two always agree:
 *  - customers, members ........ Organizations (staff organization left out, members = active users)
 *  - visitors .................. Site activity (distinct daily visitor codes, bots left out)
 *  - demo requests ............. Demo calls (every request, refused ones included)
 *  - support ................... Support inbox (every ticket, like its tabs; response time leaves out
 *                                tickets staff opened themselves)
 *  - calls and texts ........... SMS & Calls (connect rate leaves out calls still live; delivery rate
 *                                counts settled texts only)
 *  - "a lead" .................. the customer dashboard's rule: not merged, not waiting in or rejected
 *                                from Import Review
 * Ranges are the admin's local days (`tz`), compared with the same stretch just before.
 */

/** Answers are kept this long per (range, zone): a dashboard left open, or several admins, cost one query set. */
const CACHE_MS = 30_000;
const CACHE_MAX = 64;

/** A new customer is expected to be receiving leads within this long; after it, "not set up". */
const SETUP_GRACE_DAYS = 3;

interface CustomerRow {
  active: number;
  inactive: number;
  new_cur: number;
  new_prev: number;
  engaged: number;
  dormant: number;
  new_live: number;
  not_set_up: number;
}
interface UserRow { active: number; seen_cur: number; seen_prev: number; new_cur: number; new_prev: number; unverified: number }
interface AcquisitionRow { visitors: number; visitors_prev: number; demos: number; demos_prev: number }
interface TrendRow { at: string; signups: number; users: number; demos: number }
interface SupportRow {
  open: number;
  pending: number;
  overdue: number;
  urgent: number;
  unassigned: number;
  new_cur: number;
  responded: number;
  met: number;
  avg_first_seconds: number | null;
  enquiries: number;
}
interface SecurityRow { probes_hour: number; probes_day: number; failed_logins_day: number; blocked_logins_day: number }
interface CallRow { placed: number; connected: number; live: number; seconds: number }
interface TextRow { sent: number; delivered: number; failed: number }
interface AssistantRow { requests: number; orgs: number }
interface IntegrationRow { connected: number; broken: number; orgs_broken: number; runs_ok: number; runs_failed: number }
interface NewOrgRow {
  id: string;
  name: string;
  status: string;
  created_at: Date;
  owner_name: string | null;
  owner_email: string | null;
  members: number;
  live: boolean;
  last_active: Date | null;
}
interface ActiveOrgRow { id: string; name: string; members: number; calls: number; texts: number; last_active: Date | null }

export type DashboardOverview = Awaited<ReturnType<AdminDashboardService['build']>>;

const pctChange = (cur: number, prev: number): number | null => (prev > 0 ? ((cur - prev) / prev) * 100 : null);
const share = (part: number, whole: number): number | null => (whole > 0 ? (part / whole) * 100 : null);

@Injectable()
export class AdminDashboardService {
  private readonly logger = new Logger(AdminDashboardService.name);
  private readonly cache = new Map<string, { at: number; value: Promise<DashboardOverview> }>();

  constructor(private readonly prisma: PrismaService) {}

  /** The overview for a range, from the short cache when fresh. A failed build is never cached. */
  overview(days: DashboardRange, tz: string): Promise<DashboardOverview> {
    const key = `${days}|${tz}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;
    const value = this.build(days, tz).catch((error: unknown) => {
      this.cache.delete(key);
      this.logger.error(`Dashboard (${key}) failed: ${(error as Error).message}`);
      throw error;
    });
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  /**
   * `tz` is an IANA zone. The range starts at local midnight `days - 1` days ago and runs to now; it
   * is compared with the same stretch of time just before it (today so far vs yesterday up to the
   * same hour).
   */
  private async build(days: DashboardRange, tz: string) {
    const pingStarted = performance.now();
    const [{ since, now }] = await this.prisma.$queryRaw<{ since: Date; now: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since, now() AS now`;
    const dbLatencyMs = Math.round(performance.now() - pingStarted);
    // One clock for every window: the database's, the same `now()` the queries compare against.
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    const prevEnd = new Date(now.getTime() - days * DAY_MS);
    const unit = days === 1 ? 'hour' : 'day';
    const period = now.toISOString().slice(0, 7);
    const ago7 = new Date(now.getTime() - 7 * DAY_MS);
    const ago30 = new Date(now.getTime() - 30 * DAY_MS);
    const setupDue = new Date(now.getTime() - SETUP_GRACE_DAYS * DAY_MS);

    const staff = await this.staffOrgIds();
    const customer = (column: string) => Prisma.sql`${Prisma.raw(column)} <> ALL(${staff}::uuid[])`;
    // The customer dashboard's rule for what counts as a lead.
    const isLead = (alias: string) => Prisma.sql`${Prisma.raw(alias)}.merged_into_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM import_rows r WHERE r.lead_id = ${Prisma.raw(alias)}.id AND r.review_state IN ('pending', 'rejected'))`;
    const hasLead = Prisma.sql`EXISTS (SELECT 1 FROM leads l WHERE l.organization_id = o.id AND ${isLead('l')})`;

    const q = this.prisma;
    const [[customers], [users], [acquisition], trend, [support], [security], [calls], [texts], [assistant], [integrations], newest, mostActive] = await Promise.all([
      q.$queryRaw<CustomerRow[]>`
        WITH o AS (
          SELECT o.id, o.status, o.created_at,
                 (SELECT max(u.last_login_at) FROM users u WHERE u.organization_id = o.id) AS last_active
            FROM organizations o
           WHERE ${customer('o.id')}
        )
        SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
               count(*) FILTER (WHERE status <> 'active')::int AS inactive,
               count(*) FILTER (WHERE created_at >= ${since})::int AS new_cur,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS new_prev,
               count(*) FILTER (WHERE status = 'active' AND last_active >= ${ago7})::int AS engaged,
               -- Customers for over 30 days that nobody has signed in to for 30 days.
               count(*) FILTER (WHERE status = 'active' AND created_at < ${ago30} AND (last_active IS NULL OR last_active < ${ago30}))::int AS dormant,
               count(*) FILTER (WHERE created_at >= ${since} AND ${hasLead})::int AS new_live,
               -- Joined in the last 30 days, had the grace period, and no lead has reached them.
               count(*) FILTER (WHERE status = 'active' AND created_at >= ${ago30} AND created_at < ${setupDue} AND NOT ${hasLead})::int AS not_set_up
          FROM o`,

      q.$queryRaw<UserRow[]>`
        SELECT count(*) FILTER (WHERE u.status = 'active' AND o.status = 'active')::int AS active,
               count(*) FILTER (WHERE u.last_login_at >= ${since})::int AS seen_cur,
               count(*) FILTER (WHERE u.last_login_at >= ${prevSince} AND u.last_login_at < ${prevEnd})::int AS seen_prev,
               count(*) FILTER (WHERE u.created_at >= ${since})::int AS new_cur,
               count(*) FILTER (WHERE u.created_at >= ${prevSince} AND u.created_at < ${prevEnd})::int AS new_prev,
               count(*) FILTER (WHERE u.status = 'active' AND o.status = 'active' AND u.email_verified_at IS NULL)::int AS unverified
          FROM users u
          JOIN organizations o ON o.id = u.organization_id
         WHERE ${customer('u.organization_id')}`,

      q.$queryRaw<AcquisitionRow[]>`
        SELECT (SELECT count(DISTINCT visitor_hash)::int FROM site_visits WHERE created_at >= ${since} AND NOT is_bot) AS visitors,
               (SELECT count(DISTINCT visitor_hash)::int FROM site_visits WHERE created_at >= ${prevSince} AND created_at < ${prevEnd} AND NOT is_bot) AS visitors_prev,
               (SELECT count(*)::int FROM demo_call_requests WHERE created_at >= ${since}) AS demos,
               (SELECT count(*)::int FROM demo_call_requests WHERE created_at >= ${prevSince} AND created_at < ${prevEnd}) AS demos_prev`,

      q.$queryRaw<TrendRow[]>`
        WITH b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, ${now}::timestamptz AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        su AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM organizations
           WHERE ${customer('id')} AND created_at >= ${since}
           GROUP BY 1
        ),
        nu AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM users
           WHERE ${customer('organization_id')} AND created_at >= ${since}
           GROUP BY 1
        ),
        de AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM demo_call_requests
           WHERE created_at >= ${since}
           GROUP BY 1
        )
        SELECT to_char(b.t, 'YYYY-MM-DD"T"HH24:MI') AS at,
               coalesce(su.n, 0) AS signups, coalesce(nu.n, 0) AS users, coalesce(de.n, 0) AS demos
          FROM b
          LEFT JOIN su USING (t) LEFT JOIN nu USING (t) LEFT JOIN de USING (t)
         ORDER BY b.t`,

      q.$queryRaw<SupportRow[]>`
        SELECT count(*) FILTER (WHERE status = 'open')::int AS open,
               count(*) FILTER (WHERE status = 'pending')::int AS pending,
               count(*) FILTER (WHERE status = 'open' AND first_responded_at IS NULL AND first_response_due_at < ${now})::int AS overdue,
               count(*) FILTER (WHERE status = 'open' AND priority IN ('urgent', 'high'))::int AS urgent,
               count(*) FILTER (WHERE status IN ('open', 'pending') AND assignee_id IS NULL)::int AS unassigned,
               count(*) FILTER (WHERE created_at >= ${since})::int AS new_cur,
               count(*) FILTER (WHERE created_at >= ${since} AND first_responded_at IS NOT NULL AND source <> 'staff')::int AS responded,
               count(*) FILTER (WHERE created_at >= ${since} AND first_responded_at IS NOT NULL AND source <> 'staff'
                                  AND first_responded_at <= first_response_due_at)::int AS met,
               avg(extract(epoch FROM first_responded_at - created_at))
                 FILTER (WHERE created_at >= ${since} AND first_responded_at IS NOT NULL AND source <> 'staff')::float8 AS avg_first_seconds,
               (SELECT count(*)::int FROM contact_messages WHERE handled_at IS NULL) AS enquiries
          FROM support_tickets`,

      q.$queryRaw<SecurityRow[]>`
        SELECT coalesce(sum(count) FILTER (WHERE kind = 'probe' AND created_at >= ${now}::timestamptz - interval '1 hour'), 0)::int AS probes_hour,
               coalesce(sum(count) FILTER (WHERE kind = 'probe'), 0)::int AS probes_day,
               coalesce(sum(count) FILTER (WHERE kind = 'login_failed'), 0)::int AS failed_logins_day,
               coalesce(sum(count) FILTER (WHERE kind = 'login_blocked'), 0)::int AS blocked_logins_day
          FROM security_events
         WHERE created_at >= ${now}::timestamptz - interval '24 hours'`,

      q.$queryRaw<CallRow[]>`
        SELECT count(*)::int AS placed,
               count(*) FILTER (WHERE disposition = 'connected')::int AS connected,
               count(*) FILTER (WHERE status IN ('queued', 'ringing', 'in_progress'))::int AS live,
               coalesce(sum(duration_seconds), 0)::float8 AS seconds
          FROM calls
         WHERE ${customer('organization_id')} AND created_at >= ${since}`,

      q.$queryRaw<TextRow[]>`
        SELECT count(*)::int AS sent,
               count(*) FILTER (WHERE delivery_status = 'delivered')::int AS delivered,
               count(*) FILTER (WHERE delivery_status = 'failed')::int AS failed
          FROM messages
         WHERE ${customer('organization_id')} AND channel = 'sms' AND direction = 'outbound' AND created_at >= ${since}`,

      q.$queryRaw<AssistantRow[]>`
        SELECT coalesce(sum(requests), 0)::float8 AS requests, count(*) FILTER (WHERE requests > 0)::int AS orgs
          FROM assistant_usage
         WHERE ${customer('organization_id')} AND period = ${period}`,

      q.$queryRaw<IntegrationRow[]>`
        SELECT (SELECT count(*)::int FROM integration_connections WHERE ${customer('organization_id')} AND status = 'connected') AS connected,
               (SELECT count(*)::int FROM integration_connections WHERE ${customer('organization_id')} AND status IN ('reauth_required', 'error')) AS broken,
               (SELECT count(DISTINCT organization_id)::int FROM integration_connections
                 WHERE ${customer('organization_id')} AND status IN ('reauth_required', 'error')) AS orgs_broken,
               (SELECT count(*)::int FROM integration_sync_runs
                 WHERE ${customer('organization_id')} AND queued_at >= ${since} AND status = 'succeeded') AS runs_ok,
               (SELECT count(*)::int FROM integration_sync_runs
                 WHERE ${customer('organization_id')} AND queued_at >= ${since} AND status = 'failed') AS runs_failed`,

      // Newest customers, with their owner: the first member holding the system Owner role.
      q.$queryRaw<NewOrgRow[]>`
        SELECT o.id, o.name, o.status::text AS status, o.created_at,
               owner.name AS owner_name, owner.email AS owner_email,
               (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id AND u.status = 'active') AS members,
               ${hasLead} AS live,
               (SELECT max(u.last_login_at) FROM users u WHERE u.organization_id = o.id) AS last_active
          FROM organizations o
          LEFT JOIN LATERAL (
            SELECT trim(u.first_name || ' ' || u.last_name) AS name, u.email
              FROM users u
              JOIN user_roles ur ON ur.user_id = u.id
              JOIN roles r ON r.id = ur.role_id AND r.is_system
             WHERE u.organization_id = o.id
             ORDER BY u.created_at
             LIMIT 1
          ) owner ON true
         WHERE ${customer('o.id')}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT 8`,

      // Most active customers in the range: AI calls plus texts sent on their behalf.
      q.$queryRaw<ActiveOrgRow[]>`
        WITH c AS (
          SELECT organization_id, count(*)::int AS n FROM calls
           WHERE ${customer('organization_id')} AND created_at >= ${since} GROUP BY 1
        ),
        t AS (
          SELECT organization_id, count(*)::int AS n FROM messages
           WHERE ${customer('organization_id')} AND channel = 'sms' AND direction = 'outbound' AND created_at >= ${since} GROUP BY 1
        ),
        a AS (
          SELECT coalesce(c.organization_id, t.organization_id) AS organization_id,
                 coalesce(c.n, 0) AS calls, coalesce(t.n, 0) AS texts
            FROM c FULL JOIN t ON t.organization_id = c.organization_id
        )
        SELECT o.id, o.name, a.calls, a.texts,
               (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id AND u.status = 'active') AS members,
               (SELECT max(u.last_login_at) FROM users u WHERE u.organization_id = o.id) AS last_active
          FROM a
          JOIN organizations o ON o.id = a.organization_id
         ORDER BY a.calls + a.texts DESC, o.name
         LIMIT 6`,
    ]);

    const callsSettled = calls.placed - calls.live;
    const syncRuns = integrations.runs_ok + integrations.runs_failed;

    return {
      generatedAt: now.toISOString(),
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      customers: {
        active: customers.active,
        inactive: customers.inactive,
        newInRange: customers.new_cur,
        newChangePct: pctChange(customers.new_cur, customers.new_prev),
        engaged: customers.engaged,
        engagedPct: share(customers.engaged, customers.active),
        dormant: customers.dormant,
        newLive: customers.new_live,
        newLivePct: share(customers.new_live, customers.new_cur),
        notSetUp: customers.not_set_up,
      },
      users: {
        active: users.active,
        signedInInRange: users.seen_cur,
        signedInChangePct: pctChange(users.seen_cur, users.seen_prev),
        newInRange: users.new_cur,
        newChangePct: pctChange(users.new_cur, users.new_prev),
        unverified: users.unverified,
      },
      acquisition: {
        visitors: acquisition.visitors,
        visitorsChangePct: pctChange(acquisition.visitors, acquisition.visitors_prev),
        demoRequests: acquisition.demos,
        demoChangePct: pctChange(acquisition.demos, acquisition.demos_prev),
        signups: customers.new_cur,
        live: customers.new_live,
      },
      support: {
        open: support.open,
        waitingOnCustomer: support.pending,
        overdue: support.overdue,
        urgent: support.urgent,
        unassigned: support.unassigned,
        newInRange: support.new_cur,
        avgFirstResponseSeconds: support.responded && support.avg_first_seconds !== null ? Math.round(support.avg_first_seconds) : null,
        slaMetPct: share(support.met, support.responded),
        enquiries: support.enquiries,
      },
      platform: {
        databaseLatencyMs: dbLatencyMs,
        callsPlaced: calls.placed,
        callMinutes: Math.round(calls.seconds / 60),
        callConnectPct: share(calls.connected, callsSettled),
        textsSent: texts.sent,
        textDeliveryPct: share(texts.delivered, texts.delivered + texts.failed),
        assistantRequests: assistant.requests,
        assistantCustomers: assistant.orgs,
        assistantPeriod: period,
        integrationsConnected: integrations.connected,
        integrationsBroken: integrations.broken,
        syncSuccessPct: share(integrations.runs_ok, syncRuns),
        syncRunsFailed: integrations.runs_failed,
      },
      security: {
        probesLastHour: security.probes_hour,
        probesLastDay: security.probes_day,
        failedLoginsLastDay: security.failed_logins_day,
        blockedLoginsLastDay: security.blocked_logins_day,
      },
      attention: {
        supportOverdue: support.overdue,
        supportUnassigned: support.unassigned,
        enquiries: support.enquiries,
        customersWithBrokenIntegration: integrations.orgs_broken,
        syncRunsFailed: integrations.runs_failed,
        customersNotSetUp: customers.not_set_up,
        customersDormant: customers.dormant,
        unverifiedUsers: users.unverified,
        probesLastHour: security.probes_hour,
        blockedLoginsLastDay: security.blocked_logins_day,
      },
      trend,
      newestCustomers: newest.map((o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        createdAt: o.created_at.toISOString(),
        ownerName: o.owner_name || null,
        ownerEmail: o.owner_email,
        members: o.members,
        live: o.live,
        lastActiveAt: o.last_active?.toISOString() ?? null,
      })),
      mostActive: mostActive.map((o) => ({
        id: o.id,
        name: o.name,
        members: o.members,
        calls: o.calls,
        texts: o.texts,
        lastActiveAt: o.last_active?.toISOString() ?? null,
      })),
    };
  }

  /** The staff organizations (holding the platform admin role), left out of customer numbers. Never empty. */
  async staffOrgIds(): Promise<string[]> {
    try {
      const roles = await this.prisma.role.findMany({
        where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } },
        select: { orgId: true },
      });
      const ids = [...new Set(roles.map((r) => r.orgId))];
      return ids.length ? ids : [NIL_UUID];
    } catch (error) {
      this.logger.warn(`Could not read the staff organization: ${(error as Error).message}`);
      return [NIL_UUID];
    }
  }
}
