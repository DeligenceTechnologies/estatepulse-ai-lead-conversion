import { Injectable } from '@nestjs/common';
import { ConsentStatus, LeadStatus, LeadTemperature } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { EventsBus } from '@/events/events.bus';
import { CONSENT_REVIEW_REASON } from './consent';
import type { CreateLeadDto } from './dto/create-lead.dto';
import { assertBudgetOrder, dialablePhone } from './lead-input';
import { DUPLICATE_REASON } from './duplicates/duplicate-reasons';
import { normalizeEmail } from './duplicates/identity';
import { DuplicateScannerService } from './duplicates/duplicate-scanner.service';
import { LeadIntakeService } from './duplicates/lead-intake.service';
import { recordConsent } from './consent-records';

const DNC_REASON = 'This phone or email is on the do-not-contact list from an earlier lead';

/**
 * What became of the consent box on an entry that matched an existing lead. recorded: the lead had none and
 * now has it (and left consent review if it was waiting there). withdrawn: the person had asked not to be
 * contacted, which a ticked box does not undo. Absent when the box was not ticked or the lead already had it.
 */
export type AttachedConsent = 'recorded' | 'withdrawn';

export interface ManualLeadResult {
  id: string;
  matchedBy: 'phone' | 'email' | null;
  consent?: AttachedConsent;
}

/**
 * One lead an owner types in by hand on the Leads screen. It has no lead source and joins the
 * same pipeline as a form submission: status `new`, so the lead watcher enrolls it in the
 * strategy unless paused. Without its consent box ticked it is held, paused, in Import Review
 * until the owner records the consent or rejects it (ConsentReviewService). A phone or email that
 * is already a lead's does not make a second lead: the entry is attached to that lead
 * (LeadIntakeService — blanks filled, nothing overwritten) and the answer says so.
 */
@Injectable()
export class ManualLeadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly events: EventsBus,
    private readonly intake: LeadIntakeService,
    private readonly scanner: DuplicateScannerService,
  ) {}

  async create(orgId: string, userId: string, input: CreateLeadDto): Promise<ManualLeadResult> {
    if (!input.phone && !input.email) {
      throw new AppError('VALIDATION_ERROR', 'Enter a phone number or an email address.');
    }
    assertBudgetOrder(input.minBudget, input.maxBudget);

    const normalizedPhone = input.phone ? dialablePhone(input.phone) : null;
    const normalizedEmail = normalizeEmail(input.email);

    // Someone who asked not to be contacted stays that way, however they come back in.
    const dnc =
      (await this.prisma.lead.count({
        where: {
          orgId,
          dncStatus: true,
          OR: [
            ...(normalizedPhone ? [{ normalizedPhone }] : []),
            ...(normalizedEmail ? [{ normalizedEmail }] : []),
          ],
        },
      })) > 0;

    const awaitingConsent = !input.consent && !dnc;
    const reviewReasons = [...(dnc ? [DNC_REASON] : []), ...(awaitingConsent ? [CONSENT_REVIEW_REASON] : [])];
    const now = new Date();
    const result = await this.intake.intake(
      {
        orgId,
        leadSourceId: null,
        channel: 'manual',
        normalizedPhone,
        normalizedEmail,
        values: {
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          timezone: input.timezone,
          location: input.location,
          timeline: input.timeline,
          minBudget: input.minBudget,
          maxBudget: input.maxBudget,
          bedrooms: input.bedrooms,
          motivation: input.notes,
        },
        submittedAt: now,
        actor: { type: 'user', id: userId },
      },
      async (tx, conflictWith) => {
        const reasons = conflictWith.length ? [...reviewReasons, DUPLICATE_REASON] : reviewReasons;
        const created = await tx.lead.create({
          data: {
            orgId,
            firstName: input.firstName,
            lastName: input.lastName ?? null,
            email: input.email ?? null,
            normalizedEmail,
            emailValid: Boolean(normalizedEmail),
            phone: input.phone ?? null,
            normalizedPhone,
            phoneValid: Boolean(normalizedPhone),
            timezone: input.timezone ?? null,
            status: LeadStatus.new,
            temperature: LeadTemperature.cold,
            score: 0,
            location: input.location ?? null,
            timeline: input.timeline ?? null,
            minBudget: input.minBudget ?? null,
            maxBudget: input.maxBudget ?? null,
            bedrooms: input.bedrooms ?? null,
            motivation: input.notes ?? null,
            consentStatus: input.consent ? ConsentStatus.granted : ConsentStatus.pending,
            consentSource: input.consent ? 'manual_entry' : null,
            consentAt: input.consent ? now : null,
            dncStatus: dnc,
            // Outreach needs the consent box: without it the lead is held for review, whatever startOutreach says.
            automationPaused: dnc || !input.startOutreach || !input.consent || conflictWith.length > 0,
            needsReview: reasons.length > 0,
            reviewReasons: reasons,
            lastSubmissionAt: now,
          },
          select: { id: true },
        });
        // The box the person ticked is kept as evidence: who said the lead agreed, and when.
        if (input.consent) {
          await recordConsent(tx, {
            orgId,
            leadId: created.id,
            phone: normalizedPhone,
            channel: 'all',
            purpose: 'marketing',
            basis: 'express',
            source: 'manual_entry',
            evidence: { how: 'Consent box ticked when the lead was added by hand', recordedBy: userId },
            obtainedAt: now,
            recordedBy: userId,
          });
        }
        return created.id;
      },
    );
    const attached = result.matchedBy !== null;
    await this.audit.record({
      orgId,
      actorType: 'user',
      actorId: userId,
      action: attached ? 'lead.resubmitted' : 'lead.created',
      entityType: 'lead',
      entityId: result.leadId,
      payload: attached
        ? { source: 'manual', matchedBy: result.matchedBy }
        : { source: 'manual', startOutreach: input.startOutreach && input.consent && !dnc, awaitingConsent },
    });

    if (attached) {
      const consent = input.consent ? await this.consentOnAttach(orgId, userId, result.leadId, input.startOutreach) : undefined;
      this.events.publish({ organizationId: orgId, type: 'lead.updated', leadSourceId: null, leadId: result.leadId });
      return { id: result.leadId, matchedBy: result.matchedBy, ...(consent ? { consent } : {}) };
    }
    await this.scanner.scanLeadQuietly(orgId, result.leadId);
    this.events.publish({ organizationId: orgId, type: 'lead.created', leadSourceId: null });
    return { id: result.leadId, matchedBy: null };
  }

  /**
   * The consent box ticked on an entry that matched a lead already here. The entry itself only fills blanks
   * (LeadIntakeService), so the consent is recorded on that lead here: like Mark consent given at consent
   * review, a lead held there for consent leaves it, and outreach starts unless the form said not to or
   * another hold remains. Consent the lead already has is left as it is; a withdrawal is never overridden.
   */
  private async consentOnAttach(orgId: string, userId: string, leadId: string, startOutreach: boolean | undefined): Promise<AttachedConsent | undefined> {
    return this.prisma.$transaction(async (tx) => {
      const lead = await tx.lead.findFirst({
        where: { id: leadId, orgId },
        select: { consentStatus: true, dncStatus: true, automationPaused: true, reviewReasons: true, normalizedPhone: true },
      });
      if (!lead || lead.consentStatus === ConsentStatus.granted) return undefined;
      if (lead.consentStatus === ConsentStatus.revoked || lead.dncStatus) return 'withdrawn';
      const now = new Date();
      const held = lead.reviewReasons.includes(CONSENT_REVIEW_REASON);
      const reviewReasons = lead.reviewReasons.filter((r) => r !== CONSENT_REVIEW_REASON);
      await tx.lead.update({
        where: { id: leadId },
        data: {
          consentStatus: ConsentStatus.granted,
          consentSource: 'manual_entry',
          consentAt: now,
          reviewReasons,
          needsReview: reviewReasons.length > 0,
          automationPaused: held ? reviewReasons.length > 0 || startOutreach === false : lead.automationPaused,
        },
      });
      await recordConsent(tx, {
        orgId,
        leadId,
        phone: lead.normalizedPhone,
        channel: 'all',
        purpose: 'marketing',
        basis: 'express',
        source: 'manual_entry',
        evidence: { how: 'Consent box ticked when the lead was added by hand again', recordedBy: userId },
        obtainedAt: now,
        recordedBy: userId,
      });
      await this.audit.record(
        { orgId, actorType: 'user', actorId: userId, action: 'lead.consent_recorded', entityType: 'lead', entityId: leadId, payload: { source: 'manual_entry', leftConsentReview: held } },
        tx,
      );
      return 'recorded' as const;
    });
  }
}
