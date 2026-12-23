import { createHmac } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PLATFORM_ADMIN_PERMISSION } from '@/admin/platform-admin';
import { PrismaService } from '@/common/prisma/prisma.service';
import { readOrgAccess, trialMode } from '@/common/utils/org-access';
import { forgetOrgStatus } from '@/common/utils/org-suspension';

const DAY_MS = 86_400_000;

/** Starts each organization's free month and answers how much of it is left. */
@Injectable()
export class TrialService {
  private readonly logger = new Logger(TrialService.name);
  readonly days: number;
  private readonly hashKey: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.days = Number(config.get('TRIAL_DAYS') ?? 30);
    this.hashKey = config.get<string>('JWT_REFRESH_SECRET') ?? '';
  }

  /**
   * Starts the free trial, once, at the first sign-in. Safe to call on every sign-in and from
   * several servers at once: the unique organization_id decides. Never throws: a sign-in must not
   * fail over this, and TrialJobsService picks up whatever was missed within the hour.
   */
  async start(orgId: string): Promise<void> {
    if (trialMode() === 'off') return;
    try {
      if (await this.prisma.organizationTrial.findUnique({ where: { orgId }, select: { id: true } })) return;
      const org = await this.prisma.organization.findUnique({
        where: { id: orgId },
        select: {
          createdAt: true,
          roles: { where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } }, select: { id: true }, take: 1 },
          users: {
            where: { roles: { some: { role: { isSystem: true } } } },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            select: { email: true, phone: true },
            take: 1,
          },
        },
      });
      // RealtyVA's own staff organization has no trial.
      if (!org || org.roles.length) return;

      const [owner] = org.users;
      const ownerEmailHash = this.hash('email', owner?.email.trim().toLowerCase());
      const ownerPhoneHash = this.hash('phone', phoneDigits(owner?.phone));
      const startedAt = new Date();
      let endsAt = new Date(startedAt.getTime() + this.days * DAY_MS);

      // The same owner (email or phone) signing up again carries on with the time they had, not a new month.
      // Only for organizations made after that trial began: one that was already here gets its own.
      const same = [...(ownerEmailHash ? [{ ownerEmailHash }] : []), ...(ownerPhoneHash ? [{ ownerPhoneHash }] : [])];
      const earlier = same.length
        ? await this.prisma.organizationTrial.findFirst({
            where: { startedAt: { lt: org.createdAt }, OR: same },
            orderBy: { endsAt: 'desc' },
            select: { id: true, endsAt: true },
          })
        : null;
      if (earlier && earlier.endsAt < endsAt) endsAt = earlier.endsAt;

      const { count } = await this.prisma.organizationTrial.createMany({
        data: [{ orgId, startedAt, endsAt, ownerEmailHash, ownerPhoneHash }],
        skipDuplicates: true,
      });
      if (count) {
        forgetOrgStatus(orgId);
        this.logger.log(`Trial of organization ${orgId} runs until ${endsAt.toISOString()}${earlier ? ` (same owner as trial ${earlier.id})` : ''}`);
      }
    } catch (error) {
      this.logger.warn(`Could not start the trial of organization ${orgId}: ${(error as Error).message}`);
    }
  }

  /** What the app shows: the state, the days left, and whether changes are refused right now. */
  async summary(orgId: string) {
    const mode = trialMode();
    if (mode === 'off') return { state: 'none' as const, endsAt: null, daysLeft: null, locked: false };
    const access = await readOrgAccess(this.prisma, orgId);
    return {
      state: access.state,
      endsAt: access.endsAt?.toISOString() ?? null,
      daysLeft: access.daysLeft,
      locked: access.state === 'ended' && mode === 'enforce',
    };
  }

  async demoClicked(orgId: string): Promise<void> {
    await this.prisma.organizationTrial.updateMany({ where: { orgId }, data: { demoClickedAt: new Date() } });
  }

  /** Keyed, so the stored value cannot be turned back into an email or phone by trying them all. */
  private hash(kind: string, value: string | null | undefined): string | null {
    return value && this.hashKey ? createHmac('sha256', this.hashKey).update(`trial:${kind}:${value}`).digest('hex') : null;
  }
}

/** The digits of a real-looking number; anything shorter would match strangers. */
function phoneDigits(phone: string | null | undefined): string | null {
  const digits = phone?.replace(/\D/g, '') ?? '';
  return digits.length >= 8 ? digits : null;
}
