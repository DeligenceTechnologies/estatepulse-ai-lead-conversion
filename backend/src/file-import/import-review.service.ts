import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeadSourceProvider, type Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { liveReviewReasons } from '@/lead/review-reasons';
import { fromSource, outreachRequest, savesOnly, type OutreachChoice } from '@/outreach/batches';
import { IMPORT_REASONS_SPENT_ON_DECISION, approveImportRows, notDecided } from './approval';
import type { ReviewQueryDto } from './dto/review.dto';

export const REJECTED_REASON = 'Rejected at import review';

/** Who decides: the signed-in owner. */
export interface ReviewIdentity {
  organizationId: string;
  userId: string;
}

/** The owner's decisions on imported rows: list what waits, approve, reject. */
@Injectable()
export class ImportReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<IntegrationEnv, true>,
  ) {}

  async list(orgId: string, q: ReviewQueryDto) {
    const limit = q.limit ?? 50;
    const cursor = decodeCursor(q.cursor);
    const scope: Prisma.ImportRowWhereInput = {
      orgId,
      reviewState: q.state ?? 'pending',
      leadId: { not: null },
      leadSource: { provider: LeadSourceProvider.FILE_UPLOAD },
      ...(q.sourceId ? { leadSourceId: q.sourceId } : {}),
    };
    const rows = await this.prisma.importRow.findMany({
      where: { ...scope, ...(cursor ? { OR: [{ createdAt: { lt: cursor.t } }, { createdAt: cursor.t, id: { lt: cursor.id } }] } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        id: true,
        rowNumber: true,
        createdAt: true,
        reviewedAt: true,
        leadSource: { select: { id: true, name: true } },
        lead: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            phoneValid: true,
            email: true,
            emailValid: true,
            timezone: true,
            location: true,
            timeline: true,
            minBudget: true,
            maxBudget: true,
            bedrooms: true,
            motivation: true,
            // Whatever the mapping kept as an extra field, so the details panel shows every mapped column.
            customFields: true,
            dncStatus: true,
            reviewReasons: true,
          },
        },
      },
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const total = cursor ? undefined : await this.prisma.importRow.count({ where: scope });
    return {
      items: page.map((r) => ({
        rowId: r.id,
        rowNumber: r.rowNumber,
        missing: false,
        importedAt: r.createdAt,
        reviewedAt: r.reviewedAt,
        source: { id: r.leadSource.id, name: r.leadSource.name, kind: 'file_upload' as const },
        // An uploaded file is read once: a row is corrected in the file and uploaded again, not edited here.
        edit: null,
        lead: r.lead
          ? {
              id: r.lead.id,
              firstName: r.lead.firstName,
              lastName: r.lead.lastName,
              phone: r.lead.phone,
              phoneValid: r.lead.phoneValid,
              email: r.lead.email,
              emailValid: r.lead.emailValid,
              timezone: r.lead.timezone,
              customFields: (r.lead.customFields ?? {}) as Record<string, unknown>,
              location: r.lead.location,
              timeline: r.lead.timeline,
              minBudget: r.lead.minBudget === null ? null : Number(r.lead.minBudget),
              maxBudget: r.lead.maxBudget === null ? null : Number(r.lead.maxBudget),
              bedrooms: r.lead.bedrooms,
              motivation: r.lead.motivation,
              dncStatus: r.lead.dncStatus,
              // A reason the lead has outgrown (a phone since corrected) would otherwise hold a row back.
              reviewReasons: liveReviewReasons(r.lead),
            }
          : null,
      })),
      nextCursor: rows.length > limit && last ? encodeCursor(last.createdAt, last.id) : null,
      ...(total === undefined ? {} : { total }),
    };
  }

  /** With scheduling on, the approved leads launch through an outreach batch: now, or at the owner's chosen time. */
  async approve(who: ReviewIdentity, rowIds: string[], choice?: OutreachChoice) {
    const by = { userId: who.userId };
    // Save without calling: approved into Leads, nobody called (Leads → Saved only).
    if (savesOnly(choice)) return this.prisma.$transaction((tx) => approveImportRows(tx, this.audit, who.organizationId, rowIds, by, undefined, true));
    const enabled = this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true });
    // Named after the file the rows came from; rows of several files at once say so.
    const files = await this.prisma.importRow.findMany({
      where: { id: { in: rowIds }, orgId: who.organizationId },
      select: { leadSource: { select: { name: true } } },
      distinct: ['leadSourceId'],
      take: 2,
    });
    const name = files.length === 1 ? (files[0].leadSource?.name ?? null) : null;
    const outreach = fromSource(await outreachRequest(this.prisma, enabled, who.organizationId, by, choice), { kind: 'import_review', name });
    return this.prisma.$transaction((tx) => approveImportRows(tx, this.audit, who.organizationId, rowIds, by, outreach));
  }

  /** A rejected row's lead is closed and kept paused, and stays out of every lead list. */
  reject(who: ReviewIdentity, rowIds: string[]) {
    const orgId = who.organizationId;
    return this.prisma.$transaction(async (tx) => {
      const decided = await tx.$queryRaw<{ id: string; lead_id: string | null }[]>`
        UPDATE import_rows
           SET review_state = 'rejected', reviewed_by = ${who.userId}::uuid, reviewed_at = now(), updated_at = now()
         WHERE organization_id = ${orgId}::uuid AND id = ANY(${rowIds}::uuid[]) AND review_state = 'pending'
        RETURNING id, lead_id`;
      const leadIds = decided.map((d) => d.lead_id).filter((id): id is string => !!id);
      if (leadIds.length) {
        await tx.$executeRaw`
          UPDATE leads
             SET status = 'closed',
                 lost_reason = ${REJECTED_REASON},
                 automation_paused = true,
                 review_reasons = ARRAY(SELECT r FROM unnest(review_reasons) WITH ORDINALITY AS u(r, n)
                                         WHERE r <> ALL(${IMPORT_REASONS_SPENT_ON_DECISION}::text[]) ORDER BY n),
                 needs_review = false,
                 updated_at = now()
           WHERE organization_id = ${orgId}::uuid AND id = ANY(${leadIds}::uuid[])`;
        await this.audit.recordMany(
          decided
            .filter((d) => d.lead_id)
            .map((d) => ({
              orgId,
              actorType: 'user' as const,
              actorId: who.userId,
              action: 'file_import.rejected',
              entityType: 'lead',
              entityId: d.lead_id,
              payload: { rowId: d.id },
            })),
          tx,
        );
      }
      return { rejected: decided.length, skipped: notDecided(rowIds, decided) };
    });
  }
}

function encodeCursor(t: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: t.toISOString(), id })).toString('base64url');
}

function decodeCursor(cursor: string | undefined): { t: Date; id: string } | null {
  if (!cursor) return null;
  try {
    const { t, id } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { t: string; id: string };
    const date = new Date(t);
    if (Number.isNaN(date.getTime()) || typeof id !== 'string') throw new Error('bad cursor');
    return { t: date, id };
  } catch {
    throw new AppError('VALIDATION_ERROR', 'Invalid cursor');
  }
}
