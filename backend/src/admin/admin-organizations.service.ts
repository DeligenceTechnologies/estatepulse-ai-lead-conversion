import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminAccessService } from './admin-access.service';
import { AdminDashboardService } from './admin-dashboard.service';

export const ORG_STATUSES = ['all', 'active', 'inactive'] as const;
export type OrgStatusFilter = (typeof ORG_STATUSES)[number];
export const ORG_SORTS = ['newest', 'oldest', 'name', 'members', 'active'] as const;
export type OrgSort = (typeof ORG_SORTS)[number];
/** By how long they may use RealtyVA: on the free trial, ending within 7 days, ended, or on time staff gave. */
export const ORG_ACCESS = ['all', 'trial', 'ending', 'ended', 'given'] as const;
export type OrgAccessFilter = (typeof ORG_ACCESS)[number];
export const ORG_PAGE_SIZES = [10, 25, 50, 100] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ORDER: Record<OrgSort, Prisma.Sql> = {
  newest: Prisma.sql`s.created_at DESC, s.id DESC`,
  oldest: Prisma.sql`s.created_at ASC, s.id ASC`,
  name: Prisma.sql`lower(s.name) ASC, s.id ASC`,
  members: Prisma.sql`s.members DESC, s.created_at DESC`,
  active: Prisma.sql`s.last_active_at DESC NULLS LAST, s.created_at DESC`,
};

export interface OrgListQuery {
  page: number;
  pageSize: number;
  status: OrgStatusFilter;
  sort: OrgSort;
  access: OrgAccessFilter;
  /** Organization name, a member's name or email, or an organization id. */
  q: string;
}

/** A subscription that pays for access whatever the trial says (common/utils/org-access.ts). */
const PAID = Prisma.sql`EXISTS (SELECT 1 FROM subscriptions sb WHERE sb.organization_id = o.id AND sb.plan <> 'FREE' AND sb.status IN ('active', 'trialing', 'past_due'))`;
const ACCESS_WHERE: Record<OrgAccessFilter, Prisma.Sql> = {
  all: Prisma.empty,
  trial: Prisma.sql`AND NOT ${PAID} AND EXISTS (SELECT 1 FROM organization_trials t WHERE t.organization_id = o.id AND t.ends_at > now() AND t.granted_at IS NULL)`,
  given: Prisma.sql`AND NOT ${PAID} AND EXISTS (SELECT 1 FROM organization_trials t WHERE t.organization_id = o.id AND t.ends_at > now() AND t.granted_at IS NOT NULL)`,
  ending: Prisma.sql`AND NOT ${PAID} AND EXISTS (SELECT 1 FROM organization_trials t WHERE t.organization_id = o.id AND t.ends_at > now() AND t.ends_at <= now() + interval '7 days')`,
  ended: Prisma.sql`AND NOT ${PAID} AND EXISTS (SELECT 1 FROM organization_trials t WHERE t.organization_id = o.id AND t.ends_at <= now())`,
};

interface ListRow {
  paid: boolean;
  trial_ends_at: Date | null;
  trial_granted_at: Date | null;
  demo_clicked_at: Date | null;
  id: string;
  name: string;
  status: string;
  created_at: Date;
  members: number;
  connections: number;
  calls_30d: number;
  last_active_at: Date | null;
  owner_id: string | null;
  owner_name: string | null;
  owner_email: string | null;
  timezone: string | null;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(' ').trim() || null;

/**
 * Customer organizations for the admin console: the list (with the numbers that tell an account's
 * health) and one organization's full picture. Read-only. No lead data: the console does not show
 * customers' leads. RealtyVA's own staff organization is never listed or opened here. Billing is left
 * out until it is built.
 */
@Injectable()
export class AdminOrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
    private readonly access: AdminAccessService,
  ) {}

  async list(query: OrgListQuery) {
    const staff = await this.dashboard.staffOrgIds();
    const q = query.q.trim().replace(/\s+/g, ' ').slice(0, 100);
    const pattern = `%${likeEscape(q)}%`;
    const search = !q
      ? Prisma.empty
      : UUID.test(q)
        ? Prisma.sql`AND o.id = ${q}::uuid`
        : Prisma.sql`AND (o.name ILIKE ${pattern}
             OR EXISTS (SELECT 1 FROM users u WHERE u.organization_id = o.id
                         AND (u.email ILIKE ${pattern} OR (u.first_name || ' ' || u.last_name) ILIKE ${pattern})))`;
    const statusWhere = query.status === 'all' ? Prisma.empty : Prisma.sql`AND o.status = ${query.status}::base_status`;
    const accessWhere = ACCESS_WHERE[query.access];
    const offset = (query.page - 1) * query.pageSize;

    const [rows, [counts]] = await Promise.all([
      this.prisma.$queryRaw<ListRow[]>(Prisma.sql`
        WITH o AS (
          SELECT o.id, o.name, o.status::text AS status, o.created_at
            FROM organizations o
           WHERE o.id <> ALL(${staff}::uuid[]) ${statusWhere} ${accessWhere} ${search}
        ),
        s AS (
          SELECT o.*, ${PAID} AS paid,
                 (SELECT count(*) FROM users u WHERE u.organization_id = o.id AND u.status = 'active')::int AS members,
                 (SELECT count(*) FROM integration_connections c WHERE c.organization_id = o.id AND c.status = 'connected')::int AS connections,
                 (SELECT count(*) FROM calls c WHERE c.organization_id = o.id AND c.created_at >= now() - interval '30 days')::int AS calls_30d,
                 (SELECT max(x) FROM (
                    SELECT max(u.last_login_at) AS x FROM users u WHERE u.organization_id = o.id
                    UNION ALL
                    SELECT max(ss.last_seen_at) FROM user_sessions ss JOIN users u ON u.id = ss.user_id WHERE u.organization_id = o.id
                  ) t) AS last_active_at
            FROM o
        )
        SELECT s.*, ow.id AS owner_id, ow.name AS owner_name, ow.email AS owner_email, st.timezone,
               tr.ends_at AS trial_ends_at, tr.granted_at AS trial_granted_at, tr.demo_clicked_at
          FROM s
          LEFT JOIN LATERAL (
            SELECT u.id, trim(u.first_name || ' ' || u.last_name) AS name, u.email
              FROM users u
              JOIN user_roles ur ON ur.user_id = u.id
              JOIN roles r ON r.id = ur.role_id AND r.is_system
             WHERE u.organization_id = s.id
             ORDER BY u.created_at
             LIMIT 1
          ) ow ON true
          LEFT JOIN org_settings st ON st.organization_id = s.id
          LEFT JOIN organization_trials tr ON tr.organization_id = s.id
         ORDER BY ${ORDER[query.sort]}
         LIMIT ${query.pageSize} OFFSET ${offset}`),

      this.prisma.$queryRaw<{ all: number; active: number; inactive: number }[]>(Prisma.sql`
        SELECT count(*)::int AS "all",
               count(*) FILTER (WHERE o.status = 'active')::int AS active,
               count(*) FILTER (WHERE o.status <> 'active')::int AS inactive
          FROM organizations o
         WHERE o.id <> ALL(${staff}::uuid[]) ${accessWhere} ${search}`),
    ]);

    const total = counts[query.status];
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        createdAt: r.created_at.toISOString(),
        owner: r.owner_id ? { id: r.owner_id, name: r.owner_name || null, email: r.owner_email } : null,
        members: r.members,
        connections: r.connections,
        calls30d: r.calls_30d,
        lastActiveAt: r.last_active_at?.toISOString() ?? null,
        timezone: r.timezone,
        access: r.trial_ends_at || r.paid ? { paid: r.paid, endsAt: r.trial_ends_at?.toISOString() ?? null, given: r.trial_granted_at !== null, demoClickedAt: r.demo_clicked_at?.toISOString() ?? null } : null,
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / query.pageSize)),
      counts,
    };
  }

  async detail(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Organization not found.');
    const staff = await this.dashboard.staffOrgIds();
    if (staff.includes(id)) throw new NotFoundException('Organization not found.');

    const org = await this.prisma.organization.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        settings: {
          select: {
            timezone: true,
            defaultRegion: true,
            contactCountries: true,
            callRecordingEnabled: true,
            maxConcurrentCalls: true,
            smsConversation: true,
            liveTransfer: true,
            inCallBooking: true,
          },
        },
      },
    });
    if (!org) throw new NotFoundException('Organization not found.');
    const tz = org.settings?.timezone || 'UTC';
    const zone = isZone(tz) ? tz : 'UTC';
    const month = new Date().toISOString().slice(0, 7);

    const [[outreach], trend, members, connections, sources, activity, [assistant], suspensions] = await Promise.all([
      this.prisma.$queryRaw<
        { calls: number; connected: number; call_seconds: number; sms_sent: number; sms_failed: number; sms_inbound: number; last_active_at: Date | null }[]
      >`
        SELECT (SELECT count(*) FROM calls WHERE organization_id = ${id}::uuid AND created_at >= now() - interval '30 days')::int AS calls,
               (SELECT count(*) FROM calls WHERE organization_id = ${id}::uuid AND created_at >= now() - interval '30 days' AND disposition = 'connected')::int AS connected,
               (SELECT coalesce(sum(duration_seconds), 0) FROM calls WHERE organization_id = ${id}::uuid AND created_at >= now() - interval '30 days')::float8 AS call_seconds,
               (SELECT count(*) FROM messages WHERE organization_id = ${id}::uuid AND channel = 'sms' AND direction = 'outbound' AND created_at >= now() - interval '30 days')::int AS sms_sent,
               (SELECT count(*) FROM messages WHERE organization_id = ${id}::uuid AND channel = 'sms' AND direction = 'outbound' AND delivery_status = 'failed' AND created_at >= now() - interval '30 days')::int AS sms_failed,
               (SELECT count(*) FROM messages WHERE organization_id = ${id}::uuid AND channel = 'sms' AND direction = 'inbound' AND created_at >= now() - interval '30 days')::int AS sms_inbound,
               (SELECT max(x) FROM (
                  SELECT max(u.last_login_at) AS x FROM users u WHERE u.organization_id = ${id}::uuid
                  UNION ALL
                  SELECT max(ss.last_seen_at) FROM user_sessions ss JOIN users u ON u.id = ss.user_id WHERE u.organization_id = ${id}::uuid
                ) t) AS last_active_at`,

      // Last 30 days, by day in the organization's own time zone.
      this.prisma.$queryRaw<{ at: string; calls: number; texts: number }[]>`
        WITH b AS (
          SELECT generate_series(date_trunc('day', now() AT TIME ZONE ${zone}) - interval '29 days',
                                 date_trunc('day', now() AT TIME ZONE ${zone}), interval '1 day') AS t
        ),
        ca AS (
          SELECT date_trunc('day', created_at AT TIME ZONE ${zone}) AS t, count(*)::int AS n FROM calls
           WHERE organization_id = ${id}::uuid AND created_at >= now() - interval '31 days' GROUP BY 1
        ),
        tx AS (
          SELECT date_trunc('day', created_at AT TIME ZONE ${zone}) AS t, count(*)::int AS n FROM messages
           WHERE organization_id = ${id}::uuid AND channel = 'sms' AND direction = 'outbound' AND created_at >= now() - interval '31 days' GROUP BY 1
        )
        SELECT to_char(b.t, 'YYYY-MM-DD"T"HH24:MI') AS at, coalesce(ca.n, 0) AS calls, coalesce(tx.n, 0) AS texts
          FROM b LEFT JOIN ca USING (t) LEFT JOIN tx USING (t)
         ORDER BY b.t`,

      this.prisma.$queryRaw<
        {
          id: string;
          first_name: string;
          last_name: string;
          email: string;
          phone: string | null;
          status: string;
          verified: boolean;
          last_login_at: Date | null;
          created_at: Date;
          roles: string[] | null;
          owner: boolean;
          live_transfers: boolean;
        }[]
      >`
        SELECT u.id, u.first_name, u.last_name, u.email, u.phone, u.status::text AS status,
               u.email_verified_at IS NOT NULL AS verified, u.last_login_at, u.created_at,
               u.accepts_live_transfers AS live_transfers,
               (SELECT array_agg(r.name ORDER BY r.is_system DESC, r.name) FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roles,
               EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.is_system) AS owner
          FROM users u
         WHERE u.organization_id = ${id}::uuid
         ORDER BY owner DESC, u.created_at`,

      this.prisma.integrationConnection.findMany({
        where: { orgId: id },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          provider: true,
          status: true,
          accountName: true,
          accountEmail: true,
          lastSyncedAt: true,
          lastErrorMessage: true,
          lastErrorAt: true,
          createdAt: true,
        },
      }),

      // The organization's configured sources (its setup), without any lead data.
      this.prisma.$queryRaw<{ id: string; name: string; provider: string; active: boolean }[]>`
        SELECT s.id, s.name, s.provider::text AS provider, (s.is_active AND s.archived_at IS NULL) AS active
          FROM lead_sources s
         WHERE s.organization_id = ${id}::uuid
         ORDER BY active DESC, s.name`,

      this.prisma.$queryRaw<{ id: string; action: string; entity_type: string; actor_type: string; actor: string | null; created_at: Date }[]>`
        SELECT a.id, a.action, a.entity_type, a.actor_type::text AS actor_type, a.created_at,
               nullif(trim(u.first_name || ' ' || u.last_name), '') AS actor
          FROM audit_logs a
          LEFT JOIN users u ON u.id = a.actor_id AND a.actor_type = 'user'
         WHERE a.organization_id = ${id}::uuid
         ORDER BY a.created_at DESC
         LIMIT 40`,

      this.prisma.$queryRaw<{ requests: number; cost_micros: number }[]>`
        SELECT coalesce(sum(requests), 0)::float8 AS requests, coalesce(sum(cost_micros), 0)::float8 AS cost_micros
          FROM assistant_usage WHERE organization_id = ${id}::uuid AND period = ${month}`,

      this.prisma.accountSuspension.findMany({
        where: { orgId: id },
        orderBy: { suspendedAt: 'desc' },
        take: 50,
        select: {
          id: true,
          userId: true,
          reason: true,
          message: true,
          notified: true,
          suspendedByName: true,
          suspendedAt: true,
          liftedAt: true,
          liftedByName: true,
          liftNote: true,
          user: { select: { firstName: true, lastName: true, email: true } },
        },
      }),
    ]);
    const suspensionOut = (x: (typeof suspensions)[number]) => ({
      id: x.id,
      scope: x.userId ? ('member' as const) : ('organization' as const),
      member: x.user ? { id: x.userId, name: fullName(x.user.firstName, x.user.lastName), email: x.user.email } : null,
      reason: x.reason,
      message: x.message,
      notified: x.notified,
      suspendedBy: x.suspendedByName,
      suspendedAt: x.suspendedAt.toISOString(),
      liftedAt: x.liftedAt?.toISOString() ?? null,
      liftedBy: x.liftedByName,
      liftNote: x.liftNote,
    });
    const openOrg = suspensions.find((x) => !x.userId && !x.liftedAt);
    const openByUser = new Map(suspensions.filter((x) => x.userId && !x.liftedAt).map((x) => [x.userId!, suspensionOut(x)]));

    const s = org.settings;
    const on = (v: unknown) => !!v && typeof v === 'object' && (v as { enabled?: unknown }).enabled !== false;
    const owner = members.find((m) => m.owner) ?? null;

    return {
      id: org.id,
      name: org.name,
      status: org.status,
      /** The free trial, or the time staff gave it. */
      access: await this.access.read(org.id),
      /** The open suspension of the whole organization, when it is suspended. */
      suspension: openOrg ? suspensionOut(openOrg) : null,
      suspensionHistory: suspensions.map(suspensionOut),
      createdAt: org.createdAt.toISOString(),
      updatedAt: org.updatedAt.toISOString(),
      owner: owner ? { id: owner.id, name: fullName(owner.first_name, owner.last_name), email: owner.email, phone: owner.phone } : null,
      lastActiveAt: outreach.last_active_at?.toISOString() ?? null,
      settings: {
        timezone: s?.timezone ?? null,
        region: s?.defaultRegion ?? null,
        contactCountries: s?.contactCountries ?? [],
        callRecording: s?.callRecordingEnabled ?? null,
        maxConcurrentCalls: s?.maxConcurrentCalls ?? null,
        aiTexting: on(s?.smsConversation),
        liveTransfer: on(s?.liveTransfer),
        inCallBooking: on(s?.inCallBooking),
      },
      last30d: {
        calls: outreach.calls,
        connectedCalls: outreach.connected,
        callMinutes: Math.round(outreach.call_seconds / 60),
        textsSent: outreach.sms_sent,
        textsFailed: outreach.sms_failed,
        textsReceived: outreach.sms_inbound,
      },
      assistant: { requests: assistant?.requests ?? 0, costUsd: (assistant?.cost_micros ?? 0) / 1_000_000, period: month },
      trend,
      members: members.map((m) => ({
        id: m.id,
        name: fullName(m.first_name, m.last_name),
        email: m.email,
        status: m.status,
        verified: m.verified,
        owner: m.owner,
        roles: m.roles ?? [],
        liveTransfers: m.live_transfers,
        suspension: openByUser.get(m.id) ?? null,
        lastLoginAt: m.last_login_at?.toISOString() ?? null,
        createdAt: m.created_at.toISOString(),
      })),
      connections: connections.map((c) => ({
        id: c.id,
        provider: c.provider,
        status: c.status,
        account: c.accountName || c.accountEmail || null,
        lastSyncedAt: c.lastSyncedAt?.toISOString() ?? null,
        lastError: c.lastErrorMessage,
        lastErrorAt: c.lastErrorAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
      })),
      sources: sources.map((r) => ({ id: r.id, name: r.name, provider: r.provider, active: r.active })),
      activity: activity.map((a) => ({
        id: a.id,
        action: a.action,
        entityType: a.entity_type,
        actorType: a.actor_type,
        actor: a.actor,
        at: a.created_at.toISOString(),
      })),
    };
  }
}

function isZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
