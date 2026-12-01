import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { CrmOutboxKind, CrmOutboxStatus, Prisma, type CrmOutbox } from '@prisma/client';
import { AirtableApiError } from '@/airtable/types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CrmContactsService } from './crm-contacts.service';
import { CrmApiError } from './types';

/** How often this server looks for changes to deliver; a new change is also delivered at once (nudge). */
const SWEEP_MS = 15_000;
/** Rows claimed per pass. */
const BATCH = 20;
/** A row left in "sending" this long belonged to a server that stopped mid-call; it is tried again. */
const SENDING_STALE_MS = 5 * 60_000;
/** A change that keeps failing for a passing reason is given up after this many tries. */
export const MAX_ATTEMPTS = 8;
/** First retry delay; doubles each attempt. */
const BACKOFF_MS = 30_000;

type Fields = Record<string, string | null>;
const fieldsOf = (payload: Prisma.JsonValue): Fields => ((payload as { fields?: Fields } | null)?.fields ?? {}) as Fields;

/** What to do with a failed delivery. */
export type Verdict = { retry: true; afterMs: number } | { retry: false; code: string; message: string };

/**
 * Delivers the CRM changes Ask EstatePulse was approved to make (crm_outbox),
 * in the server process, like the bulk runner: the table is the queue, a row is
 * claimed by moving it from pending to sending, so only one server sends it.
 *
 * For one contact, pending field changes are collapsed into the newest before
 * sending: two quick edits are one write, and the later value wins.
 *
 * No echo bookkeeping is needed here. A change we write comes back through the
 * CRM's webhook or poll like anyone's edit; the CRM and Airtable syncs apply it
 * to the lead (which is what the user wanted) or drop it as unchanged, and
 * neither pushes a value it just read back out, so no loop forms.
 */
@Injectable()
export class CrmOutboxRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(CrmOutboxRunner.name);
  private sweeper: NodeJS.Timeout | null = null;
  private draining: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly contacts: CrmContactsService,
  ) {}

  onApplicationBootstrap(): void {
    this.sweeper = setInterval(() => this.nudge(), SWEEP_MS);
    this.sweeper.unref?.();
    this.nudge();
  }

  onModuleDestroy(): void {
    if (this.sweeper) clearInterval(this.sweeper);
  }

  /** Delivers what is due, now; a call while a pass is running runs one more pass after it. */
  nudge(): void {
    if (this.draining) {
      this.again = true;
      return;
    }
    this.draining = this.drain()
      .catch((e) => this.logger.error(`CRM outbox pass failed: ${(e as Error)?.stack ?? String(e)}`))
      .finally(() => {
        this.draining = null;
        if (this.again) {
          this.again = false;
          this.nudge();
        }
      });
  }

  async drain(): Promise<void> {
    await this.prisma.crmOutbox.updateMany({
      where: { status: CrmOutboxStatus.sending, lockedAt: { lt: new Date(Date.now() - SENDING_STALE_MS) } },
      data: { status: CrmOutboxStatus.pending, lockedAt: null },
    });
    for (;;) {
      const due = await this.prisma.crmOutbox.findMany({
        where: { status: CrmOutboxStatus.pending, availableAt: { lte: new Date() } },
        orderBy: { createdAt: 'asc' },
        take: BATCH,
        select: { id: true },
      });
      if (due.length === 0) return;
      for (const { id } of due) await this.deliverOne(id);
      if (due.length < BATCH) return;
    }
  }

  /** Claims one row and sends it. Exposed for the integration test. */
  async deliverOne(id: string): Promise<void> {
    const claimed = await this.prisma.crmOutbox.updateMany({
      where: { id, status: CrmOutboxStatus.pending },
      data: { status: CrmOutboxStatus.sending, lockedAt: new Date() },
    });
    if (claimed.count === 0) return;
    const row = await this.prisma.crmOutbox.findUniqueOrThrow({ where: { id } });

    if (row.kind === CrmOutboxKind.set_fields && (await this.collapseInto(row))) return;

    const source = await this.contacts.source(row.orgId, row.leadSourceId);
    if (!source) return this.finish(row, { retry: false, code: 'CRM_DISCONNECTED', message: 'The CRM is no longer connected, so the change was not sent.' });
    if (source.writeRefusal) return this.finish(row, { retry: false, code: 'CRM_WRITE_REFUSED', message: source.writeRefusal });

    try {
      const api = this.contacts.mustApi(source);
      const key = { idempotencyKey: row.idempotencyKey };
      const result =
        row.kind === CrmOutboxKind.set_fields
          ? await this.contacts.withToken(row.orgId, source, (t) => api.setFields(t, source.scope, row.externalId, fieldsOf(row.payload), key)).then(() => ({}))
          : await this.contacts.withToken(row.orgId, source, (t) => {
              const note = row.payload as { body: string; occurredAt: string };
              return api.addNote(t, source.scope, row.externalId, { body: note.body, occurredAt: new Date(note.occurredAt) }, key);
            });
      await this.prisma.crmOutbox.update({
        where: { id: row.id },
        data: { status: CrmOutboxStatus.delivered, deliveredAt: new Date(), lockedAt: null, errorCode: null, errorMessage: null, result: result as Prisma.InputJsonValue },
      });
    } catch (e) {
      await this.finish(row, verdictOf(e, row.attempts + 1, source.name));
      if (!(e instanceof CrmApiError || e instanceof AirtableApiError)) this.logger.error(`CRM outbox ${row.id} failed: ${(e as Error)?.stack ?? String(e)}`);
    }
  }

  /**
   * Hands this row's fields to the newest pending change for the same contact,
   * which then carries both (its own values winning), and closes this one as
   * superseded. True when it did, so this row is not sent.
   */
  private async collapseInto(row: CrmOutbox): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const newer = await tx.crmOutbox.findFirst({
        where: {
          orgId: row.orgId,
          leadSourceId: row.leadSourceId,
          externalId: row.externalId,
          kind: CrmOutboxKind.set_fields,
          status: CrmOutboxStatus.pending,
          createdAt: { gt: row.createdAt },
        },
        orderBy: { createdAt: 'desc' },
      });
      if (!newer) return false;
      await tx.crmOutbox.update({ where: { id: newer.id }, data: { payload: { fields: { ...fieldsOf(row.payload), ...fieldsOf(newer.payload) } } } });
      await tx.crmOutbox.update({ where: { id: row.id }, data: { status: CrmOutboxStatus.superseded, lockedAt: null, result: { supersededBy: newer.id } } });
      return true;
    });
  }

  private async finish(row: CrmOutbox, verdict: Verdict): Promise<void> {
    const attempts = row.attempts + 1;
    if (verdict.retry) {
      await this.prisma.crmOutbox.update({
        where: { id: row.id },
        data: { status: CrmOutboxStatus.pending, attempts, lockedAt: null, availableAt: new Date(Date.now() + verdict.afterMs), errorCode: 'RETRYING' },
      });
      return;
    }
    await this.prisma.crmOutbox.update({
      where: { id: row.id },
      data: { status: CrmOutboxStatus.failed, attempts, lockedAt: null, errorCode: verdict.code, errorMessage: verdict.message.slice(0, 500) },
    });
  }
}

/**
 * A failure that may pass (rate limit, outage, a token to refresh) is tried
 * again with backoff until MAX_ATTEMPTS; a refusal is final. A connection that
 * needs reconnecting is already marked so by the token helper, which also stops
 * the sync for it.
 */
export function verdictOf(e: unknown, attempt: number, name: string): Verdict {
  const backoff = BACKOFF_MS * 2 ** (attempt - 1);
  const giveUp = (code: string, message: string): Verdict => ({ retry: false, code, message });
  if (e instanceof CrmApiError || e instanceof AirtableApiError) {
    switch (e.kind) {
      case 'RATE_LIMITED':
      case 'UNAVAILABLE':
      case 'UNAUTHORIZED':
        return attempt >= MAX_ATTEMPTS ? giveUp('CRM_UNAVAILABLE', `${name} kept failing; the change was not sent.`) : { retry: true, afterMs: Math.max(backoff, e.retryAfterMs ?? 0) };
      case 'REAUTH':
      case 'SCOPE_MISSING':
        return giveUp('CRM_REAUTH_REQUIRED', `${name} needs to be reconnected to allow edits; the change was not sent.`);
      case 'NOT_FOUND':
        return giveUp('CRM_NOT_FOUND', `${name} no longer has that record; the change was not sent.`);
      default:
        return giveUp('CRM_REFUSED', `${name} refused the change: ${e.message.slice(0, 200)}`);
    }
  }
  return attempt >= MAX_ATTEMPTS ? giveUp('CRM_FAILED', 'The change could not be sent.') : { retry: true, afterMs: backoff };
}
