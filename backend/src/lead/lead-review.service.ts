import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '@/audit/audit.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { enqueueOutreach, fromSource, outreachRequest, savesOnly, type OutreachChoice } from '@/outreach/batches';
import { summaryOf, type OutreachRequest, type OutreachSummary } from '@/outreach/schedule';
import { countryRefusal } from '@/telnyx/destinations';
import { FollowupService } from '@/followup/followup.service';
import { RELEASABLE_LEAD } from './lead-scope';
import { LeadStateService } from './lead-state.service';

/** What approving many leads at once did, counted; `held` by reason. */
export interface ReviewApprovals {
  approved: number;
  /** Unpaused at once (no scheduling), or queued on `outreach`'s batch (scheduling on). */
  released: number;
  /** Save without calling: approved and kept paused on purpose, now in Leads → Saved only. */
  saved?: number;
  held: Partial<Record<NonNullable<ReviewApproval['held']>, number>>;
  /** Not waiting for review any more (approved meanwhile, merged, gone), or not this person's to approve. */
  skipped: number;
  /** Scheduling on: the batch the released leads were queued on, to be called now or at the chosen time. */
  outreach?: OutreachSummary;
  /** Put back into the live follow-up sequence for their situation (their sequence had been taken away). */
  rejoined?: number;
  /** Of those, joined paused: their outreach is paused, so nothing goes until it is resumed. */
  rejoinedPaused?: number;
  /** Would have gone back into a sequence, but none is live for their situation (Follow-ups → Not in a sequence). */
  noSequence?: number;
}

export interface ReviewApproval {
  /** Unpaused: the lead watcher enrolls it on its next tick. */
  released: boolean;
  /** Save without calling: approved, still paused on purpose (Leads → Saved only). */
  saved?: boolean;
  /**
   * Approved but still paused, because outreach could not reach it anyway. COUNTRY_NOT_CONTACTED: its
   * number is in a country the office does not contact; once the country is added, resuming starts it.
   */
  held: 'DO_NOT_CONTACT' | 'NO_DIALABLE_PHONE' | 'COUNTRY_NOT_CONTACTED' | 'NOT_RELEASABLE' | null;
  /** Its sequence had been taken away (deleted, a country, failures, none for what it said): the sequence it went back into. */
  rejoined?: string;
  /** It went back in paused (its outreach is paused). */
  rejoinedPaused?: boolean;
  /** It would have gone back into a sequence, but none is live for its situation. */
  noSequence?: true;
}

/**
 * A lead that arrived with something worth a look (a warning from its form, a
 * phone that could not be parsed) starts paused. A person approving it clears
 * the reasons and, when it can still be contacted, lets outreach start.
 */
@Injectable()
export class LeadReviewService {
  private readonly logger = new Logger(LeadReviewService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly state: LeadStateService,
    private readonly config: ConfigService<IntegrationEnv, true>,
    // Optional for suites that only test the review itself; Nest always injects it.
    private readonly followup?: FollowupService,
  ) {}

  /**
   * All Leads → Needs review: approves each lead exactly as its own page does, one at a time, so
   * every lead gets its own audit entry and its own release. A lead no longer waiting is skipped,
   * not an error, because someone may have approved it a moment ago.
   */
  async approveMany(orgId: string, userId: string, leadIds: readonly string[], choice?: OutreachChoice): Promise<ReviewApprovals> {
    if (savesOnly(choice)) return this.saveMany(orgId, userId, leadIds);
    // With scheduling on, the leads that can be contacted go out through one outreach batch, like an
    // approved import: paced by the call limits, now or at the chosen time. Off, each is released at once.
    const enabled = this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true });
    if (!enabled && choice?.mode === 'scheduled') throw new AppError('VALIDATION_ERROR', 'Scheduling calls is not switched on for this server. Choose Start now.');
    // No choice sent (an older screen, or the settings had not loaded): start now, still paced, never all at once.
    const picked: OutreachChoice | undefined = choice ?? (enabled ? { mode: 'now' } : undefined);
    const outreach = picked ? fromSource(await outreachRequest(this.prisma, enabled, orgId, { userId }, picked), { kind: 'needs_review', name: null }) : undefined;
    const out: ReviewApprovals = { approved: 0, released: 0, held: {}, skipped: 0 };
    for (const leadId of leadIds) {
      try {
        const r = await this.approve(orgId, userId, leadId, outreach);
        out.approved += 1;
        if (r.released) out.released += 1;
        if (r.held) out.held[r.held] = (out.held[r.held] ?? 0) + 1;
        if (r.rejoined) out.rejoined = (out.rejoined ?? 0) + 1;
        if (r.rejoinedPaused) out.rejoinedPaused = (out.rejoinedPaused ?? 0) + 1;
        if (r.noSequence) out.noSequence = (out.noSequence ?? 0) + 1;
      } catch (error) {
        if (error instanceof AppError && (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')) out.skipped += 1;
        else throw error;
      }
    }
    const summary = summaryOf(outreach);
    return summary ? { ...out, outreach: summary } : out;
  }

  /** Save without calling for many: each is approved as its own page does, and none is released. */
  private async saveMany(orgId: string, userId: string, leadIds: readonly string[]): Promise<ReviewApprovals> {
    const out: ReviewApprovals = { approved: 0, released: 0, saved: 0, held: {}, skipped: 0 };
    for (const leadId of leadIds) {
      try {
        const r = await this.approve(orgId, userId, leadId, undefined, true);
        out.approved += 1;
        if (r.saved) out.saved = (out.saved ?? 0) + 1;
      } catch (error) {
        if (error instanceof AppError && (error.code === 'CONFLICT' || error.code === 'NOT_FOUND')) out.skipped += 1;
        else throw error;
      }
    }
    return out;
  }

  /**
   * `outreach`: queue the lead on that batch instead of releasing it (approveMany with scheduling on).
   * `saveOnly`: approve and keep it paused (Save without calling); it waits in Leads → Saved only.
   */
  async approve(orgId: string, userId: string, leadId: string, outreach?: OutreachRequest, saveOnly = false): Promise<ReviewApproval> {
    const result = await this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id: leadId, orgId },
        select: { needsReview: true, reviewReasons: true, automationPaused: true, dncStatus: true, normalizedPhone: true, phone: true },
      });
      if (!lead) throw new AppError('NOT_FOUND', 'That lead no longer exists.');
      if (!lead.needsReview) throw new AppError('CONFLICT', 'This lead is not waiting for review.');
      // Released now, it would only be held again at once: the AI does not contact that country.
      let abroad = false;
      if (lead.automationPaused && lead.phone && !saveOnly) {
        const settings = await tx.organizationSetting.findUnique({ where: { orgId }, select: { contactCountries: true } });
        abroad = countryRefusal(lead.phone, settings?.contactCountries) !== null;
      }

      await tx.lead.update({ where: { id: leadId }, data: { needsReview: false, reviewReasons: [] } });
      const released = abroad || saveOnly
        ? []
        : outreach
          ? await tx.$queryRaw<{ id: string }[]>`
        SELECT l.id FROM leads AS l WHERE l.organization_id = ${orgId}::uuid AND l.id = ${leadId}::uuid AND ${RELEASABLE_LEAD}`
          : await tx.$queryRaw<{ id: string }[]>`
        UPDATE leads AS l
           SET automation_paused = false, updated_at = now()
         WHERE l.organization_id = ${orgId}::uuid AND l.id = ${leadId}::uuid AND ${RELEASABLE_LEAD}
        RETURNING l.id`;
      // Only a lead that was held back joins the batch; one flagged mid-outreach was never paused for review.
      if (outreach && lead.automationPaused) await enqueueOutreach(tx, this.audit, orgId, outreach, released.map((r) => r.id), released.length ? 0 : 1);
      await this.audit.record(
        {
          orgId,
          actorType: 'user',
          actorId: userId,
          action: 'lead.review_approved',
          entityType: 'lead',
          entityId: leadId,
          payload: {
            reasons: lead.reviewReasons,
            released: released.length > 0,
            outreachBatchId: released.length ? (outreach?.batchId ?? null) : null,
            ...(saveOnly ? { savedWithoutCalling: true } : {}),
          },
        },
        tx,
      );
      return { lead, abroad, released: released.length > 0 };
    });

    this.state.quietly({
      orgId,
      leadId,
      type: 'review_approved',
      source: 'user',
      actor: { type: 'user', id: userId },
      reason: saveOnly ? 'Approved at review, saved only: no outreach until someone starts it' : 'Approved at review',
    });
    const { lead, abroad, released } = result;
    // Saved on purpose: it waits in Leads → Saved only. One flagged mid-outreach was never paused, so nothing changes for it.
    if (saveOnly) return { released: false, saved: lead.automationPaused && !lead.dncStatus, held: null };
    // Its follow-up sequence had been taken away (REJOIN_ON_APPROVE): approving puts it back in the
    // live one for its situation, so "Approve" is never a dead end for a lead in Follow-up.
    const back = await this.rejoin(orgId, leadId, lead.reviewReasons, userId);
    if (back && 'sequenceName' in back) return { released: false, held: null, rejoined: back.sequenceName, ...(lead.automationPaused ? { rejoinedPaused: true } : {}) };
    if (back) return { released: false, held: null, noSequence: true };
    // Not paused to begin with (flagged mid-outreach): there was nothing to hold back.
    if (released || !lead.automationPaused) return { released, held: null };
    return {
      released,
      // Otherwise it was contacted already, closed, or an agent holds its chat.
      held: lead.dncStatus ? 'DO_NOT_CONTACT' : !lead.normalizedPhone ? 'NO_DIALABLE_PHONE' : abroad ? 'COUNTRY_NOT_CONTACTED' : 'NOT_RELEASABLE',
    };
  }

  /** The approval is already saved: a failure here is logged, and the lead is listed in Follow-ups → Not in a sequence. */
  private async rejoin(orgId: string, leadId: string, reasons: readonly string[], userId: string) {
    if (!this.followup) return null;
    try {
      return await this.followup.rejoinAfterReview(orgId, leadId, reasons, userId);
    } catch (error) {
      this.logger.error(`rejoin after review ${leadId}: ${(error as Error).message}`);
      return null;
    }
  }
}
