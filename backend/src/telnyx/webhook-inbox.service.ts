import { Injectable, Logger, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { heartbeat } from '@/common/service/system-telemetry';

/** One stored event, as the handler that acts on it gets it back. */
export interface InboxEvent {
  provider: string;
  eventId: string;
  eventType: string;
  orgId: string | null;
  payload: unknown;
  /**
   * A sweep's run of an event whose earlier run failed or never finished (the server stopped): part of
   * its work may already be done, so a handler that would skip an event it has seen (a stored text)
   * must finish it instead.
   */
  retry?: boolean;
}

export type InboxHandler = (event: InboxEvent) => Promise<void>;

/** How the work on an event ended: acted on, a repeat of one already taken, or failed (to be tried again). */
export type InboxResult = 'processed' | 'duplicate' | 'failed';
/** How taking an event in went: stored (act on it), a repeat of one stored (do not), or the inbox could not store it (act anyway). */
export type InboxAccept = 'stored' | 'duplicate' | 'unstored';

/** Tries in all (the first, at delivery, included); after the last a failed event is kept as dead for a person. */
export const INBOX_MAX_ATTEMPTS = 3;
/**
 * The sweep takes an event this long after it came in (time for the first run to finish), this
 * long times the tries so far after a failed try, and holds a claim this long before another
 * server may take it (a lease, for a server that stopped mid-run).
 */
export const INBOX_RETRY_AFTER_MS = 2 * 60_000;
const SWEEP_MS = 60_000;
const BATCH = 50;
/** Kept this long once acted on (they hold phone numbers and message text), and this long once dead. */
export const INBOX_KEEP_PROCESSED_DAYS = 7;
export const INBOX_KEEP_DEAD_DAYS = 30;
const DAY_MS = 86_400_000;

/**
 * The webhook inbox. A signed event that changes what happens to a lead is written here before it
 * is acted on, keyed by the provider's own event id:
 *
 * - the same event delivered twice (a provider retry, a failover URL) is dropped at the door;
 * - an event whose work threw, or never finished because the server stopped, is picked up by the
 *   sweep and run again, up to INBOX_MAX_ATTEMPTS tries, then kept as `dead` for a person to see.
 *
 * Handlers must be idempotent: the sweep may run an event whose first run is still going (it runs
 * whatever has not been marked done a while after it came in). The ones wired here are: a call's
 * hang-up locks the call row, and a text is stored under a lock on its provider id.
 *
 * Only the signature-checked event is stored, and it is never shown to users. Each server runs the
 * sweep; rows are claimed with SKIP LOCKED, so two servers never take the same one.
 */
@Injectable()
export class WebhookInboxService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(WebhookInboxService.name);
  private readonly handlers = new Map<string, InboxHandler>();
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly prisma: PrismaService) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The handler the sweep runs a stored event of this provider with. */
  register(provider: string, handler: InboxHandler): void {
    this.handlers.set(provider, handler);
  }

  /**
   * Stores the event, then acts on it with `handler`. A repeat of a stored event is not acted on.
   * Never throws: a failure is kept on the row for the sweep.
   */
  async run(event: InboxEvent, handler: InboxHandler): Promise<InboxResult> {
    const taken = await this.accept(event);
    if (taken === 'duplicate') return 'duplicate';
    return this.process(event, handler, taken);
  }

  /**
   * Stores the event (the first half of run). The webhook controller awaits this before it answers
   * the provider: once the provider has its 200 it never sends the event again, so the event must be
   * on disk by then. Never throws.
   */
  async accept(event: InboxEvent): Promise<InboxAccept> {
    let fresh: boolean;
    try {
      const { count } = await this.prisma.webhookEvent.createMany({
        data: [
          {
            provider: event.provider,
            eventId: event.eventId.slice(0, 200),
            eventType: event.eventType.slice(0, 100),
            orgId: event.orgId,
            payload: (event.payload ?? {}) as Prisma.InputJsonValue,
            nextAttemptAt: new Date(Date.now() + INBOX_RETRY_AFTER_MS),
          },
        ],
        skipDuplicates: true,
      });
      fresh = count === 1;
    } catch (error) {
      // The inbox itself is down: the event is still acted on, as before the inbox existed.
      this.logger.error(`inbox store ${event.provider} ${event.eventType} ${event.eventId}: ${(error as Error).message}`);
      return 'unstored';
    }
    if (!fresh) {
      this.logger.debug(`${event.provider} ${event.eventType} ${event.eventId} already received: ignored`);
      return 'duplicate';
    }
    return 'stored';
  }

  /** Acts on an event accept() took (the second half of run), and records how it went. Never throws. */
  process(event: InboxEvent, handler: InboxHandler, taken: Exclude<InboxAccept, 'duplicate'>): Promise<InboxResult> {
    return taken === 'stored' ? this.act(event, handler, 1, true) : this.act(event, handler, null, false);
  }

  /** Runs stored events that were not acted on, then deletes old ones. Returns how many it ran. */
  async sweep(now = new Date()): Promise<number> {
    heartbeat('webhook-inbox', SWEEP_MS);
    if (this.running) return 0;
    // Only events this server can act on: another provider's are left for a server that has its handler.
    const providers = [...this.handlers.keys()];
    if (providers.length === 0) return 0;
    this.running = true;
    let ran = 0;
    try {
      // Claimed in one statement, the try counted and a lease set up front: a server that dies
      // mid-run still uses a try, and another takes the event only once the lease has run out.
      const due = await this.prisma.$queryRaw<
        { provider: string; event_id: string; event_type: string; organization_id: string | null; payload: unknown; attempts: number }[]
      >`
        UPDATE webhook_events w
           SET status = 'processing',
               attempts = w.attempts + 1,
               next_attempt_at = ${now}::timestamptz + make_interval(secs => ${INBOX_RETRY_AFTER_MS / 1000})
          FROM (
            SELECT id FROM webhook_events
             WHERE status IN ('received', 'failed', 'processing')
               AND provider = ANY(${providers}::text[])
               AND attempts < ${INBOX_MAX_ATTEMPTS}
               AND next_attempt_at <= ${now}::timestamptz
             ORDER BY next_attempt_at
             LIMIT ${BATCH}
             FOR UPDATE SKIP LOCKED
          ) d
         WHERE w.id = d.id
        RETURNING w.provider, w.event_id, w.event_type, w.organization_id, w.payload, w.attempts`;
      for (const row of due) {
        const event: InboxEvent = { provider: row.provider, eventId: row.event_id, eventType: row.event_type, orgId: row.organization_id, payload: row.payload, retry: true };
        const handler = this.handlers.get(row.provider);
        if (!handler) continue; // claimed by provider above; kept for type safety
        this.logger.warn(`${row.provider} ${row.event_type} ${row.event_id} was not acted on; try ${row.attempts} of ${INBOX_MAX_ATTEMPTS}`);
        await this.act(event, handler, row.attempts, false);
        ran++;
      }
      // Out of tries but left as failed or processing (the last try's server stopped): dead.
      const { count: died } = await this.prisma.webhookEvent.updateMany({
        where: { provider: { in: providers }, status: { in: ['failed', 'processing'] }, attempts: { gte: INBOX_MAX_ATTEMPTS }, nextAttemptAt: { lte: now } },
        data: { status: 'dead' },
      });
      // An error line an alert can match: a dead event is something the provider told us that was never acted on.
      if (died > 0) this.logger.error(`webhook inbox: ${died} event(s) dead after ${INBOX_MAX_ATTEMPTS} tries; see webhook_events where status = 'dead'`);
      await this.prisma.webhookEvent.deleteMany({
        where: {
          OR: [
            { status: 'processed', receivedAt: { lt: new Date(now.getTime() - INBOX_KEEP_PROCESSED_DAYS * DAY_MS) } },
            { status: 'dead', receivedAt: { lt: new Date(now.getTime() - INBOX_KEEP_DEAD_DAYS * DAY_MS) } },
          ],
        },
      });
    } catch (error) {
      this.logger.error(`inbox sweep: ${(error as Error).message}`);
    } finally {
      this.running = false;
    }
    return ran;
  }

  /**
   * Acts on the event and records how it went. `attempt`: the try this is (null when the event
   * could not be stored); `uncounted`: the row has not counted this try yet (the try at delivery).
   */
  private async act(event: InboxEvent, handler: InboxHandler, attempt: number | null, uncounted: boolean): Promise<InboxResult> {
    try {
      await handler(event);
      if (attempt !== null) await this.mark(event, 'processed');
      return 'processed';
    } catch (error) {
      const message = (error as Error).message;
      this.logger.error(`${event.provider} ${event.eventType} ${event.eventId}: ${message}`);
      if (attempt !== null) await this.mark(event, attempt >= INBOX_MAX_ATTEMPTS ? 'dead' : 'failed', message, uncounted, attempt);
      if (attempt !== null && attempt >= INBOX_MAX_ATTEMPTS) this.logger.error(`webhook inbox: ${event.provider} ${event.eventType} ${event.eventId} is dead after ${attempt} tries`);
      return 'failed';
    }
  }

  private async mark(event: InboxEvent, status: 'processed' | 'failed' | 'dead', error?: string, uncounted = false, attempt = 1): Promise<void> {
    await this.prisma.webhookEvent
      .update({
        where: { provider_eventId: { provider: event.provider, eventId: event.eventId.slice(0, 200) } },
        data: {
          status,
          ...(status === 'processed' ? { processedAt: new Date(), lastError: null } : { lastError: (error ?? '').slice(0, 1000) }),
          // A failed try waits longer each time.
          ...(status === 'failed' ? { nextAttemptAt: new Date(Date.now() + INBOX_RETRY_AFTER_MS * attempt) } : {}),
          ...(uncounted ? { attempts: { increment: 1 } } : {}),
        },
      })
      .catch((e) => this.logger.error(`inbox mark ${event.eventId} ${status}: ${(e as Error).message}`));
  }
}
