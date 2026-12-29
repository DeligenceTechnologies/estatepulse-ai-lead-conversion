import { Injectable } from '@nestjs/common';
import { OutreachBatchStatus, Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import { httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { QuietHours } from '@/common/utils/quiet-hours';
import { skipDaysOf } from '@/followup/journey';
import { DEFAULT_CALL_LIMIT } from '@/telnyx/calls/call.types';
import { StrategyStoreService } from '@/telnyx/strategy-store.service';
import type { RescheduleDto } from './outreach.dto';
import { scheduledStart } from './schedule';

interface Who {
  organizationId: string;
  userId: string;
}

/** What happened to one lead of a launch, from the calls made to it since its release. */
export type LeadResult = 'talked' | 'voicemail' | 'no_answer' | 'failed' | 'calling' | 'texted' | 'waiting' | 'skipped' | 'cancelled';
/** The filters the Outreach page offers on a launch's leads. `waiting` includes a call going on now. */
export const RESULT_FILTERS = ['all', 'talked', 'voicemail', 'no_answer', 'failed', 'waiting', 'texted', 'skipped', 'cancelled', 'booked'] as const;
export type ResultFilter = (typeof RESULT_FILTERS)[number];
const PAGE = 25;

/**
 * One row per lead of the batch (aliased i), with its lead (l) and its calls since release (c), and
 * `result`: the best thing that happened. A conversation beats a voicemail, which beats no answer,
 * which beats a failed dial; no call yet but a first text sent is `texted`; nothing yet is `waiting`.
 */
const RESULT_ROWS = (orgId: string) => Prisma.sql`
  SELECT i.batch_id, i.lead_id, i.state, i.skip_reason, l.first_name, l.last_name, l.phone, l.status AS lead_status,
         coalesce(c.calls, 0)::int AS calls, c.last_call_at,
         -- Its new-lead outreach still has steps to come (isInStrategy in followup.service.ts): a text went,
         -- or a call was missed, and the next step is on its way.
         (i.state = 'released' AND NOT l.automation_paused AND l.first_contact_at IS NOT NULL
            AND l.status IN ('new', 'contacting', 'engaged')) AS in_strategy,
         CASE
           WHEN i.state = 'queued' THEN 'waiting'
           WHEN i.state = 'skipped' THEN 'skipped'
           WHEN i.state = 'cancelled' THEN 'cancelled'
           WHEN c.talked THEN 'talked'
           WHEN c.voicemail THEN 'voicemail'
           WHEN c.no_answer THEN 'no_answer'
           WHEN c.failed THEN 'failed'
           WHEN c.calls > 0 THEN 'calling'
           WHEN l.first_contact_at IS NOT NULL THEN 'texted'
           ELSE 'waiting'
         END AS result
    FROM outreach_batch_leads AS i
    JOIN leads AS l ON l.id = i.lead_id AND l.organization_id = i.organization_id
    LEFT JOIN LATERAL (
      SELECT count(*)::int AS calls,
             max(ca.created_at) AS last_call_at,
             bool_or(ca.disposition = 'connected' OR (ca.disposition IS NULL AND ca.status = 'completed')) AS talked,
             bool_or(ca.disposition = 'voicemail') AS voicemail,
             bool_or(ca.disposition IN ('no_answer', 'busy', 'rejected', 'short') OR (ca.disposition IS NULL AND ca.status = 'no_answer')) AS no_answer,
             bool_or(ca.disposition IN ('failed', 'invalid_number') OR (ca.disposition IS NULL AND ca.status = 'failed')) AS failed
        FROM calls AS ca
       WHERE ca.organization_id = i.organization_id AND ca.lead_id = i.lead_id
         AND i.released_at IS NOT NULL AND ca.created_at >= i.released_at
    ) AS c ON true
   WHERE i.organization_id = ${orgId}::uuid`;

interface Counts {
  batch_id: string;
  talked: number;
  voicemail: number;
  no_answer: number;
  failed: number;
  waiting: number;
  texted: number;
  in_progress: number;
  skipped: number;
  cancelled: number;
  booked: number;
  on_record: number;
}

interface LeadRow {
  lead_id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  lead_status: string;
  skip_reason: string | null;
  calls: number;
  last_call_at: Date | null;
  result: LeadResult;
  total: number;
}

/** The owner's view of outreach batches: what launches when, what came of it, and cancelling or moving one. */
@Injectable()
export class OutreachService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly strategies: StrategyStoreService,
    private readonly audit: AuditService,
  ) {}

  /** What the launch dialog shows: the org's zone, its contact window and its call limits. */
  async config(orgId: string) {
    const [settings, strategy] = await Promise.all([
      this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { timezone: true, maxConcurrentCalls: true, reservedCallSlots: true } }),
      this.strategies.getStrategy(orgId),
    ]);
    const guard = (strategy.guardrails ?? {}) as { respectQuietHours?: boolean; quietHours?: QuietHours; skipDays?: unknown };
    return {
      timeZone: settings?.timezone ?? 'UTC',
      quietHours: guard.respectQuietHours === false ? null : (guard.quietHours ?? null),
      /** Days of the week (0 = Sunday) nobody is contacted, on each lead's own clock; the runner skips them too. */
      skipDays: ((d) => (d.length >= 7 ? [] : d))(skipDaysOf(guard.skipDays)),
      maxConcurrentCalls: settings?.maxConcurrentCalls ?? DEFAULT_CALL_LIMIT,
      reservedCallSlots: settings?.reservedCallSlots ?? 1,
    };
  }

  /**
   * The latest launches, each named by where it came from, with what came of its leads: talked,
   * voicemail, no answer, failed, texted only, still waiting, skipped or cancelled, and how many booked.
   * `held`: approved with the launch but never added to it (do not contact, no phone to call).
   */
  async list(orgId: string) {
    const batches = await this.prisma.outreachBatch.findMany({
      where: { orgId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        mode: true,
        status: true,
        startAt: true,
        timezone: true,
        total: true,
        heldAtApproval: true,
        sourceKind: true,
        sourceName: true,
        createdAt: true,
        startedAt: true,
        completedAt: true,
        cancelledAt: true,
      },
    });
    if (batches.length === 0) return { items: [] };
    const rows = await this.prisma.$queryRaw<Counts[]>`
      WITH r AS (${RESULT_ROWS(orgId)} AND i.batch_id = ANY(${batches.map((b) => b.id)}::uuid[]))
      SELECT batch_id,
             count(*) FILTER (WHERE result = 'talked')::int AS talked,
             count(*) FILTER (WHERE result = 'voicemail')::int AS voicemail,
             count(*) FILTER (WHERE result = 'no_answer')::int AS no_answer,
             count(*) FILTER (WHERE result = 'failed')::int AS failed,
             count(*) FILTER (WHERE result IN ('waiting', 'calling'))::int AS waiting,
             count(*) FILTER (WHERE result = 'texted')::int AS texted,
             count(*) FILTER (WHERE in_strategy AND result NOT IN ('waiting', 'calling'))::int AS in_progress,
             count(*) FILTER (WHERE result = 'skipped')::int AS skipped,
             count(*) FILTER (WHERE result = 'cancelled')::int AS cancelled,
             count(*) FILTER (WHERE lead_status = 'appointment_booked')::int AS booked,
             count(*)::int AS on_record
        FROM r GROUP BY batch_id`;
    const byId = new Map(rows.map((r) => [r.batch_id, r]));
    return {
      items: batches.map(({ timezone, heldAtApproval, sourceKind, sourceName, ...b }) => {
        const p = byId.get(b.id);
        return {
          ...b,
          timeZone: timezone,
          source: { kind: sourceKind, name: sourceName },
          progress: {
            talked: p?.talked ?? 0,
            voicemail: p?.voicemail ?? 0,
            noAnswer: p?.no_answer ?? 0,
            failed: p?.failed ?? 0,
            texted: p?.texted ?? 0,
            waiting: p?.waiting ?? 0,
            // Already texted or called once, with more steps of the outreach still to come: the launch is not
            // over for them (QA M-5: the badge said Finished one minute before the AI call). Overlaps the counts above.
            inProgress: p?.in_progress ?? 0,
            skipped: p?.skipped ?? 0,
            // Approved in the same decision but never queued (do-not-contact, no dialable phone): not in the
            // launch's lead list, so counted apart.
            held: heldAtApproval,
            cancelled: p?.cancelled ?? 0,
            booked: p?.booked ?? 0,
            // A deleted lead takes its batch entry with it (cascade); the batch keeps the count it launched with.
            removed: Math.max(0, b.total - (p?.on_record ?? 0)),
          },
        };
      }),
    };
  }

  /** One launch's leads, with what came of each, filtered by result; 25 a page, the latest calls first. */
  async leads(orgId: string, batchId: string, result: ResultFilter, page: number) {
    const batch = await this.prisma.outreachBatch.findFirst({ where: { id: batchId, orgId }, select: { id: true } });
    if (!batch) throw httpError(404, 'BATCH_NOT_FOUND', 'No such outreach batch.');
    const filter =
      result === 'all'
        ? Prisma.sql`true`
        : result === 'booked'
          ? Prisma.sql`lead_status = 'appointment_booked'`
          : result === 'waiting'
            ? Prisma.sql`result IN ('waiting', 'calling')`
            : Prisma.sql`result = ${result}`;
    const rows = await this.prisma.$queryRaw<LeadRow[]>`
      WITH r AS (${RESULT_ROWS(orgId)} AND i.batch_id = ${batchId}::uuid)
      SELECT r.*, count(*) OVER ()::int AS total FROM r
       WHERE ${filter}
       ORDER BY r.last_call_at DESC NULLS LAST, r.first_name, r.lead_id
       LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`;
    return {
      items: rows.map((r) => ({
        leadId: r.lead_id,
        name: [r.first_name, r.last_name].filter(Boolean).join(' ') || 'Unnamed lead',
        phone: r.phone,
        leadStatus: r.lead_status,
        result: r.result,
        calls: r.calls,
        lastCallAt: r.last_call_at,
        skipReason: r.skip_reason,
      })),
      total: rows[0]?.total ?? 0,
      page,
      pageSize: PAGE,
    };
  }

  /**
   * Stops a batch that has not finished. Leads not yet released stay paused;
   * released ones not yet called are paused again, so the strategy stops before
   * their call. A lead already called keeps its conversation.
   */
  cancel(who: Who, batchId: string) {
    const orgId = who.organizationId;
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockBatch(tx, orgId, batchId);
      if (batch.status !== OutreachBatchStatus.pending && batch.status !== OutreachBatchStatus.running) {
        throw httpError(409, 'BATCH_NOT_CANCELLABLE', `This batch is already ${batch.status}.`);
      }
      const notStarted = await tx.$executeRaw`
        UPDATE outreach_batch_leads SET state = 'cancelled', updated_at = now()
         WHERE batch_id = ${batchId}::uuid AND organization_id = ${orgId}::uuid AND state = 'queued'`;
      const repaused = await tx.$executeRaw`
        WITH uncalled AS (
          UPDATE outreach_batch_leads AS i SET state = 'cancelled', updated_at = now()
           WHERE i.batch_id = ${batchId}::uuid AND i.organization_id = ${orgId}::uuid AND i.state = 'released'
             AND NOT EXISTS (SELECT 1 FROM calls AS c
                              WHERE c.organization_id = i.organization_id AND c.lead_id = i.lead_id AND c.created_at >= i.released_at)
          RETURNING i.lead_id
        )
        UPDATE leads AS l SET automation_paused = true, updated_at = now()
          FROM uncalled WHERE l.id = uncalled.lead_id AND l.organization_id = ${orgId}::uuid`;
      await tx.outreachBatch.updateMany({ where: { id: batchId, orgId }, data: { status: OutreachBatchStatus.cancelled, cancelledAt: new Date() } });
      await this.audit.record(
        {
          orgId,
          actorType: 'user',
          actorId: who.userId,
          action: 'outreach_batch.cancelled',
          entityType: 'outreach_batch',
          entityId: batchId,
          payload: { from: batch.status, notStarted, repaused },
        },
        tx,
      );
      return { cancelled: true as const, notStarted, repaused };
    });
  }

  /** Moves a batch that has not started yet to another time. */
  async reschedule(who: Who, batchId: string, dto: RescheduleDto) {
    const orgId = who.organizationId;
    const startAt = scheduledStart(dto.date, dto.time, dto.timeZone, new Date());
    return this.prisma.$transaction(async (tx) => {
      const batch = await this.lockBatch(tx, orgId, batchId);
      if (batch.status !== OutreachBatchStatus.pending) {
        throw httpError(409, 'BATCH_NOT_PENDING', 'Only a batch that has not started yet can be rescheduled.');
      }
      await tx.outreachBatch.updateMany({ where: { id: batchId, orgId }, data: { mode: 'scheduled', startAt, timezone: dto.timeZone } });
      await this.audit.record(
        {
          orgId,
          actorType: 'user',
          actorId: who.userId,
          action: 'outreach_batch.rescheduled',
          entityType: 'outreach_batch',
          entityId: batchId,
          payload: { from: batch.start_at.toISOString(), to: startAt.toISOString(), timeZone: dto.timeZone },
        },
        tx,
      );
      return { id: batchId, startAt, timeZone: dto.timeZone };
    });
  }

  private async lockBatch(tx: Prisma.TransactionClient, orgId: string, batchId: string) {
    const [batch] = await tx.$queryRaw<{ status: OutreachBatchStatus; start_at: Date }[]>`
      SELECT status, start_at FROM outreach_batches WHERE id = ${batchId}::uuid AND organization_id = ${orgId}::uuid FOR UPDATE`;
    if (!batch) throw httpError(404, 'BATCH_NOT_FOUND', 'No such outreach batch.');
    return batch;
  }
}
