import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { hashPassword } from '@/common/utils/password';
import { CreateAdminDto } from './dto/create-admin.dto';
import { PLATFORM_ADMIN_PERMISSION, PLATFORM_ADMIN_ROLE, PLATFORM_ORG_NAME } from './platform-admin';

const ADMIN_FIELDS = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
} as const satisfies Prisma.UserSelect;

/** Users who hold the Admin role, wherever it is. */
const IS_ADMIN = {
  roles: { some: { role: { permissions: { has: PLATFORM_ADMIN_PERMISSION } } } },
} as const satisfies Prisma.UserWhereInput;

/** The .env switches the Settings page shows, with the default each has when unset (env.validation.ts). */
const SWITCHES = [
  { key: 'STRATEGY_ENGINE', label: 'AI outreach', purpose: 'Calls and texts new leads, and runs follow-ups.', fallback: false },
  { key: 'OUTREACH_SCHEDULING_ENABLED', label: 'Scheduled outreach', purpose: 'Agents can schedule calls and texts for later.', fallback: false },
  { key: 'DAILY_SUMMARY_ENABLED', label: 'Daily summary email', purpose: 'Morning summary email to each office.', fallback: true },
  { key: 'ASSISTANT_ENABLED', label: 'Virtual Assistant', purpose: 'Ask RealtyVA in the app and Slack.', fallback: false },
  { key: 'FILE_IMPORT_ENABLED', label: 'CSV / Excel import', purpose: 'Offices can import leads from a file.', fallback: true },
  { key: 'EMAIL_VERIFICATION_REQUIRED', label: 'Email verification', purpose: 'New accounts confirm their email before signing in.', fallback: true },
  { key: 'BILLING_ENFORCEMENT_ENABLED', label: 'Plan limits', purpose: 'Blocks what an office’s plan does not include.', fallback: false },
  { key: 'BILLING_RECONCILE_ENABLED', label: 'Stripe reconcile', purpose: 'Re-checks Stripe events and subscriptions.', fallback: true },
  { key: 'EMAIL_WORKER_ENABLED', label: 'Email worker', purpose: 'Sends queued emails from this server.', fallback: true },
  { key: 'CALL_WORKER_ENABLED', label: 'Call worker', purpose: 'Places queued AI calls and text-backs from this server.', fallback: true },
  { key: 'INTEGRATION_WORKER_ENABLED', label: 'Sync worker', purpose: 'Runs lead imports and CRM sync from this server.', fallback: true },
  { key: 'SLACK_WORKER_ENABLED', label: 'Slack worker', purpose: 'Posts Slack alerts and answers from this server.', fallback: true },
] as const;

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly audit: AuditService,
  ) {}

  /**
   * What this server runs with, read from its .env: switches, connected services and sign-in policy.
   * Read-only: values only say whether a secret is set, never the secret.
   */
  settings() {
    const raw = (key: string) => this.config.get<unknown>(key);
    const has = (key: string) => Boolean(String(raw(key) ?? '').trim());
    const flag = (key: string, fallback: boolean) => {
      const v = raw(key);
      if (v === undefined || v === null || v === '') return fallback;
      return v === true || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
    };
    const str = (key: string) => (has(key) ? String(raw(key)).trim() : null);
    const seconds = (key: string, fallback: number) => Number(raw(key)) || fallback;
    const aiProvider = str('AI_PROVIDER') ?? 'anthropic';
    const sesOn = str('MAIL_PROVIDER') === 'ses';
    return {
      environment: {
        env: str('NODE_ENV') ?? 'development',
        appUrl: str('APP_URL'),
        adminUrl: str('ADMIN_URL'),
        apiUrl: str('PUBLIC_API_URL'),
        supportEmail: str('SUPPORT_NOTIFY_EMAIL'),
        node: process.version,
      },
      switches: SWITCHES.map((s) => ({ key: s.key, label: s.label, purpose: s.purpose, on: flag(s.key, s.fallback), set: has(s.key) })),
      services: [
        { key: 'email', label: 'Email', provider: 'AWS SES', on: sesOn, detail: sesOn ? (str('MAIL_FROM') ?? 'No sender set') : 'MAIL_PROVIDER not set' },
        { key: 'nango', label: 'Connected apps', provider: 'Nango', on: has('NANGO_SECRET_KEY'), detail: has('NANGO_SECRET_KEY') ? (str('NANGO_HOST') ?? 'Nango Cloud') : 'NANGO_SECRET_KEY not set' },
        { key: 'stripe', label: 'Billing', provider: 'Stripe', on: has('STRIPE_SECRET_KEY'), detail: has('STRIPE_SECRET_KEY') ? `${str('STRIPE_MODE') ?? 'test'} mode` : 'STRIPE_SECRET_KEY not set' },
        {
          key: 'ai',
          label: 'Virtual Assistant',
          provider: aiProvider === 'openai' ? 'OpenAI' : 'Anthropic',
          on: has(aiProvider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'),
          detail: has(aiProvider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY') ? 'API key set' : 'API key not set',
        },
        { key: 'slack', label: 'Slack app', provider: 'Slack', on: has('SLACK_SIGNING_SECRET'), detail: has('SLACK_SIGNING_SECRET') ? 'Requests verified' : 'SLACK_SIGNING_SECRET not set' },
        { key: 'demo', label: 'Website demo call', provider: 'Telnyx', on: has('DEMO_TELNYX_API_KEY'), detail: has('DEMO_TELNYX_API_KEY') ? (str('DEMO_TELNYX_FROM_NUMBER') ?? 'No caller number') : 'DEMO_TELNYX_API_KEY not set' },
        { key: 'turnstile', label: 'Bot protection', provider: 'Cloudflare Turnstile', on: has('TURNSTILE_SECRET_KEY'), detail: has('TURNSTILE_SECRET_KEY') ? 'Public forms checked' : 'TURNSTILE_SECRET_KEY not set' },
      ],
      sessions: {
        accessMinutes: Math.round(seconds('JWT_ACCESS_EXPIRES_IN_SECONDS', 15 * 60) / 60),
        sessionHours: Math.round(seconds('REFRESH_TOKEN_EXPIRES_IN_SECONDS', 24 * 3600) / 3600),
        keepSignedInDays: Math.round(seconds('REFRESH_TOKEN_KEEP_SIGNED_IN_EXPIRES_IN_SECONDS', 30 * 86400) / 86400),
        passwordMinLength: 8,
        secureCookies: flag('COOKIE_SECURE', str('NODE_ENV') === 'production'),
      },
    };
  }

  /** Who is signed in to the admin console. */
  async me(auth: AuthContext) {
    const user = await this.prisma.user.findFirst({
      where: { id: auth.userId, ...IS_ADMIN },
      select: ADMIN_FIELDS,
    });
    if (!user) throw new NotFoundException('Admin not found');
    return { ...user, role: 'admin' as const };
  }

  listAdmins() {
    return this.prisma.user.findMany({
      where: IS_ADMIN,
      select: ADMIN_FIELDS,
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Adds a RealtyVA staff member. A new account only: an address that already signs in to the app
   * (a customer's) is refused, never turned into an admin.
   */
  async createAdmin(dto: CreateAdminDto, auth: AuthContext) {
    const taken = await this.prisma.user.findUnique({ where: { email: dto.email }, select: { id: true } });
    if (taken) throw new ConflictException('An account with that email already exists.');

    const password = await hashPassword(dto.password);
    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        const { orgId, roleId } = await this.platformRole(tx);
        return tx.user.create({
          data: {
            orgId,
            email: dto.email,
            firstName: dto.firstName,
            lastName: dto.lastName,
            password,
            // Created by staff, not through sign-up: there is no confirmation email to wait for.
            emailVerifiedAt: new Date(),
            roles: { create: [{ roleId }] },
          },
          select: ADMIN_FIELDS,
        });
      });
    } catch (error) {
      rethrowPrismaError(error, 'User');
    }
    await this.audit.record({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'admin.created',
      entityType: 'user',
      entityId: created.id,
      payload: { email: created.email, name: `${created.firstName} ${created.lastName}`.trim() } as never,
    });
    return created;
  }

  /** The staff organization's Admin role, made with the organization the first time. */
  private async platformRole(tx: Prisma.TransactionClient): Promise<{ orgId: string; roleId: string }> {
    const existing = await tx.role.findFirst({
      where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } },
      select: { id: true, orgId: true },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return { orgId: existing.orgId, roleId: existing.id };

    const organization = await tx.organization.create({
      data: { name: PLATFORM_ORG_NAME, settings: { create: {} } },
    });
    const role = await tx.role.create({
      data: { ...PLATFORM_ADMIN_ROLE, permissions: [...PLATFORM_ADMIN_ROLE.permissions], orgId: organization.id },
    });
    return { orgId: organization.id, roleId: role.id };
  }
}
