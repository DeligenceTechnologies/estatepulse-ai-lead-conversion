import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '@/common/prisma/prisma.service';
import { heartbeat } from '@/common/service/system-telemetry';

const BATCH = 5_000;
/** At most this many batches a night per table; whatever is left goes the next night. */
const MAX_BATCHES = 400;

/**
 * Deletes old page views and security events every night, in small batches so no lock is held for
 * long. Kept SITE_VISIT_KEEP_DAYS / SECURITY_EVENT_KEEP_DAYS (default 180: a 90-day range and the
 * 90 days it is compared with).
 */
@Injectable()
export class SiteActivityRetentionService {
  private readonly logger = new Logger(SiteActivityRetentionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  @Cron('40 3 * * *', { name: 'site-activity-prune' })
  async prune(): Promise<void> {
    heartbeat('site-activity-prune', 24 * 3600_000);
    await this.pruneTable('site_visits', this.days('SITE_VISIT_KEEP_DAYS'));
    await this.pruneTable('security_events', this.days('SECURITY_EVENT_KEEP_DAYS'));
  }

  private days(name: string): number {
    const n = Number(this.config.get(name) ?? 180);
    return Number.isInteger(n) && n >= 7 ? n : 180;
  }

  private async pruneTable(table: 'site_visits' | 'security_events', days: number): Promise<void> {
    const before = new Date(Date.now() - days * 86_400_000);
    let total = 0;
    try {
      for (let i = 0; i < MAX_BATCHES; i++) {
        const n =
          table === 'site_visits'
            ? await this.prisma.$executeRaw`DELETE FROM site_visits WHERE id IN (SELECT id FROM site_visits WHERE created_at < ${before} LIMIT ${BATCH})`
            : await this.prisma.$executeRaw`DELETE FROM security_events WHERE id IN (SELECT id FROM security_events WHERE created_at < ${before} LIMIT ${BATCH})`;
        total += n;
        if (n < BATCH) break;
      }
      if (total) this.logger.log(`Pruned ${total} rows from ${table} older than ${days} days`);
    } catch (error) {
      this.logger.warn(`Pruning ${table} failed: ${(error as Error).message}`);
    }
  }
}
