import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { CreditActorType, CreditLotKind, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { BillingCatalogService } from './billing-catalog.service';
import { creditsTenthsFor, isPaused, percentLeft, reachedLevels } from './credit-math';

type Tx = Prisma.TransactionClient;

/** Kinds that belong to the billing month (or the trial): spent before anything bought or given by staff. */
export const PERIOD_KINDS: readonly CreditLotKind[] = [CreditLotKind.monthly, CreditLotKind.extra_user, CreditLotKind.trial];

/** A wait for another change to the same organization's credits, or for a connection: safe to try again. */
const RETRYABLE = new Set(['P2028', 'P2034', 'P2024']);
const ATTEMPTS = 4;
const TX_OPTIONS = { maxWait: 20_000, timeout: 30_000 } as const;

export interface GrantInput {
  orgId: string;
  kind: CreditLotKind;
  tenths: number;
  expiresAt: Date;
  /** The Stripe invoice or checkout that paid for it: the same one never grants the same kind twice. */
  stripeObjectId?: string | null;
  creditPackId?: string | null;
  /** For grants with no Stripe object (staff, the trial): the same key never grants twice. */
  idempotencyKey?: string | null;
  actorType?: CreditActorType;
  actorId?: string | null;
  reason?: string | null;
  /**
   * A new billing month (or the trial) begins with this grant: open lots of these kinds end first, and the
   * period and its 100% are set. Without it the grant is a top-up inside the current period.
   */
  newPeriod?: { start: Date; end: Date; closeKinds?: readonly CreditLotKind[] };
  /** A top-up that belongs to the plan (an upgrade's difference, an extra user): it also raises the period's 100%. */
  addsToPeriodBase?: boolean;
  now?: Date;
}

export interface GrantResult {
  /** False when this grant was already made (a repeated Stripe event, a retried request). */
  created: boolean;
  lotId: string | null;
  balanceTenths: number;
}

export interface ChargeInput {
  orgId: string;
  /** One id per message: every step's cost is added up and charged once under it. */
  chargeId: string;
  userId?: string | null;
  feature: string;
  /** The provider cost of all the message's steps, US dollars x 1,000,000. */
  costMicros: number;
  now?: Date;
}

export interface ChargeResult {
  /** False when this message was already charged. */
  created: boolean;
  creditsTenths: number;
  chargedTenths: number;
  balanceTenths: number;
  /** Reminder levels this charge reached for the first time since the last top-up. */
  reached: number[];
}

export interface CreditStatus {
  balanceTenths: number;
  /** Of the balance: this month's plan credits (or the trial's). */
  periodTenths: number;
  /** Of the balance: bought packs and credits given by staff. */
  purchasedTenths: number;
  /** The month's plan credits, extra-user credits included: the 100% reminders are measured against. */
  baseTenths: number;
  percentLeft: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** AI on RealtyVA's key is stopped for this organization right now. */
  paused: boolean;
  /** False: credits are only measured, and nothing is stopped. */
  enforced: boolean;
  /** The lowest reminder level reached since the last top-up, or null. */
  alertLevel: number | null;
  lots: { id: string; kind: CreditLotKind; grantedTenths: number; remainingTenths: number; expiresAt: string }[];
}

interface BalanceRow {
  balance_tenths: number;
  period_base_tenths: number;
  alert_cycle: number;
}

const uuid = (value: string) => Prisma.sql`${value}::uuid`;

/**
 * The credit ledger. Every change to an organization's credits (a grant, a message's use, an expiry) is one
 * database transaction that first takes that organization's balance row, so two changes never interleave,
 * and that writes the ledger row, the lot and the balance together. Each change carries an id that the
 * database keeps unique, so a retry, a second server or a repeated Stripe event cannot apply it twice.
 */
@Injectable()
export class CreditLedgerService {
  private readonly logger = new Logger(CreditLedgerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: BillingCatalogService,
  ) {}

  // ------------------------------------------------------------------ grants

  async grant(input: GrantInput): Promise<GrantResult> {
    if (!Number.isInteger(input.tenths) || input.tenths <= 0) throw new Error(`A grant must be a positive whole number of tenths, got ${input.tenths}`);
    const now = input.now ?? new Date();
    if (input.expiresAt <= now) throw new Error('A grant must expire in the future');
    return this.serialized(input.orgId, async (tx) => {
      let balance = await this.lock(tx, input.orgId, now);
      if (input.idempotencyKey) {
        const [done] = await tx.$queryRaw<{ lot_id: string }[]>`SELECT lot_id FROM credit_transactions WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`;
        if (done) return { created: false, lotId: done.lot_id, balanceTenths: balance.balance_tenths };
      }
      if (input.stripeObjectId) {
        const [done] = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM credit_lots WHERE stripe_object_id = ${input.stripeObjectId} AND kind = ${input.kind}::credit_lot_kind LIMIT 1`;
        if (done) return { created: false, lotId: done.id, balanceTenths: balance.balance_tenths };
      }

      if (input.newPeriod) {
        const kinds = input.newPeriod.closeKinds ?? PERIOD_KINDS;
        if (kinds.length) balance = await this.closeLots(tx, input.orgId, now, Prisma.sql`kind::text IN (${Prisma.join([...kinds])})`, balance);
      }

      const lotId = randomUUID();
      const after = balance.balance_tenths + input.tenths;
      await tx.$executeRaw`
        INSERT INTO credit_lots (id, organization_id, kind, granted_tenths, remaining_tenths, starts_at, expires_at, credit_pack_id, stripe_object_id, created_at)
        VALUES (${uuid(lotId)}, ${uuid(input.orgId)}, ${input.kind}::credit_lot_kind, ${input.tenths}, ${input.tenths}, ${now}, ${input.expiresAt},
                ${input.creditPackId ?? null}::uuid, ${input.stripeObjectId ?? null}, ${now})`;
      await tx.$executeRaw`
        INSERT INTO credit_transactions (id, organization_id, lot_id, kind, amount_tenths, balance_after_tenths, stripe_object_id, idempotency_key, actor_type, actor_id, reason, created_at)
        VALUES (gen_random_uuid(), ${uuid(input.orgId)}, ${uuid(lotId)}, 'grant'::credit_transaction_kind, ${input.tenths}, ${after},
                ${input.stripeObjectId ?? null}, ${input.idempotencyKey ?? null}, ${input.actorType ?? CreditActorType.system}::credit_actor_type,
                ${input.actorId ?? null}::uuid, ${input.reason ?? null}, ${now})`;
      // Every top-up starts a new round of reminders.
      if (input.newPeriod) {
        await tx.$executeRaw`
          UPDATE credit_balances SET balance_tenths = ${after}, alert_cycle = alert_cycle + 1, period_start = ${input.newPeriod.start},
                 period_end = ${input.newPeriod.end}, period_base_tenths = ${input.tenths}, updated_at = ${now}
          WHERE organization_id = ${uuid(input.orgId)}`;
      } else {
        await tx.$executeRaw`
          UPDATE credit_balances SET balance_tenths = ${after}, alert_cycle = alert_cycle + 1,
                 period_base_tenths = period_base_tenths + ${input.addsToPeriodBase ? input.tenths : 0}, updated_at = ${now}
          WHERE organization_id = ${uuid(input.orgId)}`;
      }
      return { created: true, lotId, balanceTenths: after };
    });
  }

  // ------------------------------------------------------------------ use

  /**
   * Charges one message. Its credits are worked out from the whole message's cost, rounded up once, and
   * taken from the month's credits first, then from the rest, soonest expiry first. When less is left than
   * the message cost, what is left is taken and the balance stops at 0. The charge row is written either
   * way, so usage is measured even for an organization that has no credits yet.
   */
  async charge(input: ChargeInput): Promise<ChargeResult> {
    const now = input.now ?? new Date();
    const settings = await this.catalog.settings();
    const cost = Math.max(0, Math.ceil(input.costMicros));
    const credits = creditsTenthsFor(cost, settings);
    const result = await this.serialized(input.orgId, async (tx) => {
      const balance = await this.lock(tx, input.orgId, now);
      const [done] = await tx.$queryRaw<{ credits_tenths: number; charged_tenths: number }[]>`
        SELECT credits_tenths, charged_tenths FROM credit_charges WHERE id = ${uuid(input.chargeId)}`;
      if (done) {
        return { created: false, creditsTenths: done.credits_tenths, chargedTenths: done.charged_tenths, balance, cycle: balance.alert_cycle };
      }
      // One statement: the lots to take from, in spending order, with what is taken from each; the lots,
      // the ledger rows, the balance and the charge row all change together or not at all.
      const [row] = await tx.$queryRaw<{ charged: number; balance_after: number }[]>`
        WITH lots AS (
          SELECT id, remaining_tenths AS rem,
                 COALESCE(SUM(remaining_tenths) OVER (
                   ORDER BY (CASE WHEN kind IN ('monthly', 'extra_user', 'trial') THEN 0 ELSE 1 END), expires_at, created_at, id
                   ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::int AS before
          FROM credit_lots
          WHERE organization_id = ${uuid(input.orgId)} AND closed_at IS NULL AND remaining_tenths > 0 AND starts_at <= ${now} AND expires_at > ${now}
        ),
        take AS (
          SELECT id, before, LEAST(rem, ${credits}::int - before) AS amt, rem FROM lots WHERE before < ${credits}::int
        ),
        total AS (SELECT COALESCE(SUM(amt), 0)::int AS charged FROM take),
        upd AS (
          UPDATE credit_lots l
          SET remaining_tenths = l.remaining_tenths - t.amt, closed_at = CASE WHEN l.remaining_tenths - t.amt = 0 THEN ${now}::timestamptz ELSE NULL END
          FROM take t WHERE l.id = t.id
          RETURNING l.id
        ),
        bal AS (
          UPDATE credit_balances b SET balance_tenths = b.balance_tenths - total.charged, updated_at = ${now}
          FROM total WHERE b.organization_id = ${uuid(input.orgId)}
          RETURNING b.balance_tenths AS balance_after
        ),
        led AS (
          INSERT INTO credit_transactions (id, organization_id, lot_id, kind, amount_tenths, balance_after_tenths, charge_id, cost_micros, actor_type, actor_id, created_at)
          SELECT gen_random_uuid(), ${uuid(input.orgId)}, t.id, 'usage'::credit_transaction_kind, -t.amt,
                 bal.balance_after + total.charged - t.before - t.amt, ${uuid(input.chargeId)},
                 CASE WHEN t.before = 0 THEN ${cost}::int ELSE NULL END,
                 ${input.userId ? CreditActorType.user : CreditActorType.system}::credit_actor_type, ${input.userId ?? null}::uuid, ${now}
          FROM take t, total, bal, upd WHERE upd.id = t.id
          RETURNING id
        ),
        chg AS (
          INSERT INTO credit_charges (id, organization_id, user_id, feature, cost_micros, credits_tenths, charged_tenths, created_at)
          SELECT ${uuid(input.chargeId)}, ${uuid(input.orgId)}, ${input.userId ?? null}::uuid, ${input.feature.slice(0, 40)}, ${cost}::int, ${credits}::int, total.charged, ${now}
          FROM total
          RETURNING id
        )
        SELECT total.charged, bal.balance_after, (SELECT COUNT(*) FROM led) AS rows, (SELECT COUNT(*) FROM chg) AS charges
        FROM total, bal`;
      if (!row) throw new Error(`credits of organization ${input.orgId} were not charged: no balance row`);
      const after: BalanceRow = { ...balance, balance_tenths: Number(row.balance_after) };
      return { created: true, creditsTenths: credits, chargedTenths: Number(row.charged), balance: after, cycle: balance.alert_cycle };
    });

    let reached: number[] = [];
    // An organization that never had credits has nothing to be reminded about.
    if (result.created && (result.balance.period_base_tenths > 0 || result.cycle > 0)) {
      reached = await this.recordAlerts(input.orgId, result.cycle, result.balance.balance_tenths, result.balance.period_base_tenths, settings.reminderLevels);
    }
    if (result.created && result.chargedTenths < result.creditsTenths && settings.creditsEnforced) {
      this.logger.warn(`organization ${input.orgId}: message ${input.chargeId} cost ${result.creditsTenths} tenths, only ${result.chargedTenths} were left`);
    }
    return { created: result.created, creditsTenths: result.creditsTenths, chargedTenths: result.chargedTenths, balanceTenths: result.balance.balance_tenths, reached };
  }

  /** Marks the levels the balance has reached; returns those reached for the first time since the last top-up. */
  private async recordAlerts(orgId: string, cycle: number, balanceTenths: number, baseTenths: number, levels: readonly number[]): Promise<number[]> {
    const reached = reachedLevels(balanceTenths, baseTenths, levels);
    if (!reached.length) return [];
    try {
      const rows = await this.prisma.$queryRaw<{ level: number }[]>`
        INSERT INTO credit_alerts (id, organization_id, cycle, level, balance_tenths, sent_at)
        SELECT gen_random_uuid(), ${uuid(orgId)}, ${cycle}, l, ${balanceTenths}, now() FROM unnest(${reached}::int[]) AS l
        ON CONFLICT (organization_id, cycle, level) DO NOTHING
        RETURNING level`;
      return rows.map((r) => r.level).sort((a, b) => b - a);
    } catch (error) {
      this.logger.warn(`credit reminders of organization ${orgId} not recorded: ${(error as Error).message}`);
      return [];
    }
  }

  // ------------------------------------------------------------------ expiry

  /** Ends every lot whose time is up, with an expiry row for what was left in it. Returns how many lots ended. */
  async expireDue(now = new Date(), batch = 200): Promise<number> {
    const orgs = await this.prisma.$queryRaw<{ organization_id: string }[]>`
      SELECT DISTINCT organization_id FROM credit_lots WHERE closed_at IS NULL AND expires_at <= ${now} LIMIT ${batch}`;
    let ended = 0;
    for (const { organization_id: orgId } of orgs) {
      try {
        ended += await this.serialized(orgId, async (tx) => {
          const balance = await this.lock(tx, orgId, now);
          const [open] = await tx.$queryRaw<{ n: bigint }[]>`
            SELECT COUNT(*) AS n FROM credit_lots WHERE organization_id = ${uuid(orgId)} AND closed_at IS NULL AND expires_at <= ${now}`;
          await this.closeLots(tx, orgId, now, Prisma.sql`expires_at <= ${now}`, balance);
          return Number(open?.n ?? 0);
        });
      } catch (error) {
        this.logger.error(`credits of organization ${orgId} not expired: ${(error as Error).message}`);
      }
    }
    return ended;
  }

  /** Ends the open lots that match, writing an expiry row for what each still held. The caller holds the lock. */
  private async closeLots(tx: Tx, orgId: string, now: Date, which: Prisma.Sql, balance: BalanceRow): Promise<BalanceRow> {
    const [row] = await tx.$queryRaw<{ expired: number }[]>`
      WITH due AS (
        SELECT id, remaining_tenths AS rem,
               COALESCE(SUM(remaining_tenths) OVER (ORDER BY expires_at, created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)::int AS before
        FROM credit_lots WHERE organization_id = ${uuid(orgId)} AND closed_at IS NULL AND ${which}
      ),
      upd AS (
        UPDATE credit_lots l SET remaining_tenths = 0, closed_at = ${now} FROM due d WHERE l.id = d.id RETURNING l.id
      ),
      led AS (
        INSERT INTO credit_transactions (id, organization_id, lot_id, kind, amount_tenths, balance_after_tenths, actor_type, created_at)
        SELECT gen_random_uuid(), ${uuid(orgId)}, d.id, 'expiry'::credit_transaction_kind, -d.rem, ${balance.balance_tenths}::int - d.before - d.rem, 'system'::credit_actor_type, ${now}
        FROM due d, upd WHERE upd.id = d.id AND d.rem > 0
        RETURNING id
      )
      SELECT COALESCE(SUM(rem), 0)::int AS expired, (SELECT COUNT(*) FROM led) AS rows FROM due`;
    const expired = Number(row?.expired ?? 0);
    if (expired > 0) {
      await tx.$executeRaw`UPDATE credit_balances SET balance_tenths = balance_tenths - ${expired}, updated_at = ${now} WHERE organization_id = ${uuid(orgId)}`;
    }
    return { ...balance, balance_tenths: balance.balance_tenths - expired };
  }

  /**
   * Takes credits back out of one lot: a refund of a purchase, or a correction by staff. Never more than the
   * lot still holds. The same key never takes twice.
   */
  async remove(input: { orgId: string; lotId: string; tenths: number; kind: 'refund' | 'adjustment'; idempotencyKey: string; actorId?: string | null; reason: string; now?: Date }): Promise<{ created: boolean; removedTenths: number; balanceTenths: number }> {
    if (!Number.isInteger(input.tenths) || input.tenths <= 0) throw new Error(`Credits to remove must be a positive whole number of tenths, got ${input.tenths}`);
    const now = input.now ?? new Date();
    return this.serialized(input.orgId, async (tx) => {
      const balance = await this.lock(tx, input.orgId, now);
      const [done] = await tx.$queryRaw<{ amount_tenths: number }[]>`SELECT amount_tenths FROM credit_transactions WHERE idempotency_key = ${input.idempotencyKey} LIMIT 1`;
      if (done) return { created: false, removedTenths: -Number(done.amount_tenths), balanceTenths: balance.balance_tenths };
      const [lot] = await tx.$queryRaw<{ remaining_tenths: number }[]>`
        SELECT remaining_tenths FROM credit_lots WHERE id = ${uuid(input.lotId)} AND organization_id = ${uuid(input.orgId)} AND closed_at IS NULL`;
      const take = Math.min(input.tenths, Number(lot?.remaining_tenths ?? 0));
      if (take <= 0) return { created: false, removedTenths: 0, balanceTenths: balance.balance_tenths };
      const after = balance.balance_tenths - take;
      await tx.$executeRaw`
        UPDATE credit_lots SET remaining_tenths = remaining_tenths - ${take}, closed_at = CASE WHEN remaining_tenths - ${take} = 0 THEN ${now}::timestamptz ELSE NULL END
        WHERE id = ${uuid(input.lotId)}`;
      await tx.$executeRaw`
        INSERT INTO credit_transactions (id, organization_id, lot_id, kind, amount_tenths, balance_after_tenths, idempotency_key, actor_type, actor_id, reason, created_at)
        VALUES (gen_random_uuid(), ${uuid(input.orgId)}, ${uuid(input.lotId)}, ${input.kind}::credit_transaction_kind, ${-take}, ${after}, ${input.idempotencyKey},
                'staff'::credit_actor_type, ${input.actorId ?? null}::uuid, ${input.reason}, ${now})`;
      await tx.$executeRaw`UPDATE credit_balances SET balance_tenths = ${after}, updated_at = ${now} WHERE organization_id = ${uuid(input.orgId)}`;
      return { created: true, removedTenths: take, balanceTenths: after };
    });
  }

  /** Moves the end of an organization's open trial credits, when staff change how long its trial runs. */
  async moveTrialExpiry(orgId: string, expiresAt: Date): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE credit_lots SET expires_at = ${expiresAt} WHERE organization_id = ${uuid(orgId)} AND kind = 'trial'::credit_lot_kind AND closed_at IS NULL`;
    await this.prisma.$executeRaw`
      UPDATE credit_balances b SET period_end = ${expiresAt}
      WHERE b.organization_id = ${uuid(orgId)}
        AND EXISTS (SELECT 1 FROM credit_lots l WHERE l.organization_id = b.organization_id AND l.kind = 'trial'::credit_lot_kind AND l.closed_at IS NULL)`;
  }

  // ------------------------------------------------------------------ reads

  /** What an organization has right now. Lots whose time is up count as gone, even before the job has closed them. */
  async status(orgId: string, now = new Date()): Promise<CreditStatus> {
    const [settings, lots, balance, alerts] = await Promise.all([
      this.catalog.settings(),
      this.prisma.creditLot.findMany({
        where: { orgId, closedAt: null, remainingTenths: { gt: 0 }, expiresAt: { gt: now } },
        orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, kind: true, grantedTenths: true, remainingTenths: true, expiresAt: true },
      }),
      this.prisma.creditBalance.findUnique({ where: { orgId } }),
      this.prisma.$queryRaw<{ level: number }[]>`
        SELECT MIN(a.level)::int AS level FROM credit_alerts a JOIN credit_balances b ON b.organization_id = a.organization_id AND b.alert_cycle = a.cycle
        WHERE a.organization_id = ${uuid(orgId)}`,
    ]);
    const sum = (kinds: (kind: CreditLotKind) => boolean) => lots.filter((l) => kinds(l.kind)).reduce((n, l) => n + l.remainingTenths, 0);
    const periodTenths = sum((k) => PERIOD_KINDS.includes(k));
    const purchasedTenths = sum((k) => !PERIOD_KINDS.includes(k));
    const balanceTenths = periodTenths + purchasedTenths;
    // The period's 100% only counts while that period runs.
    const inPeriod = !!balance?.periodEnd && balance.periodEnd > now;
    const baseTenths = inPeriod ? (balance?.periodBaseTenths ?? 0) : 0;
    return {
      balanceTenths,
      periodTenths,
      purchasedTenths,
      baseTenths,
      percentLeft: percentLeft(balanceTenths, baseTenths),
      periodStart: inPeriod ? (balance?.periodStart?.toISOString() ?? null) : null,
      periodEnd: inPeriod ? (balance?.periodEnd?.toISOString() ?? null) : null,
      paused: settings.creditsEnforced && isPaused(balanceTenths, baseTenths, settings.assistantPausePercent),
      enforced: settings.creditsEnforced,
      alertLevel: alerts[0]?.level ?? null,
      lots: lots.map((l) => ({ id: l.id, kind: l.kind, grantedTenths: l.grantedTenths, remainingTenths: l.remainingTenths, expiresAt: l.expiresAt.toISOString() })),
    };
  }

  /** Whether AI on RealtyVA's key may answer this organization now. Always true until credits are enforced. */
  async canSpend(orgId: string, now = new Date()): Promise<boolean> {
    const settings = await this.catalog.settings();
    if (!settings.creditsEnforced) return true;
    const [row] = await this.prisma.$queryRaw<{ balance: number; base: number }[]>`
      SELECT COALESCE((SELECT SUM(remaining_tenths) FROM credit_lots
                       WHERE organization_id = ${uuid(orgId)} AND closed_at IS NULL AND remaining_tenths > 0 AND expires_at > ${now}), 0)::int AS balance,
             COALESCE((SELECT period_base_tenths FROM credit_balances WHERE organization_id = ${uuid(orgId)} AND period_end > ${now}), 0)::int AS base`;
    return !isPaused(Number(row?.balance ?? 0), Number(row?.base ?? 0), settings.assistantPausePercent);
  }

  // ------------------------------------------------------------------ checks

  /**
   * Every balance must equal what its open lots hold, and what its ledger rows add up to. Returns the
   * organizations where it does not. With `repair`, the balance row is set back to the sum of the lots,
   * which the ledger rows and the charges are written against.
   */
  async reconcile(repair = false): Promise<{ orgId: string; balance: number; lots: number; ledger: number }[]> {
    const rows = await this.prisma.$queryRaw<{ organization_id: string; balance: number; lots: number; ledger: number }[]>`
      SELECT o.organization_id, COALESCE(b.balance_tenths, 0)::int AS balance, COALESCE(l.lots, 0)::int AS lots, COALESCE(t.ledger, 0)::int AS ledger
      FROM (SELECT organization_id FROM credit_balances UNION SELECT organization_id FROM credit_lots) o
      LEFT JOIN credit_balances b ON b.organization_id = o.organization_id
      LEFT JOIN (SELECT organization_id, SUM(remaining_tenths) AS lots FROM credit_lots WHERE closed_at IS NULL GROUP BY 1) l ON l.organization_id = o.organization_id
      LEFT JOIN (SELECT organization_id, SUM(amount_tenths) AS ledger FROM credit_transactions GROUP BY 1) t ON t.organization_id = o.organization_id
      WHERE COALESCE(b.balance_tenths, 0) <> COALESCE(l.lots, 0) OR COALESCE(b.balance_tenths, 0) <> COALESCE(t.ledger, 0)`;
    const out = rows.map((r) => ({ orgId: r.organization_id, balance: Number(r.balance), lots: Number(r.lots), ledger: Number(r.ledger) }));
    for (const bad of out) {
      this.logger.error(`credits of organization ${bad.orgId} do not add up: balance ${bad.balance}, open lots ${bad.lots}, ledger ${bad.ledger}`);
      if (!repair || bad.balance === bad.lots) continue;
      await this.serialized(bad.orgId, async (tx) => {
        await this.lock(tx, bad.orgId, new Date());
        await tx.$executeRaw`
          UPDATE credit_balances b SET balance_tenths = COALESCE((SELECT SUM(remaining_tenths) FROM credit_lots l WHERE l.organization_id = b.organization_id AND l.closed_at IS NULL), 0), updated_at = now()
          WHERE b.organization_id = ${uuid(bad.orgId)}`;
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ plumbing

  /** Takes the organization's balance row (making it first when there is none), so its credits change one at a time. */
  private async lock(tx: Tx, orgId: string, now: Date): Promise<BalanceRow> {
    const [row] = await tx.$queryRaw<BalanceRow[]>`
      INSERT INTO credit_balances (id, organization_id, balance_tenths, period_base_tenths, alert_cycle, created_at, updated_at)
      VALUES (gen_random_uuid(), ${uuid(orgId)}, 0, 0, 0, ${now}, ${now})
      ON CONFLICT (organization_id) DO UPDATE SET updated_at = credit_balances.updated_at
      RETURNING balance_tenths, period_base_tenths, alert_cycle`;
    if (!row) throw new Error(`no balance row for organization ${orgId}`);
    return { balance_tenths: Number(row.balance_tenths), period_base_tenths: Number(row.period_base_tenths), alert_cycle: Number(row.alert_cycle) };
  }

  /** One transaction on an organization's credits, tried again when it only lost a wait. */
  private async serialized<T>(orgId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.prisma.$transaction(work, TX_OPTIONS);
      } catch (error) {
        const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : null;
        if (!code || !RETRYABLE.has(code) || attempt >= ATTEMPTS) throw error;
        this.logger.warn(`credits of organization ${orgId}: ${code}, trying again (${attempt}/${ATTEMPTS - 1})`);
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt + Math.floor(Math.random() * 100)));
      }
    }
  }
}
