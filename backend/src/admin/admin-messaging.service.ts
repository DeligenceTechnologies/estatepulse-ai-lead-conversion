import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService, type DashboardRange } from './admin-dashboard.service';

const DAY_MS = 86_400_000;
/** integrations.last_error_code while Telnyx refuses an organization's key (TelnyxCredentialsService). */
const KEY_REJECTED = 'TELNYX_KEY_REJECTED';
/** Below this delivery rate an organization with real traffic is flagged. */
export const LOW_DELIVERY_RATE = 90;
/** Texts needed before a delivery rate means anything. */
const MIN_TEXTS_FOR_RATE = 20;

export const MESSAGING_ORG_FILTERS = ['all', 'attention', 'active', 'no_account'] as const;
export type MessagingOrgFilter = (typeof MESSAGING_ORG_FILTERS)[number];
export const MESSAGING_ORG_SORTS = ['texts', 'calls', 'delivery', 'failed', 'name'] as const;
export type MessagingOrgSort = (typeof MESSAGING_ORG_SORTS)[number];

export const LOG_KINDS = ['texts', 'calls'] as const;
export type LogKind = (typeof LOG_KINDS)[number];
export const TEXT_STATUSES = ['all', 'delivered', 'failed', 'pending', 'inbound'] as const;
export const CALL_STATUSES = ['all', 'connected', 'no_answer', 'voicemail', 'failed', 'transfer'] as const;
export const LOG_PAGE_SIZES = [25, 50, 100] as const;

/** Why an organization's texting or calling needs a look, most serious first. */
export type MessagingIssue = 'key_rejected' | 'no_account' | 'no_number' | 'low_delivery' | 'failures';

const ISSUE_RANK: Record<MessagingIssue, number> = { key_rejected: 0, no_account: 1, no_number: 2, low_delivery: 3, failures: 4 };

/** "•••• 0123": enough to tell numbers apart, without putting a customer's lead's number on screen. */
const maskPhone = (phone: string | null) => (phone ? `•••• ${phone.replace(/\D/g, '').slice(-4)}` : null);
const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(' ').trim() || null;
const rate = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export interface MessagingLogQuery {
  kind: LogKind;
  status: string;
  days: DashboardRange;
  orgId: string | null;
  q: string;
  page: number;
  pageSize: number;
}

/**
 * SMS and calls across every customer organization (RealtyVA staff's own organization left out):
 * volumes and rates against the period before, why texts fail, how calls end, each organization's
 * Telnyx account, and a log of every text and call. Lead phones are masked.
 */
@Injectable()
export class AdminMessagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
  ) {}

  /** Start of the range in `tz` (today, or the last `days` days including today), as the dashboard counts it. */
  private async range(days: DashboardRange, tz: string) {
    const [{ since }] = await this.prisma.$queryRaw<{ since: Date }[]>`
      SELECT ((date_trunc('day', now() AT TIME ZONE ${tz}) - ${days - 1}::int * interval '1 day') AT TIME ZONE ${tz}) AS since`;
    const now = new Date();
    return { since, prevSince: new Date(since.getTime() - days * DAY_MS), prevEnd: new Date(now.getTime() - days * DAY_MS), unit: days === 1 ? 'hour' : 'day' };
  }

  async overview(days: DashboardRange, tz: string, orgId: string | null) {
    const { since, prevSince, prevEnd, unit } = await this.range(days, tz);
    const staff = await this.dashboard.staffOrgIds();
    const scope = Prisma.sql`organization_id <> ALL(${staff}::uuid[]) ${orgId ? Prisma.sql`AND organization_id = ${orgId}::uuid` : Prisma.empty}`;
    const cur = Prisma.sql`created_at >= ${since}`;
    const prev = Prisma.sql`created_at >= ${prevSince} AND created_at < ${prevEnd}`;

    const [[texts], [calls], [transfers], [optOuts], trend, outcomes, failures, heat, [accounts]] = await Promise.all([
      this.prisma.$queryRaw<Record<string, number>[]>`
        SELECT count(*) FILTER (WHERE direction = 'outbound' AND ${cur})::int AS sent,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered' AND ${cur})::int AS delivered,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed' AND ${cur})::int AS failed,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status IN ('pending','sent') AND ${cur})::int AS pending,
               count(*) FILTER (WHERE direction = 'outbound' AND sender_type = 'ai' AND ${cur})::int AS by_ai,
               count(*) FILTER (WHERE direction = 'outbound' AND sender_type = 'user' AND ${cur})::int AS by_agent,
               count(*) FILTER (WHERE direction = 'inbound' AND ${cur})::int AS received,
               count(DISTINCT lead_id) FILTER (WHERE direction = 'outbound' AND ${cur})::int AS leads_texted,
               count(DISTINCT lead_id) FILTER (WHERE direction = 'inbound' AND ${cur})::int AS leads_replied,
               count(*) FILTER (WHERE direction = 'outbound' AND ${prev})::int AS prev_sent,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered' AND ${prev})::int AS prev_delivered,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed' AND ${prev})::int AS prev_failed,
               count(DISTINCT lead_id) FILTER (WHERE direction = 'outbound' AND ${prev})::int AS prev_leads_texted,
               count(DISTINCT lead_id) FILTER (WHERE direction = 'inbound' AND ${prev})::int AS prev_leads_replied
          FROM messages WHERE ${scope} AND channel = 'sms' AND created_at >= ${prevSince}`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        SELECT count(*) FILTER (WHERE ${cur})::int AS placed,
               count(*) FILTER (WHERE ${cur} AND direction = 'inbound')::int AS inbound,
               count(*) FILTER (WHERE ${cur} AND disposition = 'connected')::int AS connected,
               count(*) FILTER (WHERE ${cur} AND disposition = 'voicemail')::int AS voicemail,
               count(*) FILTER (WHERE ${cur} AND (status = 'failed' OR disposition IN ('failed','invalid_number')))::int AS failed,
               count(*) FILTER (WHERE ${cur} AND status IN ('queued','ringing','in_progress'))::int AS live,
               coalesce(sum(duration_seconds) FILTER (WHERE ${cur}), 0)::int AS seconds,
               coalesce(round(avg(duration_seconds) FILTER (WHERE ${cur} AND disposition = 'connected')), 0)::int AS avg_connected_seconds,
               count(*) FILTER (WHERE ${cur} AND dnc_detected)::int AS dnc,
               count(*) FILTER (WHERE ${prev})::int AS prev_placed,
               count(*) FILTER (WHERE ${prev} AND disposition = 'connected')::int AS prev_connected,
               coalesce(sum(duration_seconds) FILTER (WHERE ${prev}), 0)::int AS prev_seconds
          FROM calls WHERE ${scope} AND created_at >= ${prevSince}`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE status = 'connected')::int AS connected,
               count(*) FILTER (WHERE status = 'no_agent')::int AS no_agent,
               count(*) FILTER (WHERE status = 'abandoned')::int AS abandoned,
               count(*) FILTER (WHERE status = 'failed')::int AS failed
          FROM call_transfers WHERE ${scope} AND ${cur}`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        SELECT count(*) FILTER (WHERE ${cur})::int AS current, count(*) FILTER (WHERE ${prev})::int AS prev
          FROM contact_suppressions WHERE ${scope} AND created_at >= ${prevSince}`,
      this.prisma.$queryRaw<
        { t: Date; sent: number; delivered: number; failed: number; received: number; calls: number; connected: number; minutes: number }[]
      >`
        WITH b AS (
          SELECT generate_series(date_trunc(${unit}, ${since}::timestamptz AT TIME ZONE ${tz}),
                                 date_trunc(${unit}, now() AT TIME ZONE ${tz}),
                                 ('1 ' || ${unit})::interval) AS t
        ),
        m AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t,
                 count(*) FILTER (WHERE direction = 'outbound')::int AS sent,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered')::int AS delivered,
                 count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed')::int AS failed,
                 count(*) FILTER (WHERE direction = 'inbound')::int AS received
            FROM messages WHERE ${scope} AND channel = 'sms' AND ${cur} GROUP BY 1
        ),
        c AS (
          SELECT date_trunc(${unit}, created_at AT TIME ZONE ${tz}) AS t, count(*)::int AS calls,
                 count(*) FILTER (WHERE disposition = 'connected')::int AS connected,
                 round(coalesce(sum(duration_seconds), 0) / 60.0)::int AS minutes
            FROM calls WHERE ${scope} AND ${cur} GROUP BY 1
        )
        SELECT b.t, coalesce(m.sent, 0) AS sent, coalesce(m.delivered, 0) AS delivered, coalesce(m.failed, 0) AS failed,
               coalesce(m.received, 0) AS received, coalesce(c.calls, 0) AS calls, coalesce(c.connected, 0) AS connected,
               coalesce(c.minutes, 0) AS minutes
          FROM b LEFT JOIN m USING (t) LEFT JOIN c USING (t) ORDER BY b.t`,
      this.prisma.$queryRaw<{ outcome: string; n: number; seconds: number }[]>`
        SELECT CASE WHEN status IN ('queued','ringing','in_progress') THEN 'in_progress'
                    WHEN disposition IS NULL THEN CASE WHEN status = 'failed' THEN 'failed' WHEN status = 'no_answer' THEN 'no_answer' ELSE 'unknown' END
                    ELSE disposition::text END AS outcome,
               count(*)::int AS n, coalesce(sum(duration_seconds), 0)::int AS seconds
          FROM calls WHERE ${scope} AND ${cur} GROUP BY 1 ORDER BY 2 DESC`,
      this.prisma.$queryRaw<{ code: string | null; reason: string | null; n: number; orgs: number; carrier: string | null; last_at: Date }[]>`
        SELECT failure_code AS code, max(failure_reason) AS reason, count(*)::int AS n, count(DISTINCT organization_id)::int AS orgs,
               mode() WITHIN GROUP (ORDER BY carrier) AS carrier, max(created_at) AS last_at
          FROM messages
         WHERE ${scope} AND channel = 'sms' AND direction = 'outbound' AND delivery_status = 'failed' AND ${cur}
         GROUP BY failure_code ORDER BY 3 DESC LIMIT 10`,
      // Replies by weekday (1 = Monday) and hour, in each organization's own time zone.
      this.prisma.$queryRaw<{ dow: number; hour: number; n: number }[]>`
        SELECT extract(isodow FROM m.created_at AT TIME ZONE coalesce(s.timezone, 'America/New_York'))::int AS dow,
               extract(hour FROM m.created_at AT TIME ZONE coalesce(s.timezone, 'America/New_York'))::int AS hour,
               count(*)::int AS n
          FROM messages m LEFT JOIN org_settings s ON s.organization_id = m.organization_id
         WHERE m.organization_id <> ALL(${staff}::uuid[]) ${orgId ? Prisma.sql`AND m.organization_id = ${orgId}::uuid` : Prisma.empty}
           AND m.channel = 'sms' AND m.direction = 'inbound' AND m.created_at >= ${since}
         GROUP BY 1, 2`,
      this.prisma.$queryRaw<Record<string, number>[]>`
        WITH t AS (
          SELECT DISTINCT ON (organization_id) organization_id, status, last_error_code, phone_number
            FROM integrations WHERE provider = 'telnyx' AND revoked_at IS NULL
           ORDER BY organization_id, (status = 'active') DESC, updated_at DESC
        )
        SELECT count(*)::int AS orgs,
               count(*) FILTER (WHERE t.status = 'active')::int AS connected,
               count(*) FILTER (WHERE t.status = 'active' AND t.last_error_code = ${KEY_REJECTED})::int AS key_rejected,
               count(*) FILTER (WHERE t.status = 'active' AND t.phone_number IS NULL)::int AS no_number
          FROM organizations o LEFT JOIN t ON t.organization_id = o.id
         WHERE o.id <> ALL(${staff}::uuid[]) ${orgId ? Prisma.sql`AND o.id = ${orgId}::uuid` : Prisma.empty}`,
    ]);

    const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
    for (const h of heat) if (h.dow >= 1 && h.dow <= 7 && h.hour >= 0 && h.hour < 24) heatmap[h.dow - 1][h.hour] = h.n;
    const settled = (d: number, f: number) => d + f;

    return {
      range: { days, since: since.toISOString(), bucket: unit, timeZone: tz },
      texts: {
        sent: texts.sent,
        delivered: texts.delivered,
        failed: texts.failed,
        pending: texts.pending,
        received: texts.received,
        byAi: texts.by_ai,
        byAgent: texts.by_agent,
        leadsTexted: texts.leads_texted,
        leadsReplied: texts.leads_replied,
        /** Delivered out of those with a final answer (delivered or failed): pending ones are not counted against it. */
        deliveryRate: rate(texts.delivered, settled(texts.delivered, texts.failed)),
        replyRate: rate(Math.min(texts.leads_replied, texts.leads_texted), texts.leads_texted),
        prev: {
          sent: texts.prev_sent,
          deliveryRate: rate(texts.prev_delivered, settled(texts.prev_delivered, texts.prev_failed)),
          replyRate: rate(Math.min(texts.prev_leads_replied, texts.prev_leads_texted), texts.prev_leads_texted),
          failed: texts.prev_failed,
        },
      },
      calls: {
        placed: calls.placed,
        inbound: calls.inbound,
        connected: calls.connected,
        voicemail: calls.voicemail,
        failed: calls.failed,
        live: calls.live,
        minutes: Math.round(calls.seconds / 60),
        avgConnectedSeconds: calls.avg_connected_seconds,
        dncDetected: calls.dnc,
        connectRate: rate(calls.connected, calls.placed - calls.live),
        prev: { placed: calls.prev_placed, minutes: Math.round(calls.prev_seconds / 60), connectRate: rate(calls.prev_connected, calls.prev_placed) },
      },
      transfers,
      optOuts: { current: optOuts.current, prev: optOuts.prev },
      trend: trend.map((r) => ({ ...r, t: r.t.toISOString() })),
      callOutcomes: outcomes.map((o) => ({ outcome: o.outcome, count: o.n, minutes: Math.round(o.seconds / 60) })),
      failureReasons: failures.map((f) => ({
        code: f.code,
        reason: f.code === null ? 'Not recorded (failed before reasons were tracked)' : f.reason,
        count: f.n,
        organizations: f.orgs,
        topCarrier: f.carrier,
        lastAt: f.last_at.toISOString(),
      })),
      replyHeatmap: heatmap,
      accounts: { organizations: accounts.orgs, connected: accounts.connected, keyRejected: accounts.key_rejected, noNumber: accounts.no_number, missing: accounts.orgs - accounts.connected },
    };
  }

  /** Every customer organization with its Telnyx account and its texting and calling in the period, worst first under "attention". */
  async organizations(days: DashboardRange, tz: string, opts: { filter: MessagingOrgFilter; sort: MessagingOrgSort; q: string; page: number; pageSize: number }) {
    const { since } = await this.range(days, tz);
    const staff = await this.dashboard.staffOrgIds();
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        name: string;
        status: string;
        leads: number;
        sent: number;
        delivered: number;
        failed: number;
        received: number;
        calls: number;
        connected: number;
        seconds: number;
        opt_outs: number;
        last_at: Date | null;
        account_status: string | null;
        account_label: string | null;
        phone_number: string | null;
        last_error_code: string | null;
        last_error_at: Date | null;
        account_since: Date | null;
      }[]
    >`
      WITH m AS (
        SELECT organization_id,
               count(*) FILTER (WHERE direction = 'outbound')::int AS sent,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'delivered')::int AS delivered,
               count(*) FILTER (WHERE direction = 'outbound' AND delivery_status = 'failed')::int AS failed,
               count(*) FILTER (WHERE direction = 'inbound')::int AS received,
               max(created_at) AS last_at
          FROM messages WHERE channel = 'sms' AND created_at >= ${since} GROUP BY 1
      ),
      c AS (
        SELECT organization_id, count(*)::int AS calls, count(*) FILTER (WHERE disposition = 'connected')::int AS connected,
               coalesce(sum(duration_seconds), 0)::int AS seconds, max(created_at) AS last_at
          FROM calls WHERE created_at >= ${since} GROUP BY 1
      ),
      o AS (SELECT organization_id, count(*)::int AS n FROM contact_suppressions WHERE created_at >= ${since} GROUP BY 1),
      l AS (SELECT organization_id, count(*)::int AS n FROM leads WHERE merged_into_id IS NULL GROUP BY 1),
      t AS (
        SELECT DISTINCT ON (organization_id) organization_id, status::text AS status, label, phone_number, last_error_code, last_error_at, created_at
          FROM integrations WHERE provider = 'telnyx' AND revoked_at IS NULL
         ORDER BY organization_id, (status = 'active') DESC, updated_at DESC
      )
      SELECT org.id, org.name, org.status::text AS status, coalesce(l.n, 0) AS leads,
             coalesce(m.sent, 0) AS sent, coalesce(m.delivered, 0) AS delivered, coalesce(m.failed, 0) AS failed, coalesce(m.received, 0) AS received,
             coalesce(c.calls, 0) AS calls, coalesce(c.connected, 0) AS connected, coalesce(c.seconds, 0) AS seconds, coalesce(o.n, 0) AS opt_outs,
             greatest(m.last_at, c.last_at) AS last_at,
             t.status AS account_status, t.label AS account_label, t.phone_number, t.last_error_code, t.last_error_at, t.created_at AS account_since
        FROM organizations org
        LEFT JOIN m ON m.organization_id = org.id
        LEFT JOIN c ON c.organization_id = org.id
        LEFT JOIN o ON o.organization_id = org.id
        LEFT JOIN l ON l.organization_id = org.id
        LEFT JOIN t ON t.organization_id = org.id
       WHERE org.id <> ALL(${staff}::uuid[])
         ${opts.q ? Prisma.sql`AND (org.name ILIKE ${`%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`} OR org.id::text = ${opts.q.toLowerCase()})` : Prisma.empty}`;

    const all = rows.map((r) => {
      const active = r.account_status === 'active';
      const deliveryRate = rate(r.delivered, r.delivered + r.failed);
      const issues: MessagingIssue[] = [];
      if (active && r.last_error_code === KEY_REJECTED) issues.push('key_rejected');
      if (!active) issues.push('no_account');
      else if (!r.phone_number) issues.push('no_number');
      if (deliveryRate !== null && r.delivered + r.failed >= MIN_TEXTS_FOR_RATE && deliveryRate < LOW_DELIVERY_RATE) issues.push('low_delivery');
      else if (r.failed >= 10) issues.push('failures');
      return {
        id: r.id,
        name: r.name,
        suspended: r.status !== 'active',
        leads: r.leads,
        texts: { sent: r.sent, delivered: r.delivered, failed: r.failed, received: r.received, deliveryRate },
        calls: { placed: r.calls, connected: r.connected, minutes: Math.round(r.seconds / 60), connectRate: rate(r.connected, r.calls) },
        optOuts: r.opt_outs,
        lastActivityAt: r.last_at?.toISOString() ?? null,
        account: r.account_status
          ? {
              status: r.account_status,
              label: r.account_label,
              phoneNumber: r.phone_number,
              keyRejected: r.last_error_code === KEY_REJECTED,
              lastErrorAt: r.last_error_at?.toISOString() ?? null,
              since: r.account_since?.toISOString() ?? null,
            }
          : null,
        issues,
      };
    });

    // "No account" alone is not attention-worthy for an organization that never had a lead to reach.
    const needsAttention = (o: (typeof all)[number]) => o.issues.some((i) => i !== 'no_account') || (o.issues.includes('no_account') && o.leads > 0 && !o.suspended);
    const counts = {
      all: all.length,
      attention: all.filter(needsAttention).length,
      active: all.filter((o) => o.texts.sent + o.texts.received + o.calls.placed > 0).length,
      no_account: all.filter((o) => !o.account || o.account.status !== 'active').length,
    };
    const filtered = all.filter((o) =>
      opts.filter === 'attention'
        ? needsAttention(o)
        : opts.filter === 'active'
          ? o.texts.sent + o.texts.received + o.calls.placed > 0
          : opts.filter === 'no_account'
            ? !o.account || o.account.status !== 'active'
            : true,
    );
    const worst = (o: (typeof all)[number]) => Math.min(...o.issues.map((i) => ISSUE_RANK[i]), 99);
    filtered.sort((a, b) => {
      if (opts.filter === 'attention' && worst(a) !== worst(b)) return worst(a) - worst(b);
      switch (opts.sort) {
        case 'calls':
          return b.calls.placed - a.calls.placed || a.name.localeCompare(b.name);
        case 'delivery':
          return (a.texts.deliveryRate ?? 101) - (b.texts.deliveryRate ?? 101) || b.texts.sent - a.texts.sent;
        case 'failed':
          return b.texts.failed - a.texts.failed || a.name.localeCompare(b.name);
        case 'name':
          return a.name.localeCompare(b.name);
        default:
          return b.texts.sent - a.texts.sent || b.calls.placed - a.calls.placed || a.name.localeCompare(b.name);
      }
    });
    const pages = Math.max(1, Math.ceil(filtered.length / opts.pageSize));
    const page = Math.min(opts.page, pages);
    return {
      rows: filtered.slice((page - 1) * opts.pageSize, page * opts.pageSize),
      total: filtered.length,
      page,
      pageSize: opts.pageSize,
      counts,
      lowDeliveryRate: LOW_DELIVERY_RATE,
    };
  }

  /** Every text or call in the period, newest first. Text bodies are cut to a preview; open the lead for the whole conversation. */
  async log(query: MessagingLogQuery, tz: string) {
    const { since } = await this.range(query.days, tz);
    const staff = await this.dashboard.staffOrgIds();
    const q = query.q.trim();
    const digits = q.replace(/\D/g, '');
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const search = q
      ? Prisma.sql`AND (o.name ILIKE ${like} OR concat_ws(' ', l.first_name, l.last_name) ILIKE ${like}
                        ${digits.length >= 4 ? Prisma.sql`OR regexp_replace(coalesce(l.phone, ''), '\\D', '', 'g') LIKE ${`%${digits}`}` : Prisma.empty})`
      : Prisma.empty;
    const scope = Prisma.sql`x.organization_id <> ALL(${staff}::uuid[]) AND x.created_at >= ${since}
      ${query.orgId ? Prisma.sql`AND x.organization_id = ${query.orgId}::uuid` : Prisma.empty}`;
    const offset = (query.page - 1) * query.pageSize;

    if (query.kind === 'texts') {
      const status: Record<string, Prisma.Sql> = {
        all: Prisma.empty,
        delivered: Prisma.sql`AND x.direction = 'outbound' AND x.delivery_status = 'delivered'`,
        failed: Prisma.sql`AND x.direction = 'outbound' AND x.delivery_status = 'failed'`,
        pending: Prisma.sql`AND x.direction = 'outbound' AND x.delivery_status IN ('pending','sent')`,
        inbound: Prisma.sql`AND x.direction = 'inbound'`,
      };
      const where = Prisma.sql`${scope} AND x.channel = 'sms' ${status[query.status] ?? Prisma.empty} ${search}`;
      const [[{ total }], rows] = await Promise.all([
        this.prisma.$queryRaw<{ total: number }[]>`
          SELECT count(*)::int AS total FROM messages x JOIN organizations o ON o.id = x.organization_id JOIN leads l ON l.id = x.lead_id WHERE ${where}`,
        this.prisma.$queryRaw<
          {
            id: string;
            created_at: Date;
            direction: string;
            sender_type: string;
            delivery_status: string;
            body: string;
            failure_code: string | null;
            failure_reason: string | null;
            carrier: string | null;
            delivered_at: Date | null;
            org_id: string;
            org_name: string;
            lead_id: string;
            first_name: string | null;
            last_name: string | null;
            phone: string | null;
            agent_first: string | null;
            agent_last: string | null;
          }[]
        >`
          SELECT x.id, x.created_at, x.direction::text, x.sender_type::text, x.delivery_status::text, left(x.body, 160) AS body,
                 x.failure_code, x.failure_reason, x.carrier, x.delivered_at,
                 o.id AS org_id, o.name AS org_name, l.id AS lead_id, l.first_name, l.last_name, l.phone,
                 u.first_name AS agent_first, u.last_name AS agent_last
            FROM messages x
            JOIN organizations o ON o.id = x.organization_id
            JOIN leads l ON l.id = x.lead_id
            LEFT JOIN users u ON u.id = x.sender_user_id
           WHERE ${where}
           ORDER BY x.created_at DESC, x.id DESC
           LIMIT ${query.pageSize} OFFSET ${offset}`,
      ]);
      return {
        kind: 'texts' as const,
        total,
        page: query.page,
        pageSize: query.pageSize,
        rows: rows.map((r) => ({
          id: r.id,
          at: r.created_at.toISOString(),
          direction: r.direction,
          sender: r.direction === 'inbound' ? 'lead' : r.sender_type,
          agentName: fullName(r.agent_first, r.agent_last),
          status: r.direction === 'inbound' ? 'received' : r.delivery_status,
          preview: r.body,
          failureCode: r.failure_code,
          failureReason: r.failure_reason,
          carrier: r.carrier,
          deliveredAt: r.delivered_at?.toISOString() ?? null,
          organization: { id: r.org_id, name: r.org_name },
          lead: { id: r.lead_id, name: fullName(r.first_name, r.last_name), phone: maskPhone(r.phone) },
        })),
      };
    }

    const status: Record<string, Prisma.Sql> = {
      all: Prisma.empty,
      connected: Prisma.sql`AND x.disposition = 'connected'`,
      no_answer: Prisma.sql`AND (x.disposition IN ('no_answer','busy','rejected','short') OR (x.disposition IS NULL AND x.status = 'no_answer'))`,
      voicemail: Prisma.sql`AND x.disposition = 'voicemail'`,
      failed: Prisma.sql`AND (x.status = 'failed' OR x.disposition IN ('failed','invalid_number'))`,
      transfer: Prisma.sql`AND (x.handoff_requested OR EXISTS (SELECT 1 FROM call_transfers ct WHERE ct.call_id = x.id))`,
    };
    const where = Prisma.sql`${scope} ${status[query.status] ?? Prisma.empty} ${search}`;
    const [[{ total }], rows] = await Promise.all([
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT count(*)::int AS total FROM calls x JOIN organizations o ON o.id = x.organization_id JOIN leads l ON l.id = x.lead_id WHERE ${where}`,
      this.prisma.$queryRaw<
        {
          id: string;
          created_at: Date;
          direction: string;
          status: string;
          disposition: string | null;
          duration_seconds: number | null;
          ai_summary: string | null;
          has_recording: boolean;
          handoff_requested: boolean;
          dnc_detected: boolean;
          transfer_status: string | null;
          org_id: string;
          org_name: string;
          lead_id: string;
          first_name: string | null;
          last_name: string | null;
          phone: string | null;
        }[]
      >`
        SELECT x.id, x.created_at, x.direction, x.status::text, x.disposition::text, x.duration_seconds, left(x.ai_summary, 200) AS ai_summary,
               (x.recording_url IS NOT NULL) AS has_recording, x.handoff_requested, x.dnc_detected,
               (SELECT ct.status::text FROM call_transfers ct WHERE ct.call_id = x.id ORDER BY ct.created_at DESC LIMIT 1) AS transfer_status,
               o.id AS org_id, o.name AS org_name, l.id AS lead_id, l.first_name, l.last_name, l.phone
          FROM calls x
          JOIN organizations o ON o.id = x.organization_id
          JOIN leads l ON l.id = x.lead_id
         WHERE ${where}
         ORDER BY x.created_at DESC, x.id DESC
         LIMIT ${query.pageSize} OFFSET ${offset}`,
    ]);
    return {
      kind: 'calls' as const,
      total,
      page: query.page,
      pageSize: query.pageSize,
      rows: rows.map((r) => ({
        id: r.id,
        at: r.created_at.toISOString(),
        direction: r.direction,
        status: r.status,
        disposition: r.disposition,
        durationSeconds: r.duration_seconds,
        summary: r.ai_summary,
        hasRecording: r.has_recording,
        handoffRequested: r.handoff_requested,
        dncDetected: r.dnc_detected,
        transferStatus: r.transfer_status,
        organization: { id: r.org_id, name: r.org_name },
        lead: { id: r.lead_id, name: fullName(r.first_name, r.last_name), phone: maskPhone(r.phone) },
      })),
    };
  }
}
