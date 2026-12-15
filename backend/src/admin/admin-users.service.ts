import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { PasswordResetService } from '@/auth/password-reset.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { readUserAgent } from '@/site-activity/user-agent';
import { AdminDashboardService } from './admin-dashboard.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(' ').trim() || null;

/**
 * One customer member for the admin console (opened from their organization's Members): their full
 * picture and the support actions (sign out everywhere, send a password reset link). Suspending lives in AdminSuspensionService.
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

  async detail(id: string) {
    const user = await this.customerUser(id);
    const [[work], sessions, activity, suspensions, owners] = await Promise.all([
      this.prisma.$queryRaw<
        {
          texts_30d: number;
          transfers_offered_30d: number;
          transfers_taken_30d: number;
          meetings_upcoming: number;
        }[]
      >`
        SELECT
          (SELECT count(*) FROM messages m WHERE m.sender_user_id = ${id}::uuid AND m.created_at >= now() - interval '30 days')::int AS texts_30d,
          (SELECT count(*) FROM transfer_attempts t WHERE t.user_id = ${id}::uuid AND t.dialed_at >= now() - interval '30 days')::int AS transfers_offered_30d,
          (SELECT count(*) FROM transfer_attempts t WHERE t.user_id = ${id}::uuid AND t.status = 'accepted' AND t.dialed_at >= now() - interval '30 days')::int AS transfers_taken_30d,
          (SELECT count(*) FROM calendar_meetings c WHERE c.host_user_id = ${id}::uuid AND c.starts_at >= now() AND c.status <> 'canceled')::int AS meetings_upcoming`,

      this.prisma.userSession.findMany({
        where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() } },
        orderBy: { lastSeenAt: 'desc' },
        take: 20,
        select: { id: true, userAgent: true, keepSignedIn: true, createdAt: true, lastSeenAt: true, expiresAt: true },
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
      serviceAreas: user.serviceAreas,
      owner,
      /** The organization's only active owner: suspending them leaves nobody to manage it. */
      onlyOwner: owner && user.status === 'active' && owners <= 1,
      roles: user.roles.map((r) => r.role.name),
      organization: user.organization,
      suspension: history.find((x) => !x.liftedAt) ?? null,
      suspensionHistory: history,
      work: {
        texts30d: work.texts_30d,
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
