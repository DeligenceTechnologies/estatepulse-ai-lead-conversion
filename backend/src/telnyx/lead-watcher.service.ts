import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IntegrationProvider, IntegrationStatus, LeadStatus } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { IN_STRATEGY_STATUSES } from '@/lead/lead-status';
import { EngineService, LEFT_STRATEGY } from './engine.service';
import { MAY_CONTACT } from '@/lead/consent';
import { contactOnly } from './destinations';
import { heartbeat } from '@/common/service/system-telemetry';

const NEW_LEADS_PER_TICK = 10;

/**
 * Starts the outreach strategy for new leads of every organization with an
 * active Telnyx account, resumes in-flight leads this instance is not running
 * (after a restart, or a claim whose start failed), and parks leads whose
 * strategy stalled for longer than it could resume. Off unless STRATEGY_ENGINE
 * is set, because it calls and texts real people.
 */
@Injectable()
export class LeadWatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('LeadWatcher');
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly engine: EngineService,
    private readonly config: ConfigService<IntegrationEnv, true>,
  ) {}

  onModuleInit(): void {
    if (!this.config.get('STRATEGY_ENGINE', { infer: true })) {
      this.logger.log('disabled (set STRATEGY_ENGINE=true to contact new leads automatically)');
      return;
    }
    const only = contactOnly();
    if (only) this.logger.warn(`TEST MODE: the AI contacts only ${only.numbers.length} number(s) from CONTACT_ONLY_NUMBERS; every other lead is left alone`);
    const intervalMs = this.config.get('ENGINE_POLL_MS', { infer: true });
    this.timer = setInterval(() => void this.poll(), intervalMs);
    this.timer.unref();
    void this.poll();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private staleBefore(): Date {
    return new Date(Date.now() - this.config.get('STRATEGY_STALE_MS', { infer: true }));
  }

  private async poll(): Promise<void> {
    heartbeat('new-lead-watcher', this.config.get('ENGINE_POLL_MS', { infer: true }));
    if (this.running) return;
    this.running = true;
    try {
      const orgs = await this.prisma.integration.findMany({
        where: { provider: IntegrationProvider.telnyx, status: IntegrationStatus.active },
        select: { orgId: true },
        distinct: ['orgId'],
      });
      for (const { orgId } of orgs) {
        // Never a lead who withdrew consent (one typed in by hand without consent is already paused for consent review).
        // Test mode (CONTACT_ONLY_NUMBERS): only leads on the test numbers; every other lead is left as it is.
        const only = contactOnly();
        const workable = { orgId, automationPaused: false, needsReview: false, dncStatus: false, ...MAY_CONTACT, ...(only ? { normalizedPhone: { in: only.numbers } } : {}) };
        // Every poll, not only the first: a lead whose start failed after its claim is claimed but not
        // running. resume() skips the steps already logged and leads that left the strategy.
        const inFlight = await this.prisma.lead.findMany({
          where: { ...workable, status: { in: IN_STRATEGY_STATUSES }, firstContactAt: { gte: this.staleBefore() } },
          select: { id: true },
          take: 200,
        });
        for (const lead of inFlight) {
          if (!this.engine.isRunning(lead.id)) await this.engine.resume(orgId, lead.id);
        }
        const fresh = await this.prisma.lead.findMany({
          where: { ...workable, status: LeadStatus.new, firstContactAt: null },
          select: { id: true },
          take: NEW_LEADS_PER_TICK,
        });
        for (const lead of fresh) await this.engine.enroll(orgId, lead.id);
        // Left out here, not only in finalizeAbandoned: a lead that left the strategy and is engaged again
        // (a reply or a talk during follow-up) is not stalled, and would take these places every poll.
        const stranded = await this.prisma.lead.findMany({
          where: { ...workable, status: { in: IN_STRATEGY_STATUSES }, firstContactAt: { not: null, lt: this.staleBefore() }, NOT: { events: { some: LEFT_STRATEGY } } },
          select: { id: true },
          take: 10,
        });
        for (const lead of stranded) await this.engine.finalizeAbandoned(orgId, lead.id);
      }
    } catch (error) {
      this.logger.error(`poll error: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
  }
}
