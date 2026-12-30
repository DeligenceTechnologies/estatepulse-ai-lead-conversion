import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CreditLedgerService } from '@/billing/credits/credit-ledger.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { readOrgAccess, trialMode } from '@/common/utils/org-access';
import { forgetOrgStatus } from '@/common/utils/org-suspension';
import { TrialMailService } from '@/trial/trial-mail.service';
import { AdminDashboardService } from './admin-dashboard.service';
import type { SetAccessDto } from './dto/access.dto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_YEARS = 5;

/** RealtyVA staff giving an organization more time after its demo, or ending it. */
@Injectable()
export class AdminAccessService {
  private readonly logger = new Logger(AdminAccessService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
    private readonly mail: TrialMailService,
    @Optional() private readonly credits?: CreditLedgerService,
  ) {}

  async read(orgId: string) {
    const [access, trial] = await Promise.all([
      readOrgAccess(this.prisma, orgId),
      this.prisma.organizationTrial.findUnique({ where: { orgId }, select: { startedAt: true, endsAt: true, grantedAt: true, demoClickedAt: true } }),
    ]);
    return {
      state: access.state,
      daysLeft: access.daysLeft,
      startedAt: trial?.startedAt.toISOString() ?? null,
      endsAt: trial?.endsAt.toISOString() ?? null,
      grantedAt: trial?.grantedAt?.toISOString() ?? null,
      demoClickedAt: trial?.demoClickedAt?.toISOString() ?? null,
      /** Whether an organization whose time ended is really locked (TRIAL_MODE=enforce). */
      enforced: trialMode() === 'enforce',
    };
  }

  /** The lock opens or closes with this write: every request and send compares the date with the clock. */
  async set(orgId: string, dto: SetAccessDto, admin: AuthContext) {
    if (!UUID.test(orgId) || (await this.dashboard.staffOrgIds()).includes(orgId)) throw new NotFoundException('Organization not found.');
    const now = new Date();
    const asked = new Date(dto.endsAt);
    const latest = new Date(now);
    latest.setUTCFullYear(latest.getUTCFullYear() + MAX_YEARS);
    if (Number.isNaN(asked.getTime())) throw new BadRequestException('Pick a valid date.');
    if (asked > latest) throw new BadRequestException(`Access can be given for at most ${MAX_YEARS} years.`);
    const ending = asked <= now;
    const endsAt = ending ? now : asked;
    const notify = dto.notify !== false;

    await this.prisma.$transaction(async (tx) => {
      // The row lock keeps two admins' changes, and their audit entries, one after the other.
      const [org] = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM organizations WHERE id = ${orgId}::uuid FOR UPDATE`;
      if (!org) throw new NotFoundException('Organization not found.');
      const before = await tx.organizationTrial.findUnique({ where: { orgId }, select: { endsAt: true } });
      const data = {
        endsAt,
        grantedAt: now,
        // The reminders start over for the new date.
        reminder7dAt: null,
        reminder1dAt: null,
        // Ended without telling them: no "has ended" email later either.
        endedEmailAt: ending && !notify ? now : null,
      };
      await tx.organizationTrial.upsert({ where: { orgId }, create: { orgId, startedAt: now, ...data }, update: data });
      await tx.auditLog.create({
        data: {
          orgId,
          actorType: 'user',
          actorId: admin.userId,
          action: ending ? 'organization.access_ended' : 'organization.access_given',
          entityType: 'organization',
          entityId: orgId,
          payload: { from: before?.endsAt.toISOString() ?? null, to: endsAt.toISOString(), by: 'realtyva_staff' },
        },
      });
    });
    forgetOrgStatus(orgId);
    // The trial's credits end when the access does.
    await this.credits?.moveTrialExpiry(orgId, endsAt).catch((error) => this.logger.warn(`Trial credits of organization ${orgId} not moved: ${(error as Error).message}`));
    this.logger.log(`Access of organization ${orgId} set to end ${endsAt.toISOString()} by admin ${admin.userId}`);

    // An ending is emailed by the hourly job (only while the lock is on), like any other.
    let emailed = 0;
    let emailProblem: string | null = null;
    if (notify && !ending) {
      if (!this.mail.enabled) emailProblem = 'Email is not set up on the server, so nobody was emailed.';
      else {
        try {
          emailed = await this.mail.send(orgId, 'granted', { endsAt, trial: false });
        } catch (error) {
          this.logger.error(`Access email for organization ${orgId} not queued: ${(error as Error).message}`);
          emailProblem = 'The email could not be sent.';
        }
      }
    }
    return { access: await this.read(orgId), emailed, emailProblem };
  }
}
