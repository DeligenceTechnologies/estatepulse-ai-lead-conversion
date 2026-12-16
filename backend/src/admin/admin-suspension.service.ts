import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { PrismaService } from '@/common/prisma/prisma.service';
import { MailService } from '@/common/service/mail.service';
import { forgetOrgStatus } from '@/common/utils/org-suspension';
import { EmailQueue } from '@/queue/email/email.queue';
import { AdminDashboardService } from './admin-dashboard.service';
import type { ReactivateAccountDto, SuspendAccountDto } from './dto/suspension.dto';
import { accountReactivatedEmail, accountSuspendedEmail, type AccountScope } from './templates/account-status-email';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Recipient {
  id: string;
  email: string;
  firstName: string;
}

/** What happened to the emails, for the admin to see. */
export interface NoticeResult {
  /** Emails queued. */
  emailed: number;
  /** Why some or all were not sent; null when every one was queued (or none were asked for). */
  emailProblem: string | null;
}

/**
 * RealtyVA staff suspending and reactivating an organization or one member.
 *
 * The switch is the existing status column (inactive), which sign-in, token refresh, every request
 * and all outreach already obey. Each change runs in one transaction under a row lock (so two admins
 * clicking at once cannot double it), writes the account_suspensions record and an audit entry, and
 * only then queues the emails: a mail outage never undoes a suspension, it is reported back instead.
 *
 * Sessions are left alone while suspended, so the customer's next request says "suspended" rather
 * than "signed out"; reactivating ends them all, so everyone signs in afresh.
 */
@Injectable()
export class AdminSuspensionService {
  private readonly logger = new Logger(AdminSuspensionService.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
    private readonly mail: MailService,
    private readonly emailQueue: EmailQueue,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.trim().replace(/\/+$/, '') || undefined;
  }

  /* ------------------------------------------------------- organizations */

  async suspendOrganization(orgId: string, dto: SuspendAccountDto, admin: AuthContext) {
    await this.assertCustomerOrg(orgId);
    const by = await this.adminName(admin.userId);
    const notify = dto.notify !== false;

    const { suspension, org } = await this.prisma.$transaction(async (tx) => {
      const org = await this.lockOrg(tx, orgId);
      if (org.status !== 'active') throw new ConflictException('This organization is already suspended.');
      await tx.organization.update({ where: { id: orgId }, data: { status: 'inactive' } });
      const suspension = await tx.accountSuspension.create({
        data: { orgId, reason: dto.reason, message: dto.message, notified: notify, suspendedById: admin.userId, suspendedByName: by },
      });
      await tx.auditLog.create({
        data: {
          orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: 'organization.suspended',
          entityType: 'organization',
          entityId: orgId,
          payload: { suspensionId: suspension.id, reason: dto.reason, by: 'realtyva_staff' },
        },
      });
      return { suspension, org };
    });
    forgetOrgStatus(orgId);
    this.logger.warn(`Organization ${orgId} suspended by admin ${admin.userId} (${dto.reason})`);

    const notice = notify
      ? await this.notify(
          await this.activeMembers(orgId),
          (r) => ({
            kind: 'admin.org_suspended',
            dedupe: `admin.org_suspended:${suspension.id}:${r.id}`,
            ...accountSuspendedEmail({
              logoUrl: emailLogoUrl(this.appUrl),
              firstName: r.firstName,
              organizationName: org.name,
              scope: 'organization',
              message: dto.message,
              suspendedAt: suspension.suspendedAt,
              contactUrl: this.url('contact'),
            }),
          }),
        )
      : { emailed: 0, emailProblem: null };
    return { status: 'inactive' as const, suspensionId: suspension.id, ...notice };
  }

  async reactivateOrganization(orgId: string, dto: ReactivateAccountDto, admin: AuthContext) {
    await this.assertCustomerOrg(orgId);
    const by = await this.adminName(admin.userId);
    const notify = dto.notify !== false;

    const org = await this.prisma.$transaction(async (tx) => {
      const org = await this.lockOrg(tx, orgId);
      if (org.status === 'active') throw new ConflictException('This organization is not suspended.');
      await tx.organization.update({ where: { id: orgId }, data: { status: 'active' } });
      await tx.accountSuspension.updateMany({
        where: { orgId, userId: null, liftedAt: null },
        data: { liftedAt: new Date(), liftedById: admin.userId, liftedByName: by, liftNote: dto.note || null },
      });
      // Everyone signs in afresh: no session from before (or during) the suspension comes back to life.
      await tx.userSession.updateMany({ where: { revokedAt: null, user: { orgId } }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({
        data: {
          orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: 'organization.reactivated',
          entityType: 'organization',
          entityId: orgId,
          payload: { by: 'realtyva_staff' },
        },
      });
      return org;
    });
    forgetOrgStatus(orgId);
    this.logger.log(`Organization ${orgId} reactivated by admin ${admin.userId}`);

    const at = Date.now();
    const notice = notify
      ? await this.notify(await this.activeMembers(orgId), (r) => ({
          kind: 'admin.org_reactivated',
          dedupe: `admin.org_reactivated:${orgId}:${r.id}:${at}`,
          ...accountReactivatedEmail({
            logoUrl: emailLogoUrl(this.appUrl),
            firstName: r.firstName,
            organizationName: org.name,
            scope: 'organization',
            signInUrl: this.url('login'),
          }),
        }))
      : { emailed: 0, emailProblem: null };
    return { status: 'active' as const, ...notice };
  }

  /* --------------------------------------------------------------- users */

  async suspendUser(userId: string, dto: SuspendAccountDto, admin: AuthContext) {
    const target = await this.customerUser(userId, admin);
    const by = await this.adminName(admin.userId);
    const notify = dto.notify !== false;

    const suspension = await this.prisma.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      if (user.status !== 'active') throw new ConflictException('This member is already suspended.');
      await tx.user.update({ where: { id: userId }, data: { status: 'inactive' } });
      const suspension = await tx.accountSuspension.create({
        data: {
          orgId: target.orgId,
          userId,
          reason: dto.reason,
          message: dto.message,
          notified: notify,
          suspendedById: admin.userId,
          suspendedByName: by,
        },
      });
      await tx.auditLog.create({
        data: {
          orgId: target.orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: 'user.suspended',
          entityType: 'user',
          entityId: userId,
          payload: { suspensionId: suspension.id, reason: dto.reason, by: 'realtyva_staff' },
        },
      });
      return suspension;
    });
    this.logger.warn(`User ${userId} suspended by admin ${admin.userId} (${dto.reason})`);

    const notice = notify
      ? await this.notify([target], (r) => ({
          kind: 'admin.user_suspended',
          dedupe: `admin.user_suspended:${suspension.id}`,
          ...accountSuspendedEmail({
            logoUrl: emailLogoUrl(this.appUrl),
            firstName: r.firstName,
            organizationName: target.orgName,
            scope: 'member',
            message: dto.message,
            suspendedAt: suspension.suspendedAt,
            contactUrl: this.url('contact'),
          }),
        }))
      : { emailed: 0, emailProblem: null };
    return { status: 'inactive' as const, suspensionId: suspension.id, ...notice };
  }

  async reactivateUser(userId: string, dto: ReactivateAccountDto, admin: AuthContext) {
    const target = await this.customerUser(userId, admin);
    const by = await this.adminName(admin.userId);

    await this.prisma.$transaction(async (tx) => {
      const user = await this.lockUser(tx, userId);
      if (user.status === 'active') throw new ConflictException('This member is not suspended.');
      await tx.user.update({ where: { id: userId }, data: { status: 'active' } });
      await tx.accountSuspension.updateMany({
        where: { userId, liftedAt: null },
        data: { liftedAt: new Date(), liftedById: admin.userId, liftedByName: by, liftNote: dto.note || null },
      });
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
      await tx.auditLog.create({
        data: {
          orgId: target.orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: 'user.reactivated',
          entityType: 'user',
          entityId: userId,
          payload: { by: 'realtyva_staff' },
        },
      });
    });
    this.logger.log(`User ${userId} reactivated by admin ${admin.userId}`);

    // While the organization itself is suspended they still cannot sign in: "active again" would be untrue.
    const orgActive = target.orgStatus === 'active';
    const at = Date.now();
    const notice =
      dto.notify !== false && orgActive
        ? await this.notify([target], (r) => ({
            kind: 'admin.user_reactivated',
            dedupe: `admin.user_reactivated:${userId}:${at}`,
            ...accountReactivatedEmail({
              logoUrl: emailLogoUrl(this.appUrl),
              firstName: r.firstName,
              organizationName: target.orgName,
              scope: 'member',
              signInUrl: this.url('login'),
            }),
          }))
        : { emailed: 0, emailProblem: dto.notify !== false && !orgActive ? 'No email sent: the organization is still suspended.' : null };
    return { status: 'active' as const, ...notice };
  }

  /* ------------------------------------------------------------- helpers */

  /** Our own staff organization is never suspended from here. */
  private async assertCustomerOrg(orgId: string): Promise<void> {
    if (!UUID.test(orgId)) throw new NotFoundException('Organization not found.');
    const staff = await this.dashboard.staffOrgIds();
    if (staff.includes(orgId)) throw new ForbiddenException("RealtyVA's own staff organization cannot be suspended.");
  }

  /** A member of a customer organization, and not the admin themselves. */
  private async customerUser(userId: string, admin: AuthContext) {
    if (!UUID.test(userId)) throw new NotFoundException('Member not found.');
    if (userId === admin.userId) throw new BadRequestException('You cannot suspend your own account.');
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, firstName: true, orgId: true, organization: { select: { name: true, status: true } } },
    });
    if (!user) throw new NotFoundException('Member not found.');
    const staff = await this.dashboard.staffOrgIds();
    if (staff.includes(user.orgId)) throw new ForbiddenException('RealtyVA staff accounts cannot be suspended here.');
    return {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      orgId: user.orgId,
      orgName: user.organization.name,
      orgStatus: user.organization.status,
    };
  }

  private async lockOrg(tx: Prisma.TransactionClient, orgId: string) {
    const [org] = await tx.$queryRaw<{ id: string; name: string; status: string }[]>`
      SELECT id, name, status::text AS status FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
    if (!org) throw new NotFoundException('Organization not found.');
    return org;
  }

  private async lockUser(tx: Prisma.TransactionClient, userId: string) {
    const [user] = await tx.$queryRaw<{ id: string; status: string }[]>`
      SELECT id, status::text AS status FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!user) throw new NotFoundException('Member not found.');
    return user;
  }

  private async adminName(userId: string): Promise<string | null> {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, select: { firstName: true, lastName: true, email: true } });
    if (!u) return null;
    return ([u.firstName, u.lastName].filter(Boolean).join(' ').trim() || u.email).slice(0, 200);
  }

  /** The members who should hear about it: everyone still active (a member suspended on their own already was told). */
  private activeMembers(orgId: string): Promise<Recipient[]> {
    return this.prisma.user.findMany({ where: { orgId, status: 'active' }, select: { id: true, email: true, firstName: true }, orderBy: { createdAt: 'asc' } });
  }

  private url(page: string): string | undefined {
    return this.appUrl ? `${this.appUrl}/${page}` : undefined;
  }

  /** Queues one email per recipient. Never throws: what could not be sent is reported back. */
  private async notify(
    recipients: Recipient[],
    build: (r: Recipient) => { kind: string; dedupe: string; subject: string; html: string; text: string },
  ): Promise<NoticeResult> {
    if (!recipients.length) return { emailed: 0, emailProblem: 'Nobody to email: the organization has no active members.' };
    if (!this.mail.enabled) return { emailed: 0, emailProblem: 'Email is not set up on this server, so no email was sent.' };
    let emailed = 0;
    for (const r of recipients) {
      try {
        const { kind, dedupe, ...message } = build(r);
        await this.emailQueue.enqueue({ kind, to: r.email, ...message }, { dedupeKey: dedupe });
        emailed++;
      } catch (error) {
        this.logger.error(`Could not queue the account notice for user ${r.id}: ${(error as Error).message}`);
      }
    }
    return { emailed, emailProblem: emailed === recipients.length ? null : `${recipients.length - emailed} of ${recipients.length} emails could not be queued.` };
  }
}
