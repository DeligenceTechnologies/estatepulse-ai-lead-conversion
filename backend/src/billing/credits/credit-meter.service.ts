import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { CreditLedgerService, type ChargeResult } from './credit-ledger.service';

interface Meter {
  chargeId: string;
  orgId: string;
  userId: string | null;
  feature: string;
  costMicros: number;
  steps: number;
}

export interface StepInput {
  orgId: string;
  userId?: string | null;
  feature: string;
  /** What this one provider request cost, US dollars x 1,000,000. */
  costMicros: number;
}

/** Called with the reminder levels a charge reached for the first time since the last top-up. */
export type ReachedListener = (orgId: string, levels: number[], balanceTenths: number) => void | Promise<void>;

const scope = new AsyncLocalStorage<Meter>();

/**
 * Adds up what one message costs and charges it once. A message is everything the assistant does for one
 * thing a person sent: several model requests, with tool calls between them, and the notes on a long chat.
 * Their costs are added together and rounded up to credits a single time, when the message ends.
 *
 * Only requests on RealtyVA's own key are metered; a request on the organization's own key never reaches here.
 * Charging never fails or delays the answer: a charge that could not be written is logged, and the nightly
 * check charges it from the usage log.
 */
@Injectable()
export class CreditMeterService {
  private readonly logger = new Logger(CreditMeterService.name);
  private listener: ReachedListener | null = null;

  constructor(private readonly ledger: CreditLedgerService) {}

  /** Who is told when a balance reaches a reminder level (set once, by the module that sends reminders). */
  onReached(listener: ReachedListener): void {
    this.listener = listener;
  }

  /** Runs one message: every step inside `work` is added up, and the total is charged when it ends, however it ends. */
  async runMessage<T>(who: { orgId: string; userId?: string | null; feature: string }, work: () => Promise<T>): Promise<T> {
    // A message inside a message (should not happen) joins the outer one, so nothing is charged twice.
    if (scope.getStore()) return work();
    const meter: Meter = { chargeId: randomUUID(), orgId: who.orgId, userId: who.userId ?? null, feature: who.feature, costMicros: 0, steps: 0 };
    try {
      return await scope.run(meter, work);
    } finally {
      await this.settle(meter);
    }
  }

  /**
   * Counts one provider request and returns the id of the message it belongs to, for the usage log.
   * Outside a message it is a message of its own, charged at once.
   */
  async step(input: StepInput): Promise<string> {
    const cost = Number.isFinite(input.costMicros) && input.costMicros > 0 ? Math.ceil(input.costMicros) : 0;
    const meter = scope.getStore();
    if (meter && meter.orgId === input.orgId) {
      meter.costMicros += cost;
      meter.steps += 1;
      return meter.chargeId;
    }
    const single: Meter = { chargeId: randomUUID(), orgId: input.orgId, userId: input.userId ?? null, feature: input.feature, costMicros: cost, steps: 1 };
    await this.settle(single);
    return single.chargeId;
  }

  private async settle(meter: Meter): Promise<ChargeResult | null> {
    if (meter.steps === 0) return null;
    try {
      const result = await this.ledger.charge({ orgId: meter.orgId, chargeId: meter.chargeId, userId: meter.userId, feature: meter.feature, costMicros: meter.costMicros });
      if (result.reached.length) this.tell(meter.orgId, result.reached, result.balanceTenths);
      return result;
    } catch (error) {
      this.logger.error(`credits for message ${meter.chargeId} of organization ${meter.orgId} not charged (the hourly check will): ${(error as Error).message}`);
      return null;
    }
  }

  /** The charge is already made: a reminder that cannot be sent never undoes or hides it. */
  private tell(orgId: string, reached: number[], balanceTenths: number): void {
    const listener = this.listener;
    if (!listener) return;
    const failed = (error: unknown) => this.logger.warn(`credit reminder of organization ${orgId} not sent: ${(error as Error).message}`);
    try {
      void Promise.resolve(listener(orgId, reached, balanceTenths)).catch(failed);
    } catch (error) {
      failed(error);
    }
  }
}
