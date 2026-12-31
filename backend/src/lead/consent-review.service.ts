import { Injectable } from '@nestjs/common';
import { ConsentStatus, Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AWAITING_CONSENT_REVIEW, CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_REVIEW_REASON } from './consent';
import { recordConsent } from './consent-records';
import { fullName } from './lead-scope';
import { LeadStateService } from './lead-state.service';

const REJECTED_REASON = 'Rejected at consent review';

export interface ConsentReviewItem {
  leadId: string;
  name: string;
  phone: string | null;
  email: string | null;
  addedAt: Date;
  /**
   * manual: typed in by hand without consent (paused, out of the lead lists). policy: held by the office's
   * consent policy (not paused, still listed). casl: a Canadian number whose texts are skipped because no
   * consent to text is in force (CASL); calls go on.
   */
  kind: 'manual' | 'policy' | 'casl';
}

/**
 * Manual leads added without consent (ManualLeadService), held in Import
 * Review. Recording the consent makes one an ordinary lead: unpaused, it is
 * picked up by the lead watcher like any new lead. Rejecting closes it.
 *
 * Also the leads the office's consent policy holds back (CONSENT_POLICY_REVIEW):
 * recording their consent only records it and clears the flag. They were never
 * paused for it, so whatever else paused them stays as it is, and the step that
 * was held goes at its next look.
 */
@Injectable()
export class ConsentReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: LeadStateService,
  ) {}

  async list(orgId: string): Promise<{ items: ConsentReviewItem[]; total: number }> {
    // A merged lead lives on in its survivor: only the survivor waits here.
    const where: Prisma.LeadWhereInput = { orgId, mergedIntoId: null, OR: [AWAITING_CONSENT_REVIEW, { reviewReasons: { has: CONSENT_POLICY_REVIEW } }, { reviewReasons: { has: CASL_CONSENT_REVIEW } }] };
    const [rows, total] = await Promise.all([
      this.prisma.lead.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 500,
        select: { id: true, firstName: true, lastName: true, phone: true, email: true, createdAt: true, reviewReasons: true },
      }),
      this.prisma.lead.count({ where }),
    ]);
    return {
      items: rows.map((l) => ({
        leadId: l.id,
        name: fullName(l.firstName, l.lastName, 'Unknown lead'),
        phone: l.phone,
        email: l.email,
        addedAt: l.createdAt,
        kind: l.reviewReasons.includes(CONSENT_REVIEW_REASON) ? ('manual' as const) : l.reviewReasons.includes(CONSENT_POLICY_REVIEW) ? ('policy' as const) : ('casl' as const),
      })),
      total,
    };
  }

  /** The owner attests the consent: the lead leaves review and outreach starts unless it is do-not-contact. */
  async approve(orgId: string, userId: string, leadIds: string[]): Promise<{ approved: number }> {
    const approved = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; normalized_phone: string | null }[]>`
        UPDATE leads
           SET consent_status = ${ConsentStatus.granted}::"consent_status",
               consent_source = 'owner_attested',
               consent_at = now(),
               automation_paused = dnc_status,
               ${withoutReason()},
               updated_at = now()
         WHERE organization_id = ${orgId}::uuid AND id = ANY(${leadIds}::uuid[]) AND ${CONSENT_REVIEW_REASON} = ANY(review_reasons)
        RETURNING id, normalized_phone`;
      // Held by the policy, or its texts skipped under CASL: the consent is recorded and the flag goes;
      // automation_paused is not touched.
      const held = await tx.$queryRaw<{ id: string; normalized_phone: string | null }[]>`
        UPDATE leads
           SET consent_status = ${ConsentStatus.granted}::"consent_status",
               consent_source = 'owner_attested',
               consent_at = now(),
               ${withoutReason([CONSENT_POLICY_REVIEW, CASL_CONSENT_REVIEW])},
               updated_at = now()
         WHERE organization_id = ${orgId}::uuid AND id = ANY(${leadIds}::uuid[])
           AND (${CONSENT_POLICY_REVIEW} = ANY(review_reasons) OR ${CASL_CONSENT_REVIEW} = ANY(review_reasons))
           AND consent_status <> ${ConsentStatus.revoked}::"consent_status"
        RETURNING id, normalized_phone`;
      // A lead carrying both reasons is cleared by the first update; never count or audit one twice.
      const seen = new Set(rows.map((r) => r.id));
      rows.push(...held.filter((r) => !seen.has(r.id)));
      await this.audit.recordMany(
        rows.map((r) => ({ orgId, actorType: 'user' as const, actorId: userId, action: 'lead.consent_recorded', entityType: 'lead', entityId: r.id, payload: {} })),
        tx,
      );
      // The evidence, kept: express consent the owner attested, for texts and calls, from now on.
      const at = new Date();
      for (const r of rows) {
        await recordConsent(tx, {
          orgId,
          leadId: r.id,
          phone: r.normalized_phone,
          channel: 'all',
          purpose: 'marketing',
          basis: 'express',
          source: 'consent_review',
          evidence: { attestedBy: userId, how: 'The office owner recorded the consent at consent review' },
          obtainedAt: at,
          recordedBy: userId,
        });
      }
      return rows;
    });
    for (const { id } of approved) {
      this.state.quietly({ orgId, leadId: id, type: 'consent_recorded', source: 'user', actor: { type: 'user', id: userId }, reason: 'Consent recorded at review' });
    }
    return { approved: approved.length };
  }

  /** Like a rejected import: closed, kept paused, never contacted. */
  async reject(orgId: string, userId: string, leadIds: string[]): Promise<{ rejected: number }> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE leads
           SET status = 'closed',
               lost_reason = ${REJECTED_REASON},
               automation_paused = true,
               ${withoutReason()},
               updated_at = now()
         WHERE organization_id = ${orgId}::uuid AND id = ANY(${leadIds}::uuid[])
           AND (${CONSENT_REVIEW_REASON} = ANY(review_reasons) OR ${CONSENT_POLICY_REVIEW} = ANY(review_reasons))
        RETURNING id`;
      await this.audit.recordMany(
        rows.map((r) => ({ orgId, actorType: 'user' as const, actorId: userId, action: 'lead.consent_rejected', entityType: 'lead', entityId: r.id, payload: {} })),
        tx,
      );
      return { rejected: rows.length };
    });
  }
}

/** Drops a consent reason (by default both); the lead still needs review only for any other reason it carries. */
function withoutReason(reasons: string[] = [CONSENT_REVIEW_REASON, CONSENT_POLICY_REVIEW, CASL_CONSENT_REVIEW]) {
  const kept = reasons.reduce<Prisma.Sql>((acc, r) => Prisma.sql`array_remove(${acc}, ${r})`, Prisma.sql`review_reasons`);
  return Prisma.sql`review_reasons = ${kept},
               needs_review = cardinality(${kept}) > 0`;
}
