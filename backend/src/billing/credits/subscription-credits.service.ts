import { Injectable, Logger } from '@nestjs/common';
import { PAID_ACCESS_STATUSES } from '../billing.constants';
import { BillingRepository } from '../billing.repository';
import { BillingCatalogService } from './billing-catalog.service';
import { CreditLedgerService } from './credit-ledger.service';
import { prorateTenths } from './credit-math';

const DAY_MS = 86_400_000;
/** An invoice this much older than the current billing month belongs to an earlier month. */
const OLD_INVOICE_MS = 2 * DAY_MS;

/** What of a Stripe invoice decides the credits it pays for. Read from Stripe, never from the browser. */
export interface PaidInvoice {
  orgId: string;
  stripeInvoiceId: string;
  stripeSubscriptionId: string | null;
  /** Stripe's: draft | open | paid | uncollectible | void. */
  status: string;
  /** Stripe's billing_reason: subscription_create, subscription_cycle, subscription_update, manual … */
  billingReason: string | null;
  issuedAt: Date;
}

export type InvoiceCredits =
  | { granted: true; tenths: number; why: 'new_month' | 'upgrade' }
  | { granted: false; why: string };

/**
 * The plan's AI credits, given when Stripe says an invoice is paid: payment first, credits after.
 *  - The first invoice of a subscription and each month's renewal start a new month: what was left of the
 *    last month (or of the free trial) ends, and the plan's credits are granted until the month ends.
 *  - The invoice of an upgrade grants the difference between the two plans for the days that are left.
 * One invoice grants once, however often Stripe sends it. The amount is the plan's at the moment the
 * invoice is paid, so a change to a plan's credits reaches each customer at their next billing month.
 */
@Injectable()
export class SubscriptionCreditsService {
  private readonly logger = new Logger('BillingCredits');

  constructor(
    private readonly repo: BillingRepository,
    private readonly catalog: BillingCatalogService,
    private readonly ledger: CreditLedgerService,
  ) {}

  /** Call after the subscription itself has been synced from Stripe, so its plan and month are current. */
  async forInvoice(invoice: PaidInvoice, now = new Date()): Promise<InvoiceCredits> {
    if (invoice.status !== 'paid') return { granted: false, why: 'the invoice is not paid' };
    if (!invoice.stripeSubscriptionId) return { granted: false, why: 'not a subscription invoice' };
    const row = await this.repo.findByOrg(invoice.orgId);
    if (!row || row.stripeSubscriptionId !== invoice.stripeSubscriptionId) return { granted: false, why: 'not the current subscription' };
    if (!PAID_ACCESS_STATUSES.includes(row.status)) return { granted: false, why: `the subscription is ${row.status}` };
    const { currentPeriodStart: start, currentPeriodEnd: end } = row;
    if (!start || !end || end <= now) return { granted: false, why: 'the billing month is over or unknown' };

    const plan = await this.catalog.plan(row.plan);
    const planTenths = plan.limits.monthlyCreditsTenths;
    const reason = invoice.billingReason;

    if (reason === 'subscription_create' || reason === 'subscription_cycle') {
      if (invoice.issuedAt.getTime() < start.getTime() - OLD_INVOICE_MS) return { granted: false, why: 'an invoice of an earlier month' };
      if (planTenths <= 0) return { granted: false, why: 'the plan has no credits' };
      const result = await this.ledger.grant({
        orgId: invoice.orgId,
        kind: 'monthly',
        tenths: planTenths,
        expiresAt: end,
        stripeObjectId: invoice.stripeInvoiceId,
        newPeriod: { start, end },
        reason: `${plan.name} plan: ${reason === 'subscription_create' ? 'first month' : 'monthly renewal'}`,
        now,
      });
      if (!result.created) return { granted: false, why: 'already granted for this invoice' };
      this.logger.log(`Organization ${invoice.orgId}: ${planTenths / 10} credits for ${plan.name} (${invoice.stripeInvoiceId})`);
      return { granted: true, tenths: planTenths, why: 'new_month' };
    }

    if (reason === 'subscription_update') {
      // An upgrade: the month's 100% so far is what the old plan (and anything added since) gave.
      const { baseTenths } = await this.ledger.status(invoice.orgId);
      const tenths = prorateTenths(planTenths - baseTenths, now, start, end);
      if (tenths <= 0) return { granted: false, why: 'no more credits than the month already has' };
      const result = await this.ledger.grant({
        orgId: invoice.orgId,
        kind: 'monthly',
        tenths,
        expiresAt: end,
        stripeObjectId: invoice.stripeInvoiceId,
        addsToPeriodBase: true,
        reason: `Upgrade to ${plan.name}: credits for the rest of the month`,
        now,
      });
      if (!result.created) return { granted: false, why: 'already granted for this invoice' };
      this.logger.log(`Organization ${invoice.orgId}: ${tenths / 10} credits for the upgrade to ${plan.name} (${invoice.stripeInvoiceId})`);
      return { granted: true, tenths, why: 'upgrade' };
    }

    return { granted: false, why: `billing reason ${reason ?? 'unknown'} grants no credits` };
  }
}
