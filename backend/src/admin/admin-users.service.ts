import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { PasswordResetService } from '@/auth/password-reset.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { readUserAgent } from '@/site-activity/user-agent';
import { AdminDashboardService } from './admin-dashboard.service';

export const USER_STATUSES = ['all', 'active', 'suspended', 'never_signed_in', 'unverified'] as const;
export type UserStatusFilter = (typeof USER_STATUSES)[number];
export const USER_ROLES = ['all', 'owner', 'member'] as const;
export type UserRoleFilter = (typeof USER_ROLES)[number];
export const USER_SORTS = ['newest', 'oldest', 'name', 'active', 'leads'] as const;
export type UserSort = (typeof USER_SORTS)[number];
export const USER_PAGE_SIZES = [10, 25, 50, 100] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Lead statuses that are finished: a lead in any other is open work for its agent. */
const CLOSED = ['appointment_booked', 'not_interested', 'unresponsive', 'invalid', 'closed'];
const COUNTED_LEAD = Prisma.sql`l.merged_into_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM import_rows r WHERE r.lead_id = l.id AND r.review_state IN ('pending','rejected'))`;

/** Tab filters. `x` is the per-user row of the list's CTE. */
const STATUS_WHERE: Record<UserStatusFilter, Prisma.Sql> = {
  all: Prisma.empty,
  active: Prisma.sql`AND x.status = 'active' AND x.org_status = 'active'`,
  suspended: Prisma.sql`AND (x.status <> 'active' OR x.org_status <> 'active')`,
  never_signed_in: Prisma.sql`AND x.last_login_at IS NULL`,
  unverified: Prisma.sql`AND x.email_verified_at IS NULL`,
};

const ORDER: Record<UserSort, Prisma.Sql> = {
  newest: Prisma.sql`s.created_at DESC, s.id DESC`,
  oldest: Prisma.sql`s.created_at ASC, s.id ASC`,
  name: Prisma.sql`lower(s.first_name || ' ' || s.last_name) ASC, s.id ASC`,
  active: Prisma.sql`s.last_active_at DESC NULLS LAST, s.created_at DESC`,
  leads: Prisma.sql`s.open_leads DESC, s.created_at DESC`,
};

export interface UserListQuery {
  page: number;
  pageSize: number;
  status: UserStatusFilter;
  role: UserRoleFilter;
  sort: UserSort;
  /** A name, an email, an organization name, or a user or organization id. */
  q: string;
}

interface ListRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  status: string;
  email_verified_at: Date | null;
  last_login_at: Date | null;
  created_at: Date;
  org_id: string;
  org_name: string;
  org_status: string;
  owner: boolean;
  roles: string[];
  open_leads: number;
  sessions: number;
  last_active_at: Date | null;
  suspension_reason: string | null;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(' ').trim() || null;

/**
 * Every customer login for the admin console: the list, one member's full picture, and the support
 * actions (sign out everywhere, send a password reset link). Suspending lives in AdminSuspensionService.
 * RealtyVA's own staff are never listed or opened here.
 */
@Injectable()
export class AdminUsersService {
  private readonly logger = new Logger(AdminUsersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
    private readonly passwordReset: PasswordResetService,
  ) {}

  async list(query: UserListQuery) {
    const staff = await this.dashboard.staffOrgIds();
    const q = query.q.trim().replace(/\s+/g, ' ').slice(0, 100);
    const pattern = `%${likeEscape(q)}%`;
    const search = !q
      ? Prisma.empty
      : UUID.test(q)
        ? Prisma.sql`AND (u.id = ${q}::uuid OR u.organization_id = ${q}::uuid)`
        : Prisma.sql`AND (u.email ILIKE ${pattern} OR (u.first_name || ' ' || u.last_name) ILIKE ${pattern} OR o.name ILIKE ${pattern})`;
    const roleWhere =
      query.role === 'all' ? Prisma.empty : query.role === 'owner' ? Prisma.sql`AND x.owner` : Prisma.sql`AND NOT x.owner`;
    const offset = (query.page - 1) * query.pageSize;

    // Cheap per-user columns first; the heavier counts run only for the page shown.
    const base = Prisma.sql`
      SELECT u.id, u.first_name, u.last_name, u.email, u.status::text AS status, u.email_verified_at, u.last_login_at, u.created_at,
             o.id AS org_id, o.name AS org_name, o.status::text AS org_status,
             EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id AND r.is_system WHERE ur.user_id = u.id) AS owner,
             greatest(u.last_login_at, (SELECT max(ss.last_seen_at) FROM user_sessions ss WHERE ss.user_id = u.id)) AS last_active_at
        FROM users u
        JOIN organizations o ON o.id = u.organization_id
       WHERE u.organization_id <> ALL(${staff}::uuid[]) ${search}`;

    const [rows, [counts], [summary]] = await Promise.all([
      this.prisma.$queryRaw<ListRow[]>(Prisma.sql`
        WITH x AS (${base}),
        s AS (
          SELECT x.*,
                 (SELECT count(*) FROM leads l WHERE l.assigned_to_id = x.id AND l.status::text <> ALL(${CLOSED}::text[]) AND ${COUNTED_LEAD})::int AS open_leads
            FROM x
           WHERE true ${STATUS_WHERE[query.status]} ${roleWhere}
        )
        SELECT s.*,
               (SELECT coalesce(array_agg(r.name ORDER BY r.is_system DESC, r.name), '{}') FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = s.id) AS roles,
               (SELECT count(*) FROM user_sessions ss WHERE ss.user_id = s.id AND ss.revoked_at IS NULL AND ss.expires_at > now())::int AS sessions,
               (SELECT a.reason::text FROM account_suspensions a WHERE a.user_id = s.id AND a.lifted_at IS NULL ORDER BY a.suspended_at DESC LIMIT 1) AS suspension_reason
          FROM s
         ORDER BY ${ORDER[query.sort]}
         LIMIT ${query.pageSize} OFFSET ${offset}`),

      // Tab counts follow the search and role filter, so each tab says what clicking it shows.
      this.prisma.$queryRaw<Record<UserStatusFilter, number>[]>(Prisma.sql`
        WITH x AS (${base})
        SELECT count(*)::int AS "all",
               count(*) FILTER (WHERE true ${STATUS_WHERE.active})::int AS active,
               count(*) FILTER (WHERE true ${STATUS_WHERE.suspended})::int AS suspended,
               count(*) FILTER (WHERE true ${STATUS_WHERE.never_signed_in})::int AS never_signed_in,
               count(*) FILTER (WHERE true ${STATUS_WHERE.unverified})::int AS unverified
          FROM x
         WHERE true ${roleWhere}`),

      // The cards above the table: all customer users, whatever is filtered.
      this.prisma.$queryRaw<{ total: number; active_24h: number; active_7d: number; new_30d: number; signed_in_now: number }[]>(Prisma.sql`
        SELECT count(*)::int AS total,
               count(*) FILTER (WHERE greatest(u.last_login_at, ss.seen) >= now() - interval '24 hours')::int AS active_24h,
               count(*) FILTER (WHERE greatest(u.last_login_at, ss.seen) >= now() - interval '7 days')::int AS active_7d,
               count(*) FILTER (WHERE u.created_at >= now() - interval '30 days')::int AS new_30d,
               count(*) FILTER (WHERE ss.live > 0)::int AS signed_in_now
          FROM users u
          LEFT JOIN LATERAL (
            SELECT max(s.last_seen_at) AS seen,
                   count(*) FILTER (WHERE s.revoked_at IS NULL AND s.expires_at > now() AND s.last_seen_at >= now() - interval '15 minutes') AS live
              FROM user_sessions s WHERE s.user_id = u.id
          ) ss ON true
         WHERE u.organization_id <> ALL(${staff}::uuid[])`),
    ]);

    const total = counts[query.status];
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: fullName(r.first_name, r.last_name),
        email: r.email,
        status: r.status,
        verified: !!r.email_verified_at,
        owner: r.owner,
        roles: r.roles,
        organization: { id: r.org_id, name: r.org_name, status: r.org_status },
        openLeads: r.open_leads,
        sessions: r.sessions,
        suspensionReason: r.suspension_reason,
        lastLoginAt: r.last_login_at?.toISOString() ?? null,
        lastActiveAt: r.last_active_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / query.pageSize)),
      counts,
      summary: {
        total: summary.total,
        active24h: summary.active_24h,
        active7d: summary.active_7d,
        new30d: summary.new_30d,
        signedInNow: summary.signed_in_now,
      },
    };
  }

  async detail(id: string) {
    const user = await this.customerUser(id);
    const [[work], sessions, activity, suspensions, owners] = await Promise.all([
      this.prisma.$queryRaw<
        {
          open_leads: number;
          assigned: number;
          assigned_30d: number;
          texts_30d: number;
          notes_30d: number;
          transfers_offered_30d: number;
          transfers_taken_30d: number;
          meetings_upcoming: number;
        }[]
      >`
        SELECT
          (SELECT count(*) FROM leads l WHERE l.assigned_to_id = ${id}::uuid AND l.status::text <> ALL(${CLOSED}::text[]) AND ${COUNTED_LEAD})::int AS open_leads,
          (SELECT count(*) FROM leads l WHERE l.assigned_to_id = ${id}::uuid AND ${COUNTED_LEAD})::int AS assigned,
          (SELECT count(*) FROM leads l WHERE l.assigned_to_id = ${id}::uuid AND l.created_at >= now() - interval '30 days' AND ${COUNTED_LEAD})::int AS assigned_30d,
          (SELECT count(*) FROM messages m WHERE m.sender_user_id = ${id}::uuid AND m.created_at >= now() - interval '30 days')::int AS texts_30d,
          (SELECT count(*) FROM lead_notes n WHERE n.author_id = ${id}::uuid AND n.created_at >= now() - interval '30 days')::int AS notes_30d,
          (SELECT count(*) FROM transfer_attempts t WHERE t.user_id = ${id}::uuid AND t.dialed_at >= now() - interval '30 days')::int AS transfers_offered_30d,
          (SELECT count(*) FROM transfer_attempts t WHERE t.user_id = ${id}::uuid AND t.status = 'accepted' AND t.dialed_at >= now() - interval '30 days')::int AS transfers_taken_30d,
          (SELECT count(*) FROM calendar_meetings c WHERE c.host_user_id = ${id}::uuid AND c.starts_at >= now() AND c.status <> 'canceled')::int AS meetings_upcoming`,

      this.prisma.userSession.findMany({
        where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: 'desc' },
        take: 20,
        select: { id: true, userAgent: true, ipAddress: true, keepSignedIn: true, createdAt: true, lastSeenAt: true, expiresAt: true },
      }),

      // What they did, and what was done to their account.
      this.prisma.$queryRaw<{ id: string; action: string; entity_type: string; actor_type: string; actor: string | null; by_self: boolean; created_at: Date }[]>`
        SELECT a.id, a.action, a.entity_type, a.actor_type::text AS actor_type, a.created_at,
               nullif(trim(u.first_name || ' ' || u.last_name), '') AS actor,
               (a.actor_type = 'user' AND a.actor_id = ${id}::uuid) AS by_self
          FROM audit_logs a
          LEFT JOIN users u ON u.id = a.actor_id AND a.actor_type = 'user'
         WHERE (a.actor_type = 'user' AND a.actor_id = ${id}::uuid)
            OR (a.entity_type = 'user' AND a.entity_id = ${id}::uuid)
         ORDER BY a.created_at DESC
         LIMIT 30`,

      this.prisma.accountSuspension.findMany({
        where: { userId: id },
        orderBy: { suspendedAt: 'desc' },
        take: 20,
        select: {
          id: true,
          reason: true,
          message: true,
          notified: true,
          suspendedByName: true,
          suspendedAt: true,
          liftedAt: true,
          liftedByName: true,
          liftNote: true,
        },
      }),

      this.prisma.user.count({
        where: { orgId: user.orgId, status: 'active', roles: { some: { role: { isSystem: true } } } },
      }),
    ]);

    const owner = user.roles.some((r) => r.role.isSystem);
    const history = suspensions.map((x) => ({
      id: x.id,
      scope: 'member' as const,
      member: { id, name: fullName(user.firstName, user.lastName), email: user.email },
      reason: x.reason,
      message: x.message,
      notified: x.notified,
      suspendedBy: x.suspendedByName,
      suspendedAt: x.suspendedAt.toISOString(),
      liftedAt: x.liftedAt?.toISOString() ?? null,
      liftedBy: x.liftedByName,
      liftNote: x.liftNote,
    }));

    return {
      id: user.id,
      name: fullName(user.firstName, user.lastName),
      email: user.email,
      phone: user.phone,
      timezone: user.timezone,
      source: user.source,
      status: user.status,
      verified: !!user.emailVerifiedAt,
      emailVerifiedAt: user.emailVerifiedAt?.toISOString() ?? null,
      passwordChangedAt: user.passwordChangedAt?.toISOString() ?? null,
      lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
      lastActiveAt: maxIso(user.lastLoginAt, sessions[0]?.lastSeenAt),
      createdAt: user.createdAt.toISOString(),
      acceptsLiveTransfers: user.acceptsLiveTransfers,
      maxActiveLeads: user.maxActiveLeads,
      serviceAreas: user.serviceAreas,
      owner,
      /** The organization's only active owner: suspending them leaves nobody to manage it. */
      onlyOwner: owner && user.status === 'active' && owners <= 1,
      roles: user.roles.map((r) => r.role.name),
      organization: user.organization,
      suspension: history.find((x) => !x.liftedAt) ?? null,
      suspensionHistory: history,
      work: {
        openLeads: work.open_leads,
        assigned: work.assigned,
        assigned30d: work.assigned_30d,
        texts30d: work.texts_30d,
        notes30d: work.notes_30d,
        transfersOffered30d: work.transfers_offered_30d,
        transfersTaken30d: work.transfers_taken_30d,
        meetingsUpcoming: work.meetings_upcoming,
      },
      sessions: sessions.map((s) => {
        const ua = readUserAgent(s.userAgent);
        return {
          id: s.id,
          device: ua.device,
          browser: ua.browser,
          os: ua.os,
          ip: s.ipAddress,
          keepSignedIn: s.keepSignedIn,
          createdAt: s.createdAt.toISOString(),
          lastSeenAt: s.lastSeenAt.toISOString(),
          expiresAt: s.expiresAt.toISOString(),
        };
      }),
      activity: activity.map((a) => ({
        id: a.id,
        action: a.action,
        entityType: a.entity_type,
        actorType: a.actor_type,
        actor: a.by_self ? null : a.actor,
        bySelf: a.by_self,
        at: a.created_at.toISOString(),
      })),
    };
  }

  /** Ends every session the member has: each device must sign in again. */
  async signOutEverywhere(id: string, admin: AuthContext) {
    const user = await this.customerUser(id);
    const ended = await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (!count) return 0;
      await tx.auditLog.create({
        data: {
          orgId: user.orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: 'user.signed_out_everywhere',
          entityType: 'user',
          entityId: id,
          payload: { sessions: count, by: 'realtyva_staff' },
        },
      });
      return count;
    });
    this.logger.log(`Admin ${admin.userId} signed user ${id} out of ${ended} session(s)`);
    return { ended };
  }

  /** Emails the member the same reset link "Forgot password" sends, under the same limits. */
  async sendPasswordReset(id: string, admin: AuthContext) {
    const user = await this.customerUser(id);
    const result = await this.passwordReset.sendForUser(id);
    if (result === 'unavailable') throw new ServiceUnavailableException('Email is not set up on this server, so no link can be sent.');
    if (result === 'inactive') throw new BadRequestException('This account is suspended. Reactivate it before sending a reset link.');
    if (result === 'too_soon') throw new BadRequestException('A reset link was sent moments ago, or too many in the last hour. Try again later.');
    await this.prisma.auditLog.create({
      data: {
        orgId: user.orgId,
        actorType: 'user',
        actorId: admin.userId,
        action: 'user.password_reset_sent',
        entityType: 'user',
        entityId: id,
        payload: { by: 'realtyva_staff' },
      },
    });
    return { sentTo: user.email };
  }

  /** A user of a customer organization; staff and unknown ids are "not found". */
  private async customerUser(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('User not found.');
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        id: true,
        orgId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        timezone: true,
        source: true,
        status: true,
        emailVerifiedAt: true,
        passwordChangedAt: true,
        lastLoginAt: true,
        createdAt: true,
        acceptsLiveTransfers: true,
        maxActiveLeads: true,
        serviceAreas: true,
        organization: { select: { id: true, name: true, status: true } },
        roles: { select: { role: { select: { name: true, isSystem: true } } }, orderBy: { role: { isSystem: 'desc' } } },
      },
    });
    if (!user) throw new NotFoundException('User not found.');
    const staff = await this.dashboard.staffOrgIds();
    if (staff.includes(user.orgId)) throw new NotFoundException('User not found.');
    return user;
  }
}

const maxIso = (...dates: (Date | null | undefined)[]) => {
  const t = Math.max(...dates.map((d) => d?.getTime() ?? 0));
  return t ? new Date(t).toISOString() : null;
};
