import { randomBytes } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { BaseStatus, Prisma, UserSource } from '@prisma/client';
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
import { assertMemberAreas, assertMemberPhone, storedPhone } from './member-contact';
import { EntitlementService } from '@/billing/entitlements/entitlement.service';
import { assertCanGrant, assertCanManageMember, type Actor, type RoleGrant } from '@/role/privilege';
import { withBasePermissions } from '@/role/permissions';
import { assertEmailDomainAcceptsMail } from '@/common/validation/email-domain';


/** A new member; phone and areas may be missing only for one imported from a calendar. */
export type NewMember = Omit<CreateUserDto, 'phone' | 'serviceAreas'> & Partial<Pick<CreateUserDto, 'phone' | 'serviceAreas'>>;

/** Never sent to a browser: the password hash, and the hash of the sign-up tab's one-time claim. */
const OMIT_PASSWORD = { password: true, signupClaimHash: true, signupClaimExpiresAt: true } as const;
/** How long the welcome email's set-your-password link works. After that, Forgot password sends a new one. */
export const INVITE_LINK_DAYS = 7;
const WITH_ROLES = {
  roles: {
    select: { role: { select: { id: true, name: true, isSystem: true } } },
    orderBy: { createdAt: 'asc' },
  },
} as const;

type RoleSummary = { id: string; name: string; isSystem: boolean };
function flattenRoles<U extends { roles: { role: RoleSummary }[] }>(
  user: U,
): Omit<U, 'roles'> & { roles: RoleSummary[] } {
  return { ...user, roles: user.roles.map(({ role }) => role) };
}

const OWNER_FILTER = { roles: { some: { role: { isSystem: true } } } } satisfies Prisma.UserWhereInput;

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
   * A member added on Team (`web`) must come with a phone and areas. One brought in from a calendar
   * (Calendly, Cal.com) has neither there; they are asked for the first time the member is edited.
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
    input: Omit<WelcomeEmailInput, 'setPasswordUrl' | 'expiresInDays' | 'logoUrl'>,
    dedupeKey = `user.welcome:${userId}`,
  ): Promise<CredentialsEmailResult> {
    if (!this.mail.enabled) {
      return { sent: false, to: input.email, reason: 'Email is not configured on the server' };
    }
    if (!this.appUrl) {
      return { sent: false, to: input.email, reason: 'The app address (APP_URL) is not set on the server' };
    }
    try {
      const token = randomBytes(32).toString('base64url');
      await this.prisma.passwordResetToken.create({
        data: { userId, tokenHash: sha256Hex(token), expiresAt: new Date(Date.now() + INVITE_LINK_DAYS * 86_400_000) },
        select: { id: true },
      });
      const setPasswordUrl = `${this.appUrl}/reset-password?token=${encodeURIComponent(token)}&invite=1`;
      await this.emailQueue.enqueue(
        { kind: 'user.welcome', to: input.email, ...welcomeEmail({ ...input, setPasswordUrl, expiresInDays: INVITE_LINK_DAYS, logoUrl: this.logoUrl }) },
        { dedupeKey, sensitive: true },
      );
      return { sent: true, to: input.email };
    } catch (error) {
      this.logger.error(`Could not queue the welcome email for user ${userId}: ${(error as Error).message}`);
      return { sent: false, to: input.email, reason: 'The email could not be sent' };
    }
  }

  findAll(query: ListQuery, auth: AuthContext) {
    return paginate(query, {
      where: { orgId: auth.organizationId } as Prisma.UserWhereInput,
      searchFields: ['firstName', 'lastName', 'email'],
      filters: {
        status: { type: 'enum', values: Object.values(BaseStatus) },
        source: { type: 'enum', values: Object.values(UserSource) },
        // Members holding any of the given roles.
        roleId: { type: 'uuid', multiple: true, field: 'roles.some.roleId' },
      },
      sortableFields: ['createdAt'] as const,
      defaultSort: [{ createdAt: 'desc' }],
      findMany: async (args) =>
        (await this.prisma.user.findMany({ ...args, omit: OMIT_PASSWORD, include: WITH_ROLES })).map(flattenRoles),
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
    const dto = input.phone !== undefined ? { ...input, phone: storedPhone(input.phone) ?? input.phone } : input;
    const current = await this.prisma.user.findFirst({
      where: { id, orgId },
      select: {
        orgId: true,
        status: true,
        email: true,
        lastLoginAt: true,
        passwordChangedAt: true,
        phone: true,
        acceptsLiveTransfers: true,
        extraPermissions: true,
        roles: { select: { role: { select: { isSystem: true, permissions: true } } } },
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
    // Phone and areas are required: an edit may leave them as they are, never clear them.
    if (dto.phone !== undefined) assertMemberPhone(dto.phone);
    if (dto.email !== undefined) await assertEmailDomainAcceptsMail(dto.email);
    if (serviceAreas !== undefined) assertMemberAreas(serviceAreas);
    // A live transfer rings their phone, so turning it on needs one even on an older member without it.
    if (dto.acceptsLiveTransfers && dto.phone === undefined) assertMemberPhone(current.phone);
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
    // Nobody removes their own account: one slip would lock them out for good. Another member with the access does it.
    if (id === actor.userId) throw new ConflictException("You can't remove your own account. Ask another team member who manages the team.");
    const current = await this.prisma.user.findFirst({
      where: { id, orgId },
      select: {
        orgId: true,
        status: true,
        extraPermissions: true,
        roles: { select: { role: { select: { isSystem: true, permissions: true } } } },
      },
    });
    if (!current) throw new NotFoundException('User not found');
    assertCanManageMember(await this.actor(actor), accessOf(current));
    if (current.roles.some(({ role }) => role.isSystem) && current.status === 'active') {
      await this.assertAnotherOwner(id, current.orgId);
    }

    try {
      // Their leads stay, with nobody on them: the answer says how many, so whoever removed them can hand those out.
      const unassignedLeads = await this.prisma.lead.count({ where: { orgId, assignedToId: id, mergedIntoId: null } });
      const removed = await this.prisma.user.delete({ where: { id }, omit: OMIT_PASSWORD });
      return { ...removed, unassignedLeads };
    } catch (error) {
      rethrowPrismaError(error, 'User');
    }
  }

  private async findRolesInOrg(roleIds: string[], orgId: string) {
    const roles = await this.prisma.role.findMany({
      where: { id: { in: roleIds }, orgId },
      select: { id: true, isSystem: true, permissions: true },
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
