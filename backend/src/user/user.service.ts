import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BaseStatus, CalendarMeetingStatus, Prisma, UserSource } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { generatePassword, hashPassword } from '@/common/utils/password';
import { sha256Hex } from '@/common/utils/crypto';
import { AuditService } from '@/audit/audit.service';
import { AccountEmailService } from '@/auth/account-email.service';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { MailService } from '@/common/service/mail.service';
import { EmailQueue } from '@/queue/email/email.queue';
import type { AppEnv } from '@/common/utils/interface';
import { paginate } from '@/common/pagination/paginate';
import type { ListQuery } from '@/common/pagination/pagination.types';
import type { AuthContext } from '@/auth/auth.types';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { welcomeEmail, type WelcomeEmailInput } from './templates/welcome-email';
import { toWorkingHoursJson } from '@/common/utils/working-hours';
import { cleanServiceAreas } from '@/transfer/live-transfer';
import { memberSearchWhere } from './member-search';
import { assertHoursEditable, assertMemberAreas, assertMemberPhone, assertTransferPhone, storedPhone } from './member-contact';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { assertCanGrant, assertCanManageMember, type Actor, type RoleGrant } from '@/role/privilege';
import { withBasePermissions } from '@/role/permissions';
import { assertEmailDomainAcceptsMail } from '@/common/validation/email-domain';
import { INACTIVE_STATUSES } from '@/lead/lead-status';


/** A new member; the phone is optional, and areas may be missing only for one imported from a calendar. */
export type NewMember = Omit<CreateUserDto, 'phone' | 'serviceAreas'> & Partial<Pick<CreateUserDto, 'phone' | 'serviceAreas'>>;

/** Never sent to a browser: the password hash, and the hash of the sign-up tab's one-time claim. */
const OMIT_PASSWORD = { password: true, signupClaimHash: true, signupClaimExpiresAt: true } as const;
/** How long the welcome email's set-your-password link works. After that, Forgot password sends a new one. */
export const INVITE_LINK_DAYS = 7;
/** The shortest time between two invites to one member. */
export const INVITE_RESEND_WAIT_MS = 60_000;
const WITH_ROLES = {
  roles: {
    select: { role: { select: { id: true, name: true, isSystem: true } } },
    orderBy: { createdAt: 'asc' },
  },
} as const;

/** A suspension by RealtyVA staff that has not been lifted: the office cannot reactivate that member itself. */
const OPEN_SUSPENSION = { accountSuspensions: { where: { liftedAt: null }, select: { id: true }, take: 1 } } as const;

type RoleSummary = { id: string; name: string; isSystem: boolean };
function flattenRoles<U extends { roles: { role: RoleSummary }[] }>(
  user: U,
): Omit<U, 'roles'> & { roles: RoleSummary[] } {
  return { ...user, roles: user.roles.map(({ role }) => role) };
}

const OWNER_FILTER = { roles: { some: { role: { isSystem: true } } } } satisfies Prisma.UserWhereInput;

/** What a member holds that deleting them leaves without a person. */
export interface RemovalImpact {
  /** Every lead assigned to them. */
  leads: number;
  /** Those still being worked (not closed, invalid, unresponsive or not interested). */
  openLeads: number;
  /** Text chats they took over from the AI. */
  takenOverChats: number;
  /** Meetings they host that have not started and are not canceled. */
  upcomingMeetings: number;
}

type InviteInput = Omit<WelcomeEmailInput, 'setPasswordUrl' | 'expiresInDays' | 'logoUrl'>;

/** The invite could not be emailed: undoes the resend's transaction, and becomes its "not sent" answer. */
class InviteNotSent extends Error {}

export interface CredentialsEmailResult {
  sent: boolean;
  to: string;
  reason?: string;
}

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);
  private readonly appUrl?: string;
  private readonly logoUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly emailQueue: EmailQueue,
    private readonly accountEmails: AccountEmailService,
    private readonly audit: AuditService,
    config: ConfigService<AppEnv, true>,
    private readonly entitlements: EntitlementService,
  ) {
    const appUrl = config.get('APP_URL', { infer: true });
    this.appUrl = appUrl ? appUrl.replace(/\/+$/, '') : undefined;
    this.logoUrl = emailLogoUrl(appUrl);
  }

  /**
   * A member added on Team (`web`) must come with areas. One brought in from a calendar (Calendly,
   * Cal.com) has none there; they are asked for the first time the member is edited. A phone is
   * optional for both, and needed only to take live transfers.
   */
  async create(dto: NewMember, actor: AuthContext, source: UserSource = UserSource.web) {
    const organization = await this.prisma.organization.findUnique({
      where: { id: dto.orgId },
      select: { id: true, name: true },
    });
    if (!organization) {
      throw new NotFoundException('Organization not found');
    }
    const { roleIds, workingHours, serviceAreas, phone: rawPhone, ...fields } = dto;
    const phone = storedPhone(rawPhone);
    if (source === UserSource.web) {
      assertMemberPhone(rawPhone);
      assertTransferPhone(fields.acceptsLiveTransfers, rawPhone);
      assertMemberAreas(serviceAreas);
      // The welcome email goes to this address: a domain that takes no mail would leave them locked out.
      await assertEmailDomainAcceptsMail(fields.email);
    }
    // One number, one member, in each organization.
    await this.assertPhoneFree(dto.orgId, phone);
    // Never more access than the person adding them holds, and the Owner role only from an Owner.
    assertCanGrant(await this.actor(actor), await this.findRolesInOrg(roleIds, dto.orgId));
    // The plan's member limit (PLAN_LIMIT_REACHED); one place for Team and calendar imports alike.
    await this.entitlements.assertCanAddMembers(dto.orgId);

    // Nobody ever sees this password: the member chooses their own through the welcome email's link.
    const password = generatePassword();
    let user;
    try {
      user = flattenRoles(
        await this.prisma.user.create({
          data: {
            ...fields,
            phone,
            ...(workingHours ? { workingHours: toWorkingHoursJson(workingHours) } : {}),
            ...(serviceAreas ? { serviceAreas: cleanServiceAreas(serviceAreas) } : {}),
            password: await hashPassword(password),
            source,
            // The admin vouches for the address, and the set-password link reaches them only through it.
            emailVerifiedAt: new Date(),
            roles: { create: roleIds.map((roleId) => ({ roleId })) },
          },
          omit: OMIT_PASSWORD,
          include: WITH_ROLES,
        }),
      );
    } catch (error) {
      rethrowUserError(error);
    }

    const credentialsEmail = await this.queueCredentials(user.id, {
      firstName: user.firstName,
      organizationName: organization.name,
      roleName: user.roles.map((role) => role.name).join(', '),
      email: user.email,
    });

    return { ...user, credentialsEmail };
  }

  /**
   * The welcome email, with a one-time link to choose a password (a password
   * reset token that lasts INVITE_LINK_DAYS, opened on the reset page in its
   * invite wording). The link is a credential: the queue drops it once sent.
   */
  private async queueCredentials(
    userId: string,
    input: InviteInput,
    dedupeKey = `user.welcome:${userId}`,
  ): Promise<CredentialsEmailResult> {
    const unavailable = this.inviteUnavailable(input.email);
    if (unavailable) return unavailable;
    try {
      await this.issueInvite(this.prisma, userId, input, dedupeKey);
      return { sent: true, to: input.email };
    } catch (error) {
      this.logger.error(`Could not queue the welcome email for user ${userId}: ${(error as Error).message}`);
      return { sent: false, to: input.email, reason: 'The email could not be sent' };
    }
  }

  /** Why no invite can be emailed at all on this server, or null when one can. */
  private inviteUnavailable(to: string): CredentialsEmailResult | null {
    if (!this.mail.enabled) return { sent: false, to, reason: 'Email is not configured on the server' };
    if (!this.appUrl) return { sent: false, to, reason: 'The app address (APP_URL) is not set on the server' };
    return null;
  }

  /** Makes a set-password link and queues the welcome email that carries it. Returns the link's row id. */
  private async issueInvite(db: Pick<PrismaService, 'passwordResetToken'> | Prisma.TransactionClient, userId: string, input: InviteInput, dedupeKey: string): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const { id } = await db.passwordResetToken.create({
      data: { userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + INVITE_LINK_DAYS * 86_400_000) },
      select: { id: true },
    });
    const setPasswordUrl = `${this.appUrl}/reset-password?token=${encodeURIComponent(token)}&invite=1`;
    await this.emailQueue.enqueue(
      { kind: 'user.welcome', to: input.email, ...welcomeEmail({ ...input, setPasswordUrl, expiresInDays: INVITE_LINK_DAYS, logoUrl: this.logoUrl }) },
      { dedupeKey, sensitive: true },
    );
    return id;
  }

  /**
   * Sends the welcome email again, with a new link, to a member who has not set up their account
   * yet (never signed in, never chose a password): the first one expired, went to spam or was lost.
   * Anyone who has set a password uses Forgot password instead.
   *
   * The member's row is locked for the whole of it, so two people pressing the button at once send
   * one email, not two links that cancel each other. The new link, its email and the end of the
   * links before it are one transaction: if the email cannot be queued nothing changes, and the
   * link they already have keeps working.
   */
  async resendInvite(id: string, orgId: string, actor: AuthContext): Promise<CredentialsEmailResult> {
    await this.memberToManage(id, orgId, actor);
    const member = await this.prisma.user.findFirst({
      where: { id, orgId },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        organization: { select: { name: true } },
        roles: { select: { role: { select: { name: true } } }, orderBy: { createdAt: 'asc' } },
      },
    });
    if (!member) throw new NotFoundException('User not found');
    const name = `${member.firstName} ${member.lastName}`.trim() || member.email;
    const unavailable = this.inviteUnavailable(member.email);

    try {
      await this.prisma.$transaction(
        async (tx) => {
          const [row] = await tx.$queryRaw<{ status: string; last_login_at: Date | null; password_changed_at: Date | null }[]>`
            SELECT status, last_login_at, password_changed_at FROM users
             WHERE id = ${id}::uuid AND organization_id = ${orgId}::uuid
             FOR UPDATE`;
          if (!row) throw new NotFoundException('User not found');
          if (row.status !== 'active') throw new ConflictException(`${name} is inactive. Reactivate them first, then send the invite.`);
          if (row.last_login_at || row.password_changed_at) {
            throw new ConflictException(`${name} has already set up their account. They can use Forgot password on the sign-in page.`);
          }
          if (unavailable) throw new InviteNotSent(unavailable.reason!);
          // A double click, or two people at once: one email, not a burst of them.
          const justSent = await tx.passwordResetToken.count({
            where: { userId: id, usedAt: null, createdAt: { gt: new Date(Date.now() - INVITE_RESEND_WAIT_MS) } },
          });
          if (justSent) throw new ConflictException(`An invite was sent to ${member.email} a moment ago. Wait a minute before sending another.`);

          let tokenId: string;
          try {
            tokenId = await this.issueInvite(
              tx,
              id,
              {
                firstName: member.firstName,
                organizationName: member.organization.name,
                roleName: member.roles.map(({ role }) => role.name).join(', '),
                email: member.email,
              },
              // Its own key each time: the queue drops a job whose key it has already seen.
              `user.welcome:${id}:resend:${Date.now()}`,
            );
          } catch (error) {
            this.logger.error(`Could not queue the invite for user ${id}: ${(error as Error).message}`);
            throw new InviteNotSent('The email could not be sent');
          }
          // Only the newest email opens the account.
          await tx.passwordResetToken.updateMany({ where: { userId: id, usedAt: null, id: { not: tokenId } }, data: { usedAt: new Date() } });
          await this.audit.record({ orgId, actorType: 'user', actorId: actor.userId, action: 'user.invite_resent', entityType: 'user', entityId: id }, tx);
        },
        { maxWait: 10_000, timeout: 20_000 },
      );
    } catch (error) {
      // Rolled back: no new link, and the one they have still works. Told, not thrown, as when a member is added.
      if (error instanceof InviteNotSent) return { sent: false, to: member.email, reason: error.message };
      throw error;
    }
    return { sent: true, to: member.email };
  }

  findAll(query: ListQuery, auth: AuthContext) {
    // Search is this list's own (name, email or phone: memberSearchWhere), so it is taken out of what the pager reads.
    const { search: rawSearch, ...rest } = query as ListQuery & { search?: unknown };
    const search = memberSearchWhere(typeof rawSearch === 'string' ? rawSearch : Array.isArray(rawSearch) ? String(rawSearch[0] ?? '') : undefined);
    return paginate(rest as ListQuery, {
      where: { orgId: auth.organizationId, ...(search ? { AND: [search] } : {}) } as Prisma.UserWhereInput,
      filters: {
        status: { type: 'enum', values: Object.values(BaseStatus) },
        source: { type: 'enum', values: Object.values(UserSource) },
        // Members holding any of the given roles.
        roleId: { type: 'uuid', multiple: true, field: 'roles.some.roleId' },
      },
      sortableFields: ['createdAt'] as const,
      defaultSort: [{ createdAt: 'desc' }],
      findMany: async (args) =>
        (await this.prisma.user.findMany({ ...args, omit: OMIT_PASSWORD, include: { ...WITH_ROLES, ...OPEN_SUSPENSION } })).map(
          ({ accountSuspensions, ...user }) => ({ ...flattenRoles(user), suspendedByStaff: accountSuspensions.length > 0 }),
        ),
      count: (args) => this.prisma.user.count(args),
    });
  }

  async findOne(id: string, orgId: string) {
    const user = await this.prisma.user.findFirst({ where: { id, orgId }, omit: OMIT_PASSWORD, include: WITH_ROLES });
    if (!user) throw new NotFoundException('User not found');
    return flattenRoles(user);
  }

  /**
   * A new password here is an administrator's reset: it signs the member out
   * everywhere and emails them a notice (never the password). Changing your own
   * password this way keeps the session you are using.
   *
   * A new email does the same sign-out, and cancels every unused invite, reset
   * and verify link: those were sent to the old address, and if that address
   * was a typo, whoever owns it could otherwise set a password and sign in as
   * the member. A member who never signed in gets a fresh invite at the new one.
   */
  async update(
    id: string,
    orgId: string,
    { password, roleIds, workingHours, serviceAreas, extraPermissions, ...input }: UpdateUserDto,
    actor: AuthContext,
  ) {
    // A new phone is stored in E.164, as on create, so the same number typed differently still counts as taken.
    // Empty or null clears it.
    const dto = input.phone !== undefined ? { ...input, phone: storedPhone(input.phone) } : input;
    const current = await this.prisma.user.findFirst({
      where: { id, orgId },
      select: {
        orgId: true,
        status: true,
        email: true,
        lastLoginAt: true,
        passwordChangedAt: true,
        phone: true,
        source: true,
        acceptsLiveTransfers: true,
        extraPermissions: true,
        roles: { select: { role: { select: { id: true, name: true, isSystem: true, permissions: true } } } },
        organization: { select: { name: true } },
      },
    });
    if (!current) throw new NotFoundException('User not found');
    // A new password set here needs no current one: right for an administrator resetting someone else's,
    // never for one's own, where a session left open would be enough to take the account.
    if (password !== undefined && actor.userId === id) {
      throw new BadRequestException('To change your own password, use Change password in your profile menu. It asks for your current password.');
    }
    // Their email, password, roles or status: an Owner's only by an Owner, anyone's only by someone
    // holding all of their access, and new roles never beyond the editor's own.
    const by = await this.actor(actor);
    assertCanManageMember(by, accessOf(current));
    // Areas are required: an edit may leave them as they are, never clear them. A phone may be cleared.
    if (dto.phone !== undefined) assertMemberPhone(dto.phone);
    if (dto.email !== undefined) await assertEmailDomainAcceptsMail(dto.email);
    if (serviceAreas !== undefined) assertMemberAreas(serviceAreas);
    if (workingHours !== undefined) assertHoursEditable(current.source);
    // A live transfer rings their phone: never on without one, whichever of the two this edit changes.
    if (dto.phone !== undefined || dto.acceptsLiveTransfers !== undefined) {
      assertTransferPhone(dto.acceptsLiveTransfers ?? current.acceptsLiveTransfers, dto.phone !== undefined ? dto.phone : current.phone);
    }
    if (dto.phone !== undefined && dto.phone !== current.phone) await this.assertPhoneFree(current.orgId, dto.phone, id);

    const newRoles = roleIds ? await this.findRolesInOrg(roleIds, current.orgId) : undefined;
    if (newRoles) assertCanGrant(by, newRoles);
    // What they get alone: only what a role could give, never more than the editor holds.
    const extras = extraPermissions !== undefined ? withBasePermissions(extraPermissions) : undefined;
    if (extras) assertCanGrant(by, [{ isSystem: false, permissions: extras }]);
    const isOwner = current.roles.some(({ role }) => role.isSystem);
    const losesOwner = newRoles ? !newRoles.some((role) => role.isSystem) : false;
    if (isOwner && current.status === 'active' && losesOwner) {
      await this.assertAnotherOwner(id, current.orgId);
    }

    // Who gave or took which access is kept: roles by name (a role can be renamed or deleted later).
    const roleChange = newRoles ? changedRoles(current.roles.map(({ role }) => role), newRoles) : null;
    const permissionChange = extras ? changedList(current.extraPermissions ?? [], extras) : null;

    const passwordChangedAt = password !== undefined ? new Date() : undefined;
    const passwordHash = password !== undefined ? await hashPassword(password) : undefined;
    const bySelf = actor.userId === id;
    const emailChanged = dto.email !== undefined && dto.email.trim().toLowerCase() !== current.email.toLowerCase();
    // Either change signs the member out of every other session.
    const signOutAt = passwordChangedAt ?? (emailChanged ? new Date() : undefined);

    let updated;
    try {
      updated = await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.update({
          where: { id },
          data: {
            ...dto,
            ...(workingHours ? { workingHours: toWorkingHoursJson(workingHours) } : {}),
            ...(serviceAreas ? { serviceAreas: cleanServiceAreas(serviceAreas) } : {}),
            ...(passwordHash ? { password: passwordHash, passwordChangedAt } : {}),
            ...(extras ? { extraPermissions: extras } : {}),
            // The given list replaces the user's roles entirely.
            ...(roleIds ? { roles: { deleteMany: {}, create: roleIds.map((roleId) => ({ roleId })) } } : {}),
          },
          omit: OMIT_PASSWORD,
          include: WITH_ROLES,
        });
        const changed = { orgId: current.orgId, actorType: 'user' as const, actorId: actor.userId, entityType: 'user', entityId: id };
        if (roleChange) await this.audit.record({ ...changed, action: 'user.roles_changed', payload: roleChange }, tx);
        if (permissionChange) await this.audit.record({ ...changed, action: 'user.permissions_changed', payload: permissionChange }, tx);
        if (signOutAt) {
          await tx.userSession.updateMany({
            where: { userId: id, revokedAt: null, ...(bySelf ? { id: { not: actor!.sessionId } } : {}) },
            data: { revokedAt: signOutAt },
          });
        }
        if (emailChanged) {
          await tx.passwordResetToken.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: signOutAt } });
          await tx.emailVerificationToken.updateMany({ where: { userId: id, usedAt: null }, data: { usedAt: signOutAt } });
          await this.audit.record(
            {
              orgId: current.orgId,
              actorType: 'user',
              actorId: actor?.userId ?? null,
              action: 'user.email_changed',
              entityType: 'user',
              entityId: id,
            },
            tx,
          );
        }
        if (passwordChangedAt) {
          await this.audit.record(
            {
              orgId: current.orgId,
              actorType: 'user',
              actorId: actor?.userId ?? null,
              action: 'user.password_set_by_admin',
              entityType: 'user',
              entityId: id,
            },
            tx,
          );
        }
        return user;
      });
    } catch (error) {
      rethrowUserError(error);
    }

    if (passwordChangedAt) {
      await this.accountEmails.sendPasswordChanged({
        userId: id,
        email: updated.email,
        firstName: updated.firstName,
        timezone: updated.timezone,
        organizationName: current.organization.name,
        kind: bySelf ? 'self' : 'admin',
        changedAt: passwordChangedAt,
      });
    }
    // Their old invite link was just cancelled, so a member who never got in
    // needs a new one, at the address that is now on file.
    if (emailChanged && !bySelf && !current.lastLoginAt && !current.passwordChangedAt && updated.status === 'active') {
      const credentialsEmail = await this.queueCredentials(
        id,
        {
          firstName: updated.firstName,
          organizationName: current.organization.name,
          roleName: updated.roles.map(({ role }) => role.name).join(', '),
          email: updated.email,
        },
        `user.welcome:${id}:${updated.email.toLowerCase()}`,
      );
      return { ...flattenRoles(updated), credentialsEmail };
    }
    return flattenRoles(updated);
  }

  async remove(id: string, orgId: string, actor: AuthContext) {
    await this.assertCanSwitchOff(id, orgId, actor, 'delete');

    let removed;
    try {
      removed = await this.prisma.user.delete({ where: { id }, omit: OMIT_PASSWORD });
    } catch (error) {
      rethrowPrismaError(error, 'User');
    }
    // Who removed whom: the account itself is gone, so the name is kept here.
    this.audit.quietly({
      orgId,
      actorType: 'user',
      actorId: actor.userId,
      action: 'user.deleted',
      entityType: 'user',
      entityId: id,
      payload: { name: `${removed.firstName} ${removed.lastName}`.trim(), email: removed.email },
    });
    return removed;
  }

  /**
   * What deleting this member leaves behind, for the "Delete?" popup: the database unlinks their
   * leads, chats and meetings (ON DELETE SET NULL) and says nothing. Refused exactly as the delete
   * would be, so the popup can say why instead of offering a Delete that fails. Changes nothing.
   */
  async removalImpact(id: string, orgId: string, actor: AuthContext): Promise<RemovalImpact> {
    await this.assertCanSwitchOff(id, orgId, actor, 'delete');
    return this.heldWork(id, orgId);
  }

  /**
   * A member of this organization the caller may change: an Owner only by an Owner, anyone else only
   * by someone holding all of their access.
   */
  async memberToManage(id: string, orgId: string, actor: AuthContext) {
    const current = await this.prisma.user.findFirst({
      where: { id, orgId },
      select: {
        orgId: true,
        status: true,
        firstName: true,
        lastName: true,
        email: true,
        extraPermissions: true,
        roles: { select: { role: { select: { isSystem: true, permissions: true } } } },
      },
    });
    if (!current) throw new NotFoundException('User not found');
    assertCanManageMember(await this.actor(actor), accessOf(current));
    return { ...current, isOwner: current.roles.some(({ role }) => role.isSystem) };
  }

  /**
   * Before a member is deleted or deactivated: the caller may manage them, it is not the caller
   * themselves (nobody locks themselves out; another Owner does it), and the organization keeps an
   * active Owner.
   */
  async assertCanSwitchOff(id: string, orgId: string, actor: AuthContext, doing: 'delete' | 'deactivate') {
    const member = await this.memberToManage(id, orgId, actor);
    if (actor.userId === id) throw new ForbiddenException(`You can't ${doing} your own account. Ask another Owner to do it.`);
    if (member.isOwner && member.status === 'active') await this.assertAnotherOwner(id, member.orgId);
    return member;
  }

  /** What a member holds that is left without a working person when they are deleted or deactivated. */
  async heldWork(id: string, orgId: string): Promise<RemovalImpact> {
    const assigned = { orgId, assignedToId: id, mergedIntoId: null } satisfies Prisma.LeadWhereInput;
    const [leads, openLeads, takenOverChats, upcomingMeetings] = await Promise.all([
      this.prisma.lead.count({ where: assigned }),
      this.prisma.lead.count({ where: { ...assigned, status: { notIn: INACTIVE_STATUSES } } }),
      this.prisma.lead.count({ where: { orgId, takenOverById: id, mergedIntoId: null } }),
      this.prisma.calendarMeeting.count({
        where: { orgId, hostUserId: id, startsAt: { gt: new Date() }, status: { not: CalendarMeetingStatus.canceled } },
      }),
    ]);
    return { leads, openLeads, takenOverChats, upcomingMeetings };
  }

  private async findRolesInOrg(roleIds: string[], orgId: string) {
    const roles = await this.prisma.role.findMany({
      where: { id: { in: roleIds }, orgId },
      select: { id: true, name: true, isSystem: true, permissions: true },
    });
    if (roles.length !== new Set(roleIds).size) {
      throw new BadRequestException('Every role must belong to this organization');
    }
    return roles;
  }

  /** The caller's permissions, and whether they hold the Owner role (in their own organization). */
  private async actor(auth: AuthContext): Promise<Actor> {
    const owner = await this.prisma.role.count({ where: { id: { in: auth.roleIds }, orgId: auth.organizationId, isSystem: true } });
    return { permissions: auth.permissions, isOwner: owner > 0 };
  }

  private async assertAnotherOwner(userId: string, orgId: string) {
    const otherOwners = await this.prisma.user.count({
      where: { orgId, id: { not: userId }, status: 'active', ...OWNER_FILTER },
    });
    if (otherOwners === 0) {
      throw new ConflictException('An organization must keep at least one active owner');
    }
  }

  /** One number, one member, in each organization (the database holds the same rule as a unique index). */
  private async assertPhoneFree(orgId: string, phone: string | null, exceptUserId?: string) {
    if (!phone) return;
    const taken = await this.prisma.user.findFirst({
      where: { orgId, phone, ...(exceptUserId ? { id: { not: exceptUserId } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException(PHONE_TAKEN);
  }
}

type NamedRole = { id: string; name?: string; isSystem: boolean };

/** What an edit did to a member's roles, for the audit log; null when the roles are the same ones. */
export function changedRoles(before: readonly NamedRole[], after: readonly NamedRole[]) {
  const had = new Set(before.map((role) => role.id));
  const has = new Set(after.map((role) => role.id));
  const added = after.filter((role) => !had.has(role.id));
  const removed = before.filter((role) => !has.has(role.id));
  if (!added.length && !removed.length) return null;
  const names = (roles: readonly NamedRole[]) => roles.map((role) => role.name ?? role.id);
  return {
    from: names(before),
    to: names(after),
    added: names(added),
    removed: names(removed),
    // The two changes worth finding fast: someone became an Owner, or stopped being one.
    ownerGiven: added.some((role) => role.isSystem),
    ownerRemoved: removed.some((role) => role.isSystem),
  };
}

/** What an edit added to and took from a list, for the audit log; null when nothing changed. */
export function changedList(before: readonly string[], after: readonly string[]) {
  const added = after.filter((item) => !before.includes(item));
  const removed = before.filter((item) => !after.includes(item));
  return added.length || removed.length ? { added, removed } : null;
}

const PHONE_TAKEN = 'This phone number is already used by another member.';

/** A member's access for the privilege checks: their roles, and what was given to them alone. */
function accessOf(member: { roles: { role: RoleGrant }[]; extraPermissions?: string[] | null }): RoleGrant[] {
  const roles = member.roles.map(({ role }) => role);
  const extra = member.extraPermissions ?? [];
  return extra.length ? [...roles, { isSystem: false, permissions: extra }] : roles;
}

/**
 * A duplicate caught by the database rather than the checks above (two saves at the same moment):
 * the same plain message the checks give, not "User with this organization_id, phone already exists".
 */
function rethrowUserError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const target = ([] as string[]).concat((error.meta?.target as string[] | string | undefined) ?? []).join(',');
    if (target.includes('phone')) throw new ConflictException(PHONE_TAKEN);
    if (target.includes('email')) throw new ConflictException('This email is already used by another account.');
  }
  // Several saves of the same member at once queue behind one another; one that waited too long is told so, not "Internal server error".
  if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === 'P2028' || error.code === 'P2034')) {
    throw new ConflictException('This member is being changed by someone else right now. Please try again.');
  }
  rethrowPrismaError(error, 'User');
}
