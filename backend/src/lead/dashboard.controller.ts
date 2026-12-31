import { Controller, Get } from '@nestjs/common';
import { LeadStatus } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { CONSENT_REVIEW_REASON } from './consent';
import { INACTIVE_STATUSES } from './lead-status';
import { UP_NEXT_SQL, seesWholeOffice } from './lead-scope';

const DAY_MS = 24 * 60 * 60 * 1000;
const CLOSED_STATUSES = [LeadStatus.appointment_booked, ...INACTIVE_STATUSES];

interface SummaryRow {
  by_status: { status: string; n: number }[];
  temp_hot: number;
  temp_warm: number;
  temp_cold: number;
  temp_unrated: number;
  last7: number;
  prev7: number;
  hot_unassigned: number;
  never_contacted: number;
  needs_review: number;
  awaiting_import_review: number;
  contacted_sample: number;
  contacted_within_60: number;
  median_delay_seconds: number | null;
  calls_by_status: Record<string, number> | null;
  calls_by_result: Record<string, number> | null;
  upcoming_appointments: number;
  sources: { name: string | null; source_id: string | null; count: number }[] | null;
}

interface TrendRow {
  day: string;
  leads: number;
  calls: number;
  texts: number;
}

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The overview in one round trip: the whole office with dashboard.view_all (or lead.view_all),
   * otherwise only the leads assigned to the caller, and their calls and meetings.
   */
  @Get()
  @RequirePermissions(PERMISSIONS.DASHBOARD_VIEW)
  async summary(@CurrentAuth() auth: AuthContext) {
    const org = auth.organizationId;
    const all = seesWholeOffice(auth, PERMISSIONS.DASHBOARD_VIEW_ALL);
    const me = auth.userId;
    const now = Date.now();
    const since7 = new Date(now - 7 * DAY_MS);
    const since14 = new Date(now - 14 * DAY_MS);
    const since30 = new Date(now - 30 * DAY_MS);
    const closed = CLOSED_STATUSES as string[];

    const [[row], trend] = await Promise.all([this.prisma.$queryRaw<SummaryRow[]>`
      -- Leads still waiting in Import Review (or rejected there), and leads typed in by hand that wait
      -- for consent, are hidden everywhere else (OUTSIDE_CONSENT_REVIEW), so they must not be counted
      -- here either: filter once, in the CTE every tile reads. The totals then match the Leads page.
      WITH l AS (
        SELECT * FROM leads
         WHERE organization_id = ${org}::uuid
           AND merged_into_id IS NULL
           AND (${all}::boolean OR assigned_to_id = ${me}::uuid)
           AND NOT (${CONSENT_REVIEW_REASON} = ANY(review_reasons))
           AND NOT EXISTS (SELECT 1 FROM import_rows r
                            WHERE r.lead_id = leads.id
                              AND r.review_state IN ('pending','rejected'))
      ),
      -- Speed to lead: from arrival to the strategy's first step that really went (a text sent, a call
      -- queued), so a wait on the first step counts; leads from before the step log use first_contact_at.
      delays AS (
        SELECT extract(epoch FROM date_trunc('milliseconds', coalesce(
                 (SELECT min(e.created_at) FROM lead_events e
                   WHERE e.lead_id = l.id AND e.source = 'strategy' AND e.type = 'step_sent'),
                 first_contact_at))
               - date_trunc('milliseconds', created_at))::float8 AS s
          FROM l
         WHERE created_at >= ${since30} AND first_contact_at IS NOT NULL
      ),
      -- Each call of the last 7 days as the one result an owner reads: a call that ended on voicemail
      -- is "completed" for the phone network but nobody talked, so the result comes from how the call
      -- ended (disposition), not from its status alone. Calls from before dispositions fall back to status.
      results AS (
        SELECT CASE
                 WHEN status IN ('queued','ringing','in_progress') THEN 'running'
                 WHEN status = 'failed' OR disposition IN ('failed','invalid_number') THEN 'failed'
                 WHEN disposition = 'voicemail' THEN 'voicemail'
                 WHEN status = 'no_answer' OR disposition IN ('no_answer','busy','rejected','short') THEN 'no_answer'
                 WHEN handoff_requested THEN 'handoff'
                 ELSE 'talked'
               END AS result
          FROM calls
         WHERE organization_id = ${org}::uuid AND created_at >= ${since7}
           AND (${all}::boolean OR lead_id IN (SELECT id FROM l))
      )
      SELECT
        (SELECT coalesce(json_agg(json_build_object('status', status, 'n', n)), '[]'::json)
           FROM (SELECT status, count(*)::int AS n FROM l GROUP BY status) s) AS by_status,
        count(*) FILTER (WHERE temperature = 'hot'  AND status <> ALL(${closed}::lead_status[]))::int AS temp_hot,
        count(*) FILTER (WHERE temperature = 'warm' AND status <> ALL(${closed}::lead_status[]))::int AS temp_warm,
        count(*) FILTER (WHERE temperature = 'cold' AND status <> ALL(${closed}::lead_status[]))::int AS temp_cold,
        count(*) FILTER (WHERE temperature IS NULL  AND status <> ALL(${closed}::lead_status[]))::int AS temp_unrated,
        count(*) FILTER (WHERE created_at >= ${since7})::int AS last7,
        -- The week before last7, so the tile can say which way the week went.
        count(*) FILTER (WHERE created_at >= ${since14} AND created_at < ${since7})::int AS prev7,
        count(*) FILTER (WHERE temperature = 'hot' AND status <> ALL(${closed}::lead_status[]) AND assigned_to_id IS NULL)::int AS hot_unassigned,
        -- Leads → Up next: what the AI reaches next by itself. Saved-only and Needs review leads have their own places.
        count(*) FILTER (WHERE ${UP_NEXT_SQL})::int AS never_contacted,
        -- Counted as All Leads → Needs review lists them (a manual lead awaiting consent is not in l at all).
        count(*) FILTER (WHERE needs_review)::int AS needs_review,
        -- Rows the owner has not approved or rejected yet, and leads added by hand that wait for consent:
        -- both are excluded from l above, so without this the dashboard would never mention them at all.
        ((SELECT count(*) FROM import_rows
           WHERE organization_id = ${org}::uuid AND review_state = 'pending' AND lead_id IS NOT NULL
             AND ${all}::boolean)
         + (SELECT count(*) FROM leads c
             WHERE c.organization_id = ${org}::uuid AND c.merged_into_id IS NULL
               AND ${CONSENT_REVIEW_REASON} = ANY(c.review_reasons)
               AND NOT EXISTS (SELECT 1 FROM import_rows r WHERE r.lead_id = c.id)
               AND ${all}::boolean))::int AS awaiting_import_review,
        -- A first contact stamped before the lead's own arrival is a record that was back-dated, not a
        -- fast answer: left out, so it cannot pull the typical time down.
        (SELECT count(*)::int FROM delays WHERE s >= 0) AS contacted_sample,
        (SELECT count(*)::int FROM delays WHERE s >= 0 AND s <= 60) AS contacted_within_60,
        (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY s) FROM delays WHERE s >= 0) AS median_delay_seconds,
        (SELECT json_object_agg(status, n)
           FROM (SELECT status, count(*)::int AS n FROM calls
                  WHERE organization_id = ${org}::uuid AND created_at >= ${since7}
                    AND (${all}::boolean OR lead_id IN (SELECT id FROM l))
                  GROUP BY status) c) AS calls_by_status,
        (SELECT json_object_agg(result, n)
           FROM (SELECT result, count(*)::int AS n FROM results GROUP BY result) c) AS calls_by_result,
        (SELECT count(*)::int FROM calendar_meetings
          WHERE organization_id = ${org}::uuid AND lead_id IS NOT NULL
            AND starts_at >= ${new Date(now)} AND status = 'scheduled'
            AND (${all}::boolean OR lead_id IN (SELECT id FROM l))) AS upcoming_appointments,
        (SELECT json_agg(json_build_object('source_id', g.lead_source_id, 'name', src.name, 'count', g.n)
                         ORDER BY g.n DESC, src.name)
           FROM (SELECT lead_source_id, count(*)::int AS n FROM l
                  WHERE created_at >= ${since30} GROUP BY lead_source_id) g
           LEFT JOIN lead_sources src
             ON src.id = g.lead_source_id AND src.organization_id = ${org}::uuid) AS sources
      FROM l`, this.trend(org, all, me)]);

    const byStatus = Object.fromEntries(row.by_status.map((g) => [g.status, g.n]));
    const calls = row.calls_by_status ?? {};
    const sample = row.contacted_sample;
    // The tile and the chart beside it must tell one story: with the trend read, "the last 7 days" is the
    // chart's last seven days (today and the six before, in the office's time zone) and the week before
    // is its first seven. Without it (the trend is extra and may fail), the rolling 7 x 24 hours.
    const sumLeads = (days: TrendRow[]) => days.reduce((n, d) => n + d.leads, 0);
    const byDay = trend.length === 14;
    return {
      leads: {
        total: row.by_status.reduce((sum, g) => sum + g.n, 0),
        last7Days: byDay ? sumLeads(trend.slice(7)) : row.last7,
        previous7Days: byDay ? sumLeads(trend.slice(0, 7)) : row.prev7,
        byStatus,
        byTemperature: { hot: row.temp_hot, warm: row.temp_warm, cold: row.temp_cold, unrated: row.temp_unrated },
      },
      speedToLead: {
        sample,
        medianSeconds: sample ? Math.round(row.median_delay_seconds ?? 0) : null,
        within60sPct: sample ? Math.round((row.contacted_within_60 / sample) * 100) : null,
      },
      attention: {
        hotUnassigned: row.hot_unassigned,
        neverContacted: row.never_contacted,
        needsReview: row.needs_review,
        awaitingImportReview: row.awaiting_import_review,
      },
      calls7Days: {
        total: Object.values(calls).reduce((a, b) => a + b, 0),
        byStatus: calls,
        // talked | handoff | voicemail | no_answer | failed | running: one result per call.
        byResult: row.calls_by_result ?? {},
      },
      upcomingAppointments: row.upcoming_appointments,
      sources30Days: (row.sources ?? []).map((s) => ({
        // No lead source means the lead was typed in on the Leads screen (ManualLeadService);
        // a source row is only ever hard-deleted while provisional, before it can own a lead.
        name: s.source_id ? (s.name ?? 'Removed source') : 'Added manually',
        count: s.count,
      })),
      trend14Days: trend,
    };
  }

  /**
   * The last 14 days, one row per day in the office's time zone (today last): leads that arrived,
   * AI calls placed and texts sent (not the ones that failed), for the leads the summary counts (`all`, or those assigned to `me`).
   * Days with nothing are zero rows, so the chart has no gaps.
   * The chart is extra: if this read fails the rest of the dashboard still loads, with no trend.
   */
  private async trend(org: string, all: boolean, me: string): Promise<TrendRow[]> {
    try {
      return await this.prisma.$queryRaw<TrendRow[]>`
        WITH mine AS (
          SELECT id FROM leads WHERE organization_id = ${org}::uuid AND assigned_to_id = ${me}::uuid
        ),
        tz AS (
          SELECT coalesce((SELECT timezone FROM org_settings WHERE organization_id = ${org}::uuid), 'America/New_York') AS z
        ),
        days AS (
          SELECT generate_series(
                   (now() AT TIME ZONE (SELECT z FROM tz))::date - 13,
                   (now() AT TIME ZONE (SELECT z FROM tz))::date,
                   interval '1 day')::date AS d
        ),
        lo AS (
          SELECT (created_at AT TIME ZONE (SELECT z FROM tz))::date AS d, count(*)::int AS n
            FROM leads
           WHERE organization_id = ${org}::uuid AND created_at >= now() - interval '15 days'
             AND merged_into_id IS NULL
             AND (${all}::boolean OR assigned_to_id = ${me}::uuid)
             -- Same rule as the summary: rows still in (or rejected from) Import Review, and leads added
             -- by hand that wait for consent, are not leads yet.
             AND NOT (${CONSENT_REVIEW_REASON} = ANY(review_reasons))
             AND NOT EXISTS (SELECT 1 FROM import_rows r
                              WHERE r.lead_id = leads.id AND r.review_state IN ('pending','rejected'))
           GROUP BY 1
        ),
        ca AS (
          SELECT (created_at AT TIME ZONE (SELECT z FROM tz))::date AS d, count(*)::int AS n
            FROM calls
           WHERE organization_id = ${org}::uuid AND created_at >= now() - interval '15 days'
             AND (${all}::boolean OR lead_id IN (SELECT id FROM mine))
           GROUP BY 1
        ),
        tx AS (
          SELECT (created_at AT TIME ZONE (SELECT z FROM tz))::date AS d, count(*)::int AS n
            FROM messages
           WHERE organization_id = ${org}::uuid AND created_at >= now() - interval '15 days'
             AND direction = 'outbound' AND channel = 'sms'
             -- A text the carrier refused never reached anyone: it is not a text sent.
             AND delivery_status <> 'failed'
             AND (${all}::boolean OR lead_id IN (SELECT id FROM mine))
           GROUP BY 1
        )
        SELECT to_char(days.d, 'YYYY-MM-DD') AS day,
               coalesce(lo.n, 0) AS leads, coalesce(ca.n, 0) AS calls, coalesce(tx.n, 0) AS texts
          FROM days
          LEFT JOIN lo USING (d)
          LEFT JOIN ca USING (d)
          LEFT JOIN tx USING (d)
         ORDER BY days.d`;
    } catch {
      return [];
    }
  }
}
