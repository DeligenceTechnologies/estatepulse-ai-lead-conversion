import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import type { OrganizationTrial, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { heartbeat } from '@/common/service/system-telemetry';
import { readOrgAccess, trialMode } from '@/common/utils/org-access';
import { TrialMailService } from './trial-mail.service';
import { TrialService } from './trial.service';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const BATCH = 500;

type Stamp = 'reminder7dAt' | 'reminder1dAt' | 'endedEmailAt';

/**
 * Every hour: starts the trial of organizations that use the app and have none (every customer from
 * before trials existed, and any sign-in that could not write its own), and sends the reminder
 * emails. The lock does not wait for this: it compares ends_at with the clock on each request.
 */
@Injectable()
export class TrialJobsService {
  private readonly logger = new Logger(TrialJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly trials: TrialService,
    private readonly mail: TrialMailService,
  ) {}

  @Cron('10 * * * *', { name: 'trials' })
  async run(): Promise<void> {
    if (trialMode() === 'off') return;
    heartbeat('trials', HOUR_MS);
    try {
      await this.startMissing();
      await this.grantMissingCredits();
      await this.remind();
    } catch (error) {
      this.logger.warn(`Trials: ${(error as Error).message}`);
    }
  }

  async startMissing(): Promise<void> {
    const orgs = await this.prisma.organization.findMany({
      where: { trial: null, status: 'active', users: { some: { lastLoginAt: { not: null } } } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: BATCH,
    });
    for (const { id } of orgs) await this.trials.start(id);
  }

  /** Trials still running that never got their credits: those from before credits existed, and any grant that failed. */
  async grantMissingCredits(now = new Date()): Promise<void> {
    const trials = await this.prisma.organizationTrial.findMany({
      where: { creditsGrantedAt: null, endsAt: { gt: now }, orgId: { not: null } },
      select: { orgId: true },
      orderBy: { startedAt: 'asc' },
      take: BATCH,
    });
    for (const { orgId } of trials) if (orgId) await this.trials.grantCredits(orgId);
  }

  async remind(now = new Date()): Promise<void> {
    if (!this.mail.enabled) return;
    const inOne = new Date(now.getTime() + DAY_MS);
    const inSeven = new Date(now.getTime() + 7 * DAY_MS);
    const due: Prisma.OrganizationTrialWhereInput[] = [
      { reminder7dAt: null, endsAt: { gt: inOne, lte: inSeven } },
      { reminder1dAt: null, endsAt: { gt: now, lte: inOne } },
      // Says that calls and texts are paused, so only once they really are.
      ...(trialMode() === 'enforce' ? [{ endedEmailAt: null, endsAt: { lte: now } }] : []),
    ];
    const trials = await this.prisma.organizationTrial.findMany({
      where: { orgId: { not: null }, organization: { is: { status: 'active' } }, OR: due },
      orderBy: { endsAt: 'asc' },
      take: BATCH,
    });
    for (const trial of trials) await this.remindOne(trial, now);
  }

  private async remindOne(trial: OrganizationTrial, now: Date): Promise<void> {
    const orgId = trial.orgId!;
    const left = trial.endsAt.getTime() - now.getTime();
    const stamp: Stamp = left <= 0 ? 'endedEmailAt' : left <= DAY_MS ? 'reminder1dAt' : 'reminder7dAt';
    const daysLeft = Math.max(0, Math.ceil(left / DAY_MS));
    // Not "ends in 5 days" right after being given 5 days.
    const span = trial.endsAt.getTime() - (trial.grantedAt ?? trial.startedAt).getTime();
    const tooShort = (stamp === 'reminder7dAt' && span <= 8 * DAY_MS) || (stamp === 'reminder1dAt' && span <= 2 * DAY_MS);

    // Claimed before it is sent, so two servers never both send it; given back if it could not be queued.
    const { count } = await this.prisma.organizationTrial.updateMany({ where: { id: trial.id, [stamp]: null, endsAt: trial.endsAt }, data: { [stamp]: now } });
    if (!count || tooShort) return;
    try {
      if ((await readOrgAccess(this.prisma, orgId, now)).state === 'subscribed') return;
      await this.mail.send(orgId, stamp === 'endedEmailAt' ? 'ended' : 'ending', { endsAt: trial.endsAt, trial: !trial.grantedAt, daysLeft });
    } catch (error) {
      await this.prisma.organizationTrial.updateMany({ where: { id: trial.id, [stamp]: now }, data: { [stamp]: null } }).catch(() => undefined);
      this.logger.warn(`Trial email for organization ${orgId} not queued: ${(error as Error).message}`);
    }
  }
}
