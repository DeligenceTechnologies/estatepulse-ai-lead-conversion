import { randomUUID } from 'node:crypto';
import { BadRequestException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { User } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { hashPassword, verifyPassword } from '@/common/utils/password';
import { AuthErrorCode, authError } from './auth.constants';
import { AccountEmailService } from './account-email.service';
import { AuthTokenService } from './auth-token.service';
import { EmailVerificationService } from './email-verification.service';
import { LoginThrottleService } from './login-throttle.service';
import type { AuthContext, IssuedTokens, SessionMeta } from './auth.types';
import { ChangePasswordDto } from './dto/change-password.dto';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { DEFAULT_ROLES, effectivePermissions, rolesInView } from '@/role/permissions';
import { TrialService } from '@/trial/trial.service';
import { assertEmailDomainAcceptsMail } from '@/common/validation/email-domain';

const OMIT_PASSWORD = { password: true } as const;

/** A new organization's (and its owner's) zone when sign-up sends none: North America, where the leads are called. */
export const DEFAULT_TIMEZONE = 'America/New_York';

const dummyPasswordHash = hashPassword(randomUUID());

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AuthTokenService,
    private readonly emails: AccountEmailService,
    private readonly verification: EmailVerificationService,
    private readonly throttle: LoginThrottleService,
    private readonly trials: TrialService,
  ) {}

  /**
   * With verification required the owner is not signed in: the emailed link
   * does that. Otherwise the address is taken as verified and a session starts.
   */
  async register(dto: RegisterDto, meta: SessionMeta) {
    const { organizationName, password, timezone: chosenZone, ...owner } = dto;
    // A typo'd or made-up domain (gmial.con, xyz.abc) would leave the account waiting on an email that never comes.
    await assertEmailDomainAcceptsMail(owner.email);
    const verificationRequired = this.verification.required;
    const passwordHash = await hashPassword(password);
    // The office zone the form offered (America/New_York unless changed); the owner's own zone starts the same.
    const timezone = chosenZone ?? DEFAULT_TIMEZONE;

    // Lets the sign-up tab sign itself in once the emailed link is opened, wherever that happens.
    const signupClaim = verificationRequired ? this.verification.newSignupClaim() : null;

    let user: User;
    try {
      user = await this.prisma.$transaction(async (tx) => {
        const organization = await tx.organization.create({
          // The other settings start at their defaults (Mon-Fri 09:00-18:00, region US).
          data: { name: organizationName, settings: { create: { timezone } } },
        });
        const ownerRole = await tx.role.create({
          data: { ...DEFAULT_ROLES.OWNER, orgId: organization.id },
        });
        // The Agent role is created for members added later. The owner starts with
        // Owner only; "Assign leads to me" in Settings adds Agent if they take leads.
        await tx.role.create({
          data: { ...DEFAULT_ROLES.AGENT, orgId: organization.id },
        });
        return tx.user.create({
          data: {
            ...owner,
            timezone,
            orgId: organization.id,
            password: passwordHash,
            source: 'web',
            emailVerifiedAt: verificationRequired ? null : new Date(),
            ...(signupClaim && { signupClaimHash: signupClaim.signupClaimHash, signupClaimExpiresAt: signupClaim.signupClaimExpiresAt }),
            roles: { create: [{ roleId: ownerRole.id }] },
          },
        });
      });
    } catch (error) {
      rethrowPrismaError(error, 'User');
    }

    if (verificationRequired) {
      await this.verification.sendAfterSignup(user, organizationName, meta);
      return { verificationRequired: true as const, email: user.email, claim: signupClaim!.claim };
    }
    return this.startSession(user, false, meta);
  }

  /**
   * Opening the emailed link only verifies the address: no session starts in the tab the
   * email opened. The owner signs in with their password, in the tab they signed up in.
   */
  async verifyEmail(token: string, meta: SessionMeta) {
    const user = await this.verification.verify(token, meta);
    return { verified: true as const, email: user.email };
  }

  /** The sign-up tab polling: `verified` once the emailed link was opened anywhere, so it can ask to sign in. */
  async claimSignup(claim: string) {
    const confirmed = await this.verification.checkClaim(claim);
    return confirmed ? { verified: true as const, email: confirmed.email } : { verified: false as const };
  }

  async login({ email, password, keepSignIn = false }: LoginDto, meta: SessionMeta) {
    await this.throttle.assertNotLocked(email, meta.ipAddress);
    const user = await this.prisma.user.findUnique({
      where: { email },
      include: { organization: { select: { status: true } } },
    });

    const isMatch = await verifyPassword(password, user?.password ?? (await dummyPasswordHash));
    if (!user || !isMatch) {
      await this.throttle.recordFailure(email, meta.ipAddress);
      throw authError(HttpStatus.UNAUTHORIZED, 'Invalid credentials', AuthErrorCode.INVALID_CREDENTIALS);
    }
    await this.throttle.clear(email);
    if (user.status !== 'active' || user.organization.status !== 'active') {
      throw authError(HttpStatus.FORBIDDEN, 'This account is inactive.', AuthErrorCode.ACCOUNT_INACTIVE);
    }
    // Checked after the password, so it says nothing about an address to someone who does not know it.
    if (this.verification.required && !user.emailVerifiedAt) {
      throw authError(
        HttpStatus.FORBIDDEN,
        'Confirm your email to sign in. We sent a link when you signed up.',
        AuthErrorCode.EMAIL_NOT_VERIFIED,
      );
    }

    return this.startSession(user, keepSignIn, meta);
  }

  async refreshToken(token: string | undefined) {
    if (!token) {
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'Refresh token is missing. Please log in again.',
        AuthErrorCode.REFRESH_TOKEN_MISSING,
      );
    }

    const decoded = this.tokens.verifyRefreshToken(token);

    const session = await this.prisma.userSession.findUnique({
      where: { id: decoded.sid },
      include: { user: { include: { organization: { select: { status: true } } } } },
    });
    if (!session || session.userId !== decoded.sub) {
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'Refresh token is invalid. Please log in again.',
        AuthErrorCode.REFRESH_TOKEN_INVALID,
      );
    }
    if (session.revokedAt) {
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'This session is no longer active. Please log in again.',
        AuthErrorCode.SESSION_REVOKED,
      );
    }

    const storedHash = session.refreshTokenHash;
    if (!this.tokens.verifyRefreshTokenHash(storedHash, token)) {
      await this.revokeAllSessions(session.userId);
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'This session was ended for security reasons. Please log in again.',
        AuthErrorCode.REFRESH_TOKEN_REUSED,
      );
    }

    const sessionExpiresAt = session.expiresAt;
    if (sessionExpiresAt.getTime() <= Date.now()) {
      await this.revokeSession(session.id);
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'Your session has expired. Please log in again.',
        AuthErrorCode.SESSION_EXPIRED,
      );
    }

    const { user } = session;
    if (user.status !== 'active' || user.organization.status !== 'active') {
      await this.revokeSession(session.id);
      throw authError(HttpStatus.FORBIDDEN, 'This account is inactive.', AuthErrorCode.ACCOUNT_INACTIVE);
    }

    const access = this.tokens.generateAccessToken({
      sub: user.id,
      orgId: user.orgId,
      sid: session.id,
    });
    const newRefreshToken = this.tokens.generateRefreshToken(user.id, session.id, sessionExpiresAt);

    const rotated = await this.prisma.userSession.updateMany({
      where: { id: session.id, refreshTokenHash: storedHash, revokedAt: null },
      data: {
        refreshTokenHash: this.tokens.hashRefreshToken(newRefreshToken),
        lastSeenAt: new Date(),
      },
    });
    if (rotated.count === 0) {
      throw authError(
        HttpStatus.CONFLICT,
        'Session was refreshed by another request. Please retry.',
        AuthErrorCode.REFRESH_TOKEN_RACE,
      );
    }

    return {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken: newRefreshToken,
      refreshTokenExpiresAt: sessionExpiresAt,
      keepSignedIn: session.keepSignedIn,
    } satisfies IssuedTokens;
  }

  async logout(auth: AuthContext) {
    await this.revokeSession(auth.sessionId);
  }

  async logoutAll(auth: AuthContext) {
    await this.revokeAllSessions(auth.userId);
  }

  async me(auth: AuthContext) {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      omit: OMIT_PASSWORD,
      include: { organization: true, roles: { include: { role: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (!user) throw new NotFoundException('User not found');
    // In the agent view (rolesInView) the answer is the agent's: the app then shows exactly what an agent sees.
    const { roles, viewAs, canSwitchView } = rolesInView(
      user.roles.map(({ role }) => role),
      auth.viewAs === 'agent',
    );
    return { ...user, roles, permissions: effectivePermissions(roles, user.extraPermissions), viewAs, canSwitchView };
  }

  async changePassword(dto: ChangePasswordDto, auth: AuthContext, meta: SessionMeta) {
    const user = await this.prisma.user.findUnique({
      where: { id: auth.userId },
      select: {
        id: true,
        password: true,
        email: true,
        firstName: true,
        timezone: true,
        organization: { select: { name: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');

    const isMatch = await verifyPassword(dto.oldPassword, user.password);
    if (!isMatch) {
      throw new BadRequestException('Old password is incorrect');
    }
    if (dto.newPassword !== dto.confirmPassword) {
      throw new BadRequestException('Passwords do not match');
    }
    if (dto.newPassword === dto.oldPassword) {
      throw new BadRequestException('New password must be different from the old password');
    }

    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: user.id },
        data: { password: await hashPassword(dto.newPassword), passwordChangedAt: now },
      }),
      this.prisma.userSession.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      }),
    ]);

    await this.emails.sendPasswordChanged({
      userId: user.id,
      email: user.email,
      firstName: user.firstName,
      timezone: user.timezone,
      organizationName: user.organization.name,
      kind: 'self',
      changedAt: now,
      ipAddress: meta.ipAddress,
    });
    return true;
  }

  private async startSession(user: User, keepSignedIn: boolean, meta: SessionMeta) {
    const sessionId = randomUUID();
    const expiresAt = this.tokens.getRefreshTokenExpiryDate(keepSignedIn);
    const refreshToken = this.tokens.generateRefreshToken(user.id, sessionId, expiresAt);
    const access = this.tokens.generateAccessToken({
      sub: user.id,
      orgId: user.orgId,
      sid: sessionId,
    });

    // The first sign-in ever, claimed atomically so two racing sign-ins cannot both count as it.
    const firstSignIn = user.lastLoginAt
      ? false
      : (await this.prisma.user.updateMany({ where: { id: user.id, lastLoginAt: null }, data: { lastLoginAt: new Date() } })).count === 1;

    await this.prisma.$transaction([
      this.prisma.userSession.create({
        data: {
          id: sessionId,
          userId: user.id,
          refreshTokenHash: this.tokens.hashRefreshToken(refreshToken),
          keepSignedIn,
          expiresAt,
          userAgent: meta.userAgent?.slice(0, 512),
        },
      }),
      this.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }),
    ]);

    // The free month starts with the organization's first sign-in; does nothing once it has. Never throws.
    await this.trials.start(user.orgId);

    const tokens: IssuedTokens = {
      accessToken: access.token,
      accessTokenExpiresAt: access.expiresAt,
      refreshToken,
      refreshTokenExpiresAt: expiresAt,
      keepSignedIn,
    };
    if (firstSignIn) void this.welcomeWorkspaceOwner(user);
    const { password: _password, ...safeUser } = user;
    return { ...tokens, user: safeUser };
  }

  /**
   * The welcome email, after the first sign-in of the owner who created the workspace (its
   * first user). Members an administrator adds already got their own invite email. Never throws.
   */
  private async welcomeWorkspaceOwner(user: User): Promise<void> {
    try {
      const founder = await this.prisma.user.findFirst({
        where: { orgId: user.orgId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
      });
      if (founder?.id !== user.id) return;
      await this.emails.sendOwnerWelcome({
        userId: user.id,
        email: user.email,
        firstName: user.firstName,
      });
    } catch {
      // Best effort: a welcome email never gets in the way of signing in.
    }
  }

  private revokeSession(sessionId: string) {
    return this.prisma.userSession.updateMany({
      where: { id: sessionId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  private revokeAllSessions(userId: string) {
    return this.prisma.userSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}
