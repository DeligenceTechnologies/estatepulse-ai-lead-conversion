import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PLATFORM_ADMIN_PERMISSION } from './platform-admin';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Stands in for "no staff organization yet", so `<> ALL(...)` always has an array to read. */
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** 1 is "today": since midnight in the admin's zone, by the hour. The others are whole days ending today. */
export const DASHBOARD_RANGES = [1, 7, 30, 90] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

/*
 * Every number here is across all customer organizations; the RealtyVA Staff organization (the
 * one holding the Admin role) is left out. Leads follow the customer dashboard's rule
 * (lead/dashboard.controller.ts): merged leads, and rows still waiting in (or rejected from)
 * Import Review, are not leads. Days are the admin's local days (the `tz` the console sends).
 */

interface OrgRow { active: number; inactive: number; new_cur: number; new_prev: number }
interface UserRow { active: number; seen_cur: number; new_cur: number; new_prev: number; unverified: number }
interface LeadRow {
  total: number;
  cur: number;
  prev: number;
  booked_cur: number;
  by_status: { status: string; n: number }[];
  hot: number;
  warm: number;
  cold: number;
  needs_review: number;
  stuck_new: number;
  hot_unassigned: number;
  contacted_sample: number;
  contacted_within_60: number;
  median_delay_seconds: number | null;
}
interface SourceRow { provider: string | null; n: number }
interface CallRow { cur: number; prev: number; connected: number; failed: number; seconds: number }
interface SmsRow { sent_cur: number; sent_prev: number; delivered: number; failed: number; inbound: number }
interface MeetingRow { cur: number; prev: number; upcoming: number }
interface TrendRow { at: string; leads: number; calls: number; texts: number; signups: number }
interface AssistantRow { requests: number; cost_micros: number; input_tokens: number; output_tokens: number; orgs: number; prev_requests: number; prev_cost_micros: number }
interface IntegrationRow { connected: number; reauth: number; error: number; runs_ok: number; runs_failed: number; runs_open: number; import_pending: number }
interface BrokenRow { id: string; org_id: string; org_name: string; provider: string; status: string; error: string | null; at: Date | null }
interface NewOrgRow {
  id: string;
  name: string;
  status: string;
  created_at: Date;
  owner_name: string | null;
  owner_email: string | null;
  members: number;
  leads: number;
  last_active: Date | null;
}
interface TopOrgRow { id: string; name: string; leads: number; booked: number; calls: number }

const pctChange = (cur: number, prev: number): number | null => (prev > 0 ? ((cur - prev) / prev) * 100 : null);
const share = (part: number, whole: number): number | null => (whole > 0 ? (part / whole) * 100 : null);

@Injectable()
export class AdminDashboardService {
  private readonly logger = new Logger(AdminDashboardService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * `tz` is an IANA zone. The range starts at local midnight `days - 1` days ago and runs to now; it
   * is compared with the same stretch of time just before it (today so far vs yesterday up to the
   * same hour).
   */
  async overview(days: DashboardRange, tz: string) {
    const now = new Date();
    const pingStarted = performance.now();
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    const dbLatencyMs = Math.round(performance.now() - pingStarted);
    const prevSince = new Date(since.getTime() - days * DAY_MS);
    const prevEnd = new Date(now.getTime() - days * DAY_MS);
    const unit = days === 1 ? 'hour' : 'day';
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const period = monthStart.toISOString().slice(0, 7);
    const prevPeriod = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);

    const staff = await this.staffOrgIds();

    const q = this.prisma;
    const [
      [orgs],
      [users],
      [leads],
      sources,
      [calls],
      [sms],
      [meetings],
      trend,
      [assistant],
      [integrations],
      broken,
      newest,
      top,
    ] = await Promise.all([
      q.$queryRaw<OrgRow[]>`
        SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
               count(*) FILTER (WHERE status <> 'active')::int AS inactive,
               count(*) FILTER (WHERE created_at >= ${since})::int AS new_cur,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS new_prev
          FROM organizations
         WHERE id <> ALL(${staff}::uuid[])`,

      q.$queryRaw<UserRow[]>`
        SELECT count(*) FILTER (WHERE u.status = 'active' AND o.status = 'active')::int AS active,
               count(*) FILTER (WHERE u.last_login_at >= ${since})::int AS seen_cur,
               count(*) FILTER (WHERE u.created_at >= ${since})::int AS new_cur,
               count(*) FILTER (WHERE u.created_at >= ${prevSince} AND u.created_at < ${prevEnd})::int AS new_prev,
               count(*) FILTER (WHERE u.email_verified_at IS NULL AND u.status = 'active')::int AS unverified
          FROM users u
          JOIN organizations o ON o.id = u.organization_id
         WHERE u.organization_id <> ALL(${staff}::uuid[])`,

      q.$queryRaw<LeadRow[]>`
        WITH l AS (
          SELECT * FROM leads
           WHERE organization_id <> ALL(${staff}::uuid[])
             AND merged_into_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM import_rows r
                              WHERE r.lead_id = leads.id AND r.review_state IN ('pending','rejected'))
        ),
        delays AS (
          SELECT extract(epoch FROM first_contact_at - created_at)::float8 AS s
            FROM l
           WHERE created_at >= ${since} AND first_contact_at IS NOT NULL AND first_contact_at >= created_at
        )
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE created_at >= ${since})::int AS cur,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS prev,
               count(*) FILTER (WHERE created_at >= ${since} AND status IN ('appointment_booked','closed'))::int AS booked_cur,
               (SELECT coalesce(json_agg(json_build_object('status', status, 'n', n)), '[]'::json)
                  FROM (SELECT status, count(*)::int AS n FROM l GROUP BY status) s) AS by_status,
               count(*) FILTER (WHERE temperature = 'hot'
                                  AND status NOT IN ('appointment_booked','not_interested','unresponsive','invalid','closed'))::int AS hot,
               count(*) FILTER (WHERE temperature = 'warm'
                                  AND status NOT IN ('appointment_booked','not_interested','unresponsive','invalid','closed'))::int AS warm,
               count(*) FILTER (WHERE temperature = 'cold'
                                  AND status NOT IN ('appointment_booked','not_interested','unresponsive','invalid','closed'))::int AS cold,
               count(*) FILTER (WHERE needs_review)::int AS needs_review,
               -- Arrived in the last week, over an hour ago, and nothing has reached them: outreach may be stuck.
               count(*) FILTER (WHERE status = 'new' AND first_contact_at IS NULL AND NOT dnc_status AND NOT automation_paused
                                  AND created_at < now() - interval '1 hour' AND created_at >= now() - interval '7 days')::int AS stuck_new,
               count(*) FILTER (WHERE temperature = 'hot' AND assigned_to_id IS NULL
                                  AND status NOT IN ('appointment_booked','not_interested','unresponsive','invalid','closed'))::int AS hot_unassigned,
               (SELECT count(*)::int FROM delays) AS contacted_sample,
               (SELECT count(*)::int FROM delays WHERE s <= 60) AS contacted_within_60,
               (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY s) FROM delays) AS median_delay_seconds
          FROM l`,

      q.$queryRaw<SourceRow[]>`
        SELECT src.provider::text AS provider, count(*)::int AS n
          FROM leads l
          LEFT JOIN lead_sources src ON src.id = l.lead_source_id
         WHERE l.organization_id <> ALL(${staff}::uuid[])
           AND l.created_at >= ${since}
           AND l.merged_into_id IS NULL
           AND NOT EXISTS (SELECT 1 FROM import_rows r
                            WHERE r.lead_id = l.id AND r.review_state IN ('pending','rejected'))
         GROUP BY 1
         ORDER BY 2 DESC`,

      q.$queryRaw<CallRow[]>`
        SELECT count(*) FILTER (WHERE created_at >= ${since})::int AS cur,
               count(*) FILTER (WHERE created_at < ${prevEnd})::int AS prev,
               count(*) FILTER (WHERE created_at >= ${since} AND disposition = 'connected')::int AS connected,
               count(*) FILTER (WHERE created_at >= ${since} AND (status = 'failed' OR disposition = 'failed'))::int AS failed,
               coalesce(sum(duration_seconds) FILTER (WHERE created_at >= ${since}), 0)::float8 AS seconds
          FROM calls
         WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${prevSince}`,

      q.$queryRaw<SmsRow[]>`
        SELECT count(*) FILTER (WHERE direction = 'outbound' AND created_at >= ${since})::int AS sent_cur,
               count(*) FILTER (WHERE direction = 'outbound' AND created_at < ${prevEnd})::int AS sent_prev,
               count(*) FILTER (WHERE direction = 'outbound' AND created_at >= ${since} AND delivery_status = 'delivered')::int AS delivered,
               count(*) FILTER (WHERE direction = 'outbound' AND created_at >= ${since} AND delivery_status = 'failed')::int AS failed,
               count(*) FILTER (WHERE direction = 'inbound' AND created_at >= ${since})::int AS inbound
          FROM messages
         WHERE organization_id <> ALL(${staff}::uuid[]) AND channel = 'sms' AND created_at >= ${prevSince}`,

      q.$queryRaw<MeetingRow[]>`
        SELECT count(*) FILTER (WHERE created_at >= ${since})::int AS cur,
               count(*) FILTER (WHERE created_at >= ${prevSince} AND created_at < ${prevEnd})::int AS prev,
               count(*) FILTER (WHERE status = 'scheduled' AND starts_at >= now())::int AS upcoming
          FROM calendar_meetings
         WHERE organization_id <> ALL(${staff}::uuid[]) AND lead_id IS NOT NULL AND status <> 'canceled'`,

      q.$queryRaw<TrendRow[]>`
        WITH b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, now() AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        lo AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM leads
           WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${since}
             AND merged_into_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM import_rows r
                              WHERE r.lead_id = leads.id AND r.review_state IN ('pending','rejected'))
           GROUP BY 1
        ),
        ca AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM calls
           WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${since}
           GROUP BY 1
        ),
        tx AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM messages
           WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${since}
             AND direction = 'outbound' AND channel = 'sms'
           GROUP BY 1
        ),
        su AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS n FROM organizations
           WHERE id <> ALL(${staff}::uuid[]) AND created_at >= ${since}
           GROUP BY 1
        )
        SELECT to_char(b.t, 'YYYY-MM-DD"T"HH24:MI') AS at,
               coalesce(lo.n, 0) AS leads, coalesce(ca.n, 0) AS calls,
               coalesce(tx.n, 0) AS texts, coalesce(su.n, 0) AS signups
          FROM b
          LEFT JOIN lo USING (t) LEFT JOIN ca USING (t) LEFT JOIN tx USING (t) LEFT JOIN su USING (t)
         ORDER BY b.t`,

      q.$queryRaw<AssistantRow[]>`
        SELECT coalesce(sum(requests) FILTER (WHERE period = ${period}), 0)::float8 AS requests,
               coalesce(sum(cost_micros) FILTER (WHERE period = ${period}), 0)::float8 AS cost_micros,
               coalesce(sum(input_tokens) FILTER (WHERE period = ${period}), 0)::float8 AS input_tokens,
               coalesce(sum(output_tokens) FILTER (WHERE period = ${period}), 0)::float8 AS output_tokens,
               count(*) FILTER (WHERE period = ${period} AND requests > 0)::int AS orgs,
               coalesce(sum(requests) FILTER (WHERE period = ${prevPeriod}), 0)::float8 AS prev_requests,
               coalesce(sum(cost_micros) FILTER (WHERE period = ${prevPeriod}), 0)::float8 AS prev_cost_micros
          FROM assistant_usage
         WHERE organization_id <> ALL(${staff}::uuid[]) AND period IN (${period}, ${prevPeriod})`,

      q.$queryRaw<IntegrationRow[]>`
        SELECT (SELECT count(*)::int FROM integration_connections
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND status = 'connected') AS connected,
               (SELECT count(*)::int FROM integration_connections
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND status = 'reauth_required') AS reauth,
               (SELECT count(*)::int FROM integration_connections
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND status = 'error') AS error,
               (SELECT count(*)::int FROM integration_sync_runs
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND queued_at >= ${since} AND status = 'succeeded') AS runs_ok,
               (SELECT count(*)::int FROM integration_sync_runs
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND queued_at >= ${since} AND status = 'failed') AS runs_failed,
               (SELECT count(*)::int FROM integration_sync_runs
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND status IN ('queued','running')) AS runs_open,
               (SELECT count(*)::int FROM import_rows
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND review_state = 'pending' AND lead_id IS NOT NULL) AS import_pending`,

      q.$queryRaw<BrokenRow[]>`
        SELECT c.id, c.organization_id AS org_id, o.name AS org_name, c.provider, c.status::text AS status,
               c.last_error_message AS error, coalesce(c.last_error_at, c.updated_at) AS at
          FROM integration_connections c
          JOIN organizations o ON o.id = c.organization_id
         WHERE c.organization_id <> ALL(${staff}::uuid[]) AND c.status IN ('reauth_required','error')
         ORDER BY coalesce(c.last_error_at, c.updated_at) DESC
         LIMIT 6`,

      q.$queryRaw<NewOrgRow[]>`
        SELECT o.id, o.name, o.status::text AS status, o.created_at,
               owner.name AS owner_name, owner.email AS owner_email,
               (SELECT count(*)::int FROM users u WHERE u.organization_id = o.id) AS members,
               (SELECT count(*)::int FROM leads l WHERE l.organization_id = o.id AND l.merged_into_id IS NULL) AS leads,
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
         WHERE o.id <> ALL(${staff}::uuid[])
         ORDER BY o.created_at DESC
         LIMIT 8`,

      q.$queryRaw<TopOrgRow[]>`
        SELECT o.id, o.name, t.leads, t.booked,
               (SELECT count(*)::int FROM calls c WHERE c.organization_id = o.id AND c.created_at >= ${since}) AS calls
          FROM (SELECT organization_id, count(*)::int AS leads,
                       count(*) FILTER (WHERE status IN ('appointment_booked','closed'))::int AS booked
                  FROM leads
                 WHERE organization_id <> ALL(${staff}::uuid[]) AND created_at >= ${since} AND merged_into_id IS NULL
                 GROUP BY organization_id
                 ORDER BY 2 DESC
                 LIMIT 6) t
          JOIN organizations o ON o.id = t.organization_id
         ORDER BY t.leads DESC`,
    ]);

    const sample = leads.contacted_sample;
    const smsSettled = sms.delivered + sms.failed;
    const syncRuns = integrations.runs_ok + integrations.runs_failed;

    return {
      generatedAt: now.toISOString(),
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      organizations: {
        active: orgs.active,
        inactive: orgs.inactive,
        newInRange: orgs.new_cur,
        newChangePct: pctChange(orgs.new_cur, orgs.new_prev),
      },
      users: {
        active: users.active,
        signedInInRange: users.seen_cur,
        newInRange: users.new_cur,
        newChangePct: pctChange(users.new_cur, users.new_prev),
        unverified: users.unverified,
      },
      leads: {
        total: leads.total,
        inRange: leads.cur,
        changePct: pctChange(leads.cur, leads.prev),
        bookedInRange: leads.booked_cur,
        bookedRatePct: share(leads.booked_cur, leads.cur),
        byStatus: Object.fromEntries(leads.by_status.map((s) => [s.status, s.n])) as Record<string, number>,
        openByTemperature: { hot: leads.hot, warm: leads.warm, cold: leads.cold },
        bySource: sources.map((s) => ({ provider: s.provider ?? 'MANUAL', count: s.n })),
      },
      speedToLead: {
        sample,
        medianSeconds: sample ? Math.round(leads.median_delay_seconds ?? 0) : null,
        within60sPct: share(leads.contacted_within_60, sample),
      },
      calls: {
        inRange: calls.cur,
        changePct: pctChange(calls.cur, calls.prev),
        connected: calls.connected,
        connectedPct: share(calls.connected, calls.cur),
        failed: calls.failed,
        minutes: Math.round(calls.seconds / 60),
      },
      sms: {
        sentInRange: sms.sent_cur,
        changePct: pctChange(sms.sent_cur, sms.sent_prev),
        delivered: sms.delivered,
        failed: sms.failed,
        deliveryRatePct: share(sms.delivered, smsSettled),
        repliesInRange: sms.inbound,
      },
      appointments: {
        bookedInRange: meetings.cur,
        changePct: pctChange(meetings.cur, meetings.prev),
        upcoming: meetings.upcoming,
      },
      assistant: {
        period,
        requests: assistant.requests,
        requestsChangePct: pctChange(assistant.requests, assistant.prev_requests),
        costUsd: assistant.cost_micros / 1_000_000,
        costChangePct: pctChange(assistant.cost_micros, assistant.prev_cost_micros),
        inputTokens: assistant.input_tokens,
        outputTokens: assistant.output_tokens,
        activeOrganizations: assistant.orgs,
      },
      integrations: {
        connected: integrations.connected,
        reauthRequired: integrations.reauth,
        error: integrations.error,
        syncRunsSucceeded: integrations.runs_ok,
        syncRunsFailed: integrations.runs_failed,
        syncSuccessPct: share(integrations.runs_ok, syncRuns),
        syncRunsInProgress: integrations.runs_open,
        broken: broken.map((b) => ({
          id: b.id,
          organizationId: b.org_id,
          organizationName: b.org_name,
          provider: b.provider,
          status: b.status,
          error: b.error,
          at: b.at?.toISOString() ?? null,
        })),
      },
      attention: {
        leadsNeedingReview: leads.needs_review,
        leadsAwaitingImportReview: integrations.import_pending,
        newLeadsNotContacted: leads.stuck_new,
        hotLeadsUnassigned: leads.hot_unassigned,
        connectionsNeedingReconnect: integrations.reauth + integrations.error,
        syncRunsFailed: integrations.runs_failed,
        unverifiedUsers: users.unverified,
      },
      health: { databaseLatencyMs: dbLatencyMs },
      trend,
      newestOrganizations: newest.map((o) => ({
        id: o.id,
        name: o.name,
        status: o.status,
        createdAt: o.created_at.toISOString(),
        ownerName: o.owner_name || null,
        ownerEmail: o.owner_email,
        members: o.members,
        leads: o.leads,
        lastActiveAt: o.last_active?.toISOString() ?? null,
      })),
      topOrganizations: top.map((o) => ({ id: o.id, name: o.name, leads: o.leads, booked: o.booked, calls: o.calls })),
    };
  }

  /** The organizations that hold the Admin role: RealtyVA's own, never counted as customers. */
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
