import { Injectable } from '@nestjs/common';
import { ConsentStatus, LeadStatus, LeadTemperature, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DUPLICATE_REASON } from '@/lead/duplicates/duplicate-reasons';
import { LeadIntakeService } from '@/lead/duplicates/lead-intake.service';
import { CAPTURED_DURING_SETUP_REASON } from './constants';
import { mapPayload, type MappingField } from './mapping';
import { recordConsent } from '@/lead/consent-records';
import { NO_PHONE_REASON } from '@/lead/review-reasons';

const DNC_REASON = 'This phone or email is on the do-not-contact list from an earlier lead';

/** What became of one delivery. */
export type LeadOutcome =
  | { kind: 'created'; leadId: string }
  | { kind: 'attached'; leadId: string; matchedBy: 'phone' | 'email' }
  /** Neither a phone nor a valid email under the mapping: nobody to contact, nothing to match on. */
  | { kind: 'no_contact' };

export interface DeliveryContext {
  orgId: string;
  leadSourceId: string;
  /** The lead source's name, for the lead's history ("Submitted again via Website form"). */
  sourceName: string;
  fields: MappingField[];
  /** The sender's own id for this delivery, kept as the lead's external id. */
  externalId: string | null;
  /** Held while the webhook was being set up: the lead is created paused and flagged. */
  capturedDuringSetup: boolean;
  receivedAt: Date;
}

/**
 * One delivery -> one lead, through LeadIntakeService like every other way a
 * lead arrives: a phone or email that is already a lead's attaches to that lead
 * (blanks filled, nothing overwritten) instead of making a second one.
 *
 * A webhook is the person filling in a form themselves, so a new lead joins
 * outreach at once, with no approval (see lead/consent.ts and
 * integrations/call-plan.ts). It waits in Needs review instead, paused, only
 * when something must be checked first: no phone, or one that cannot be dialed
 * (no country code), the do-not-contact list, a possible duplicate, or a
 * delivery captured before the owner had checked the mapping.
 */
@Injectable()
export class CustomWebhookLeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly intake: LeadIntakeService,
  ) {}

  async fromPayload(ctx: DeliveryContext, payload: unknown): Promise<LeadOutcome> {
    const mapped = mapPayload(payload, ctx.fields);
    if (!mapped.wouldCreate) return { kind: 'no_contact' };

    const { values, normalizedPhone, normalizedEmail } = mapped;
    const dnc =
      (await this.prisma.lead.count({
        where: {
          orgId: ctx.orgId,
          dncStatus: true,
          OR: [...(normalizedPhone ? [{ normalizedPhone }] : []), ...(normalizedEmail ? [{ normalizedEmail }] : [])],
        },
      })) > 0;
    const consented = mapped.consent === true;

    const result = await this.intake.intake(
      {
        orgId: ctx.orgId,
        leadSourceId: ctx.leadSourceId,
        sourceName: ctx.sourceName,
        channel: 'webhook',
        normalizedPhone,
        normalizedEmail,
        values,
        customFields: mapped.customFields,
        submittedAt: ctx.receivedAt,
        actor: { type: 'system' },
        // A test delivery while the webhook was being set up starts nothing.
        releaseHeld: !ctx.capturedDuringSetup,
      },
      async (tx, conflictWith) => {
        const reasons = [
          ...(ctx.capturedDuringSetup ? [CAPTURED_DURING_SETUP_REASON] : []),
          // Email only: the AI calls and texts, so there is nothing it could start.
          ...(!values.phone ? [NO_PHONE_REASON] : []),
          ...mapped.reviewReasons,
          ...(dnc ? [DNC_REASON] : []),
          ...(conflictWith.length ? [DUPLICATE_REASON] : []),
        ];
        const created = await tx.lead.create({
          data: {
            orgId: ctx.orgId,
            leadSourceId: ctx.leadSourceId,
            externalLeadId: ctx.externalId ? ctx.externalId.slice(0, 255) : null,
            ...values,
            minBudget: values.minBudget === null ? null : new Prisma.Decimal(values.minBudget),
            maxBudget: values.maxBudget === null ? null : new Prisma.Decimal(values.maxBudget),
            normalizedEmail,
            emailValid: Boolean(normalizedEmail),
            normalizedPhone,
            phoneValid: Boolean(normalizedPhone),
            status: LeadStatus.new,
            temperature: LeadTemperature.cold,
            score: 0,
            customFields: mapped.customFields as Prisma.InputJsonValue,
            consentStatus: consented ? ConsentStatus.granted : ConsentStatus.pending,
            consentSource: consented ? 'custom_webhook' : null,
            consentAt: consented ? ctx.receivedAt : null,
            dncStatus: dnc,
            // Anything to check holds it: Needs review promises nobody there is called until approved.
            automationPaused: reasons.length > 0,
            needsReview: reasons.length > 0,
            reviewReasons: reasons,
            lastSubmissionAt: ctx.receivedAt,
          },
          select: { id: true },
        });
        // The payload's consent field said yes: kept as evidence, with which webhook and when it came.
        if (consented) {
          await recordConsent(tx, {
            orgId: ctx.orgId,
            leadId: created.id,
            phone: normalizedPhone,
            channel: 'all',
            purpose: 'marketing',
            basis: 'express',
            source: 'custom_webhook',
            evidence: { how: "The webhook's mapped consent field was true", leadSourceId: ctx.leadSourceId },
            obtainedAt: ctx.receivedAt,
          });
        }
        return created.id;
      },
    );

    return result.matchedBy
      ? { kind: 'attached', leadId: result.leadId, matchedBy: result.matchedBy }
      : { kind: 'created', leadId: result.leadId };
  }
}
