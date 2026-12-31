import { ConflictException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { inUse } from '@/calendar/connection/connection-state';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ChatTakeoverService } from '@/telnyx/sms/chat-takeover.service';
import { CALENDAR_NAME } from './member-contact';
import { UserService, type RemovalImpact } from './user.service';

/** What deactivating a member leaves waiting, and whether a calendar can still book them. */
export interface DeactivationImpact extends RemovalImpact {
  /**
   * "Calendly" or "Cal.com" when they are a member of the connected calendar: RealtyVA cannot take
   * them out of its round robin, so it can still book meetings with them. Null otherwise.
   */
  calendar: string | null;
}

/**
 * An office switching one of its own members off and on again, and what goes with a member leaving.
 *
 * Off is the existing status column (inactive), which sign-in, token refresh, every request, lead
 * assignment, live transfers and chat takeover already obey. Unlike a delete, everything of theirs
 * stays in their name: leads, notes, meetings, history. The chats they took over go back to the AI,
 * because nobody else could answer those leads.
 *
 * RealtyVA staff use the same column to suspend a member (AdminSuspensionService), with an
 * account_suspensions row; while one is open the office cannot switch that member back on.
 */
@Injectable()
export class MemberStatusService {
  private readonly logger = new Logger(MemberStatusService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly users: UserService,
    private readonly chats: ChatTakeoverService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementService,
  ) {}

  /** For the "Deactivate?" popup. Refused exactly as the deactivation would be; changes nothing. */
  async deactivationImpact(id: string, auth: AuthContext): Promise<DeactivationImpact> {
    const orgId = auth.organizationId;
    const member = await this.users.assertCanSwitchOff(id, orgId, auth, 'deactivate');
    if (member.status !== 'active') throw new ConflictException(ALREADY_OFF);
    const [work, calendar] = await Promise.all([this.users.heldWork(id, orgId), this.calendarOf(orgId, member.email)]);
    return { ...work, calendar };
  }

  async deactivate(id: string, auth: AuthContext) {
    const orgId = auth.organizationId;
    const member = await this.users.assertCanSwitchOff(id, orgId, auth, 'deactivate');

    await this.prisma.$transaction(async (tx) => {
      // The row is locked, so a double click (or two owners at once) deactivates and records it once.
      const [row] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM users WHERE id = ${id}::uuid AND organization_id = ${orgId}::uuid FOR UPDATE`;
      if (!row || row.status !== 'active') throw new ConflictException(ALREADY_OFF);
      await tx.user.update({ where: { id }, data: { status: 'inactive' } });
      await this.audit.record(
        { orgId, actorType: 'user', actorId: auth.userId, action: 'user.deactivated', entityType: 'user', entityId: id, payload: { by: 'office' } },
        tx,
      );
    });
    this.logger.log(`User ${id} deactivated by ${auth.userId}`);

    // After the commit: they can no longer answer, so their chats go back to the AI.
    const releasedChats = await this.chats.releaseHeldBy(orgId, id, `${nameOf(member)} was deactivated; the AI answers this lead's texts again`);
    return { id, status: 'inactive' as const, releasedChats };
  }

  async reactivate(id: string, auth: AuthContext) {
    const orgId = auth.organizationId;
    await this.users.memberToManage(id, orgId, auth);

    await this.prisma.$transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ status: string }[]>`
        SELECT status FROM users WHERE id = ${id}::uuid AND organization_id = ${orgId}::uuid FOR UPDATE`;
      if (!row || row.status === 'active') throw new ConflictException('This member is already active.');
      // RealtyVA staff switched them off: only staff switch them back on.
      if (await tx.accountSuspension.count({ where: { userId: id, liftedAt: null } })) {
        throw new ForbiddenException('RealtyVA suspended this account, so it cannot be reactivated here. Contact RealtyVA support.');
      }
      // An inactive member does not count toward the plan's member limit; an active one does.
      await this.entitlements.assertCanAddMembers(orgId, 1, tx);
      await tx.user.update({ where: { id }, data: { status: 'active' } });
      // Whatever they had open ends: they sign in afresh.
      await tx.userSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      await this.audit.record(
        { orgId, actorType: 'user', actorId: auth.userId, action: 'user.reactivated', entityType: 'user', entityId: id, payload: { by: 'office' } },
        tx,
      );
    });
    this.logger.log(`User ${id} reactivated by ${auth.userId}`);
    return { id, status: 'active' as const };
  }

  /**
   * Deleting a member. First their taken-over chats go back to the AI: the database would only
   * unlink them, leaving the AI switched off for leads nobody answers.
   */
  async remove(id: string, auth: AuthContext) {
    const orgId = auth.organizationId;
    const member = await this.users.assertCanSwitchOff(id, orgId, auth, 'delete');
    await this.chats.releaseHeldBy(orgId, id, `${nameOf(member)} was removed from the team; the AI answers this lead's texts again`);
    return this.users.remove(id, orgId, auth);
  }

  private async calendarOf(orgId: string, email: string): Promise<string | null> {
    const connection = await this.prisma.calendarConnection.findFirst({ where: inUse(orgId), select: { id: true, provider: true } });
    if (!connection) return null;
    const member = await this.prisma.calendarMember.count({ where: { connectionId: connection.id, email: { equals: email, mode: 'insensitive' } } });
    return member ? CALENDAR_NAME[connection.provider] : null;
  }
}

const ALREADY_OFF = 'This member is already inactive.';

const nameOf = (m: { firstName: string; lastName: string; email: string }): string => `${m.firstName} ${m.lastName}`.trim() || m.email;
