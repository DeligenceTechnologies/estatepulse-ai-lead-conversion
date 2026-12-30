import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '@/common/prisma/prisma.service';
import { StripeService } from '../services/stripe.service';
import { SubscriptionSyncService } from '../services/subscription-sync.service';
import { CreditLedgerService } from './credit-ledger.service';
import { SubscriptionCreditsService } from './subscription-credits.service';

const BATCH = 500;
/** A message is given this long to charge itself before the check does it. */
const SETTLE_GRACE_MS = 15 * 60_000;

/**
 * The credit ledger's housekeeping. Every hour: ends the lots whose time is up, and charges any message
 * whose own charge was lost (a server that stopped mid-message). Every night: checks that every balance
 * equals the sum of its lots and of its ledger rows, and says loudly when one does not.
 * Safe on several servers at once: each change takes its organization's balance row and is idempotent.
 */
@Injectable()
export class CreditJobsService {
  private readonly logger = new Logger(CreditJobsService.name);
  private readonly enabled: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: CreditLedgerService,
    config: ConfigService,
    private readonly stripe?: StripeService,
    private readonly sync?: SubscriptionSyncService,
    private readonly planCredits?: SubscriptionCreditsService,
  ) {
    this.enabled = config.get<boolean>('CREDIT_JOBS_ENABLED') !== false;
  }

  @Cron('25 * * * *', { name: 'credits-hourly' })
  async hourly(): Promise<void> {
    if (!this.enabled) return;
    try {
      const ended = await this.ledger.expireDue();
      const charged = await this.chargeMissed();
      const months = await this.grantMissedMonths();
      if (ended || charged || months) this.logger.log(`Credits: ${ended} lot(s) expired, ${charged} missed message(s) charged, ${months} missed month(s) granted`);
    } catch (error) {
      this.logger.warn(`Credits (hourly): ${(error as Error).message}`);
    }
  }

  /**
   * A paying organization whose month began without its plan credits: the invoice's webhook was lost or
   * failed. Reads its latest invoices from Stripe and grants what a paid one pays for. Once per invoice.
   */
  async grantMissedMonths(now = new Date()): Promise<number> {
    if (!this.stripe?.configured || !this.sync || !this.planCredits) return 0;
    const due = await this.prisma.$queryRaw<{ organization_id: string; stripe_subscription_id: string }[]>`
      SELECT s.organization_id, s.stripe_subscription_id
      FROM subscriptions s
      WHERE s.stripe_subscription_id IS NOT NULL
        AND s.status IN ('active', 'trialing')
        AND s.plan <> 'FREE'
        AND s.current_period_start IS NOT NULL
        AND s.current_period_end > ${now}
        -- Stripe takes about an hour to finalize and pay a renewal's invoice.
        AND s.current_period_start < ${new Date(now.getTime() - 2 * 3_600_000)}
        AND NOT EXISTS (
          SELECT 1 FROM credit_lots l
          WHERE l.organization_id = s.organization_id AND l.kind = 'monthly' AND l.created_at >= s.current_period_start - interval '2 days'
        )
      LIMIT 50`;
    let granted = 0;
    for (const row of due) {
      try {
        const list = await this.stripe.call('invoices.list', (s) => s.invoices.list({ subscription: row.stripe_subscription_id, status: 'paid', limit: 3 }));
        for (const invoice of list.data) {
          if (!invoice.id) continue;
          const synced = await this.sync.syncInvoiceById(invoice.id, 'credits.backstop');
          if (synced.orgId !== row.organization_id) continue;
          if ((await this.planCredits.forInvoice(synced, now)).granted) granted++;
        }
      } catch (error) {
        this.logger.warn(`Credits: could not check the month of organization ${row.organization_id}: ${(error as Error).message}`);
      }
    }
    return granted;
  }

  @Cron('40 3 * * *', { name: 'credits-nightly' })
  async nightly(): Promise<void> {
    if (!this.enabled) return;
    try {
      const bad = await this.ledger.reconcile(true);
      if (bad.length) this.logger.error(`Credits: ${bad.length} organization(s) did not add up and were set back to the sum of their lots`);
    } catch (error) {
      this.logger.warn(`Credits (nightly): ${(error as Error).message}`);
    }
  }

  /**
   * Messages in the usage log with no charge: their requests were recorded, and the charge at the end of the
   * message was not. Charged here from the recorded costs, under the same id, so it can never be charged twice.
   */
  async chargeMissed(now = new Date()): Promise<number> {
    const before = new Date(now.getTime() - SETTLE_GRACE_MS);
    const rows = await this.prisma.$queryRaw<{ charge_id: string; organization_id: string; user_id: string | null; feature: string; cost: bigint }[]>`
      SELECT e.charge_id, e.organization_id, (ARRAY_AGG(e.user_id ORDER BY e.created_at))[1] AS user_id,
             (ARRAY_AGG(e.feature ORDER BY e.created_at))[1] AS feature, COALESCE(SUM(e.cost_micros), 0) AS cost
      FROM ai_usage_events e
      WHERE e.charge_id IS NOT NULL AND e.status = 'SUCCESS'
        AND NOT EXISTS (SELECT 1 FROM credit_charges c WHERE c.id = e.charge_id)
      GROUP BY e.charge_id, e.organization_id
      HAVING MAX(e.created_at) < ${before}
      LIMIT ${BATCH}`;
    let charged = 0;
    for (const row of rows) {
      try {
        const result = await this.ledger.charge({ orgId: row.organization_id, chargeId: row.charge_id, userId: row.user_id, feature: row.feature, costMicros: Number(row.cost) });
        if (result.created) charged++;
      } catch (error) {
        this.logger.error(`missed message ${row.charge_id} not charged: ${(error as Error).message}`);
      }
    }
    return charged;
  }
}
