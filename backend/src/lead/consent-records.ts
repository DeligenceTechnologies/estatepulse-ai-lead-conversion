import type { Prisma, PrismaClient } from '@prisma/client';
import { leadZone } from '@/common/utils/lead-timezone';
import type { ConsentPolicy } from '@/compliance/outbound-gate';
import { caslApplies, caslPolicyOf, leadOrigin, smsStanding, type ConsentBasis, type ConsentChannel, type ConsentPurpose, type LeadOrigin, type SmsStanding } from '@/compliance/consent-standing';

type Db = Pick<PrismaClient, 'consentRecord' | 'lead'> | Prisma.TransactionClient;

export interface ConsentInput {
  orgId: string;
  leadId: string;
  phone: string | null;
  channel: ConsentChannel;
  purpose: ConsentPurpose;
  basis: ConsentBasis;
  /** Where it came from: custom_webhook, manual_entry, consent_review, sms_start, inbound_sms, callback_request, agent… */
  source: string;
  /** What shows it (ids, the lead's words, a note). Never secrets or whole provider payloads. */
  evidence?: Record<string, string | number | boolean | null>;
  obtainedAt: Date;
  expiresAt?: Date | null;
  recordedBy?: string | null;
}

/** Adds one piece of consent evidence. Records are only ever added, or marked withdrawn. */
export async function recordConsent(db: Db, input: ConsentInput): Promise<void> {
  await db.consentRecord.create({
    data: {
      orgId: input.orgId,
      leadId: input.leadId,
      phone: input.phone,
      channel: input.channel,
      purpose: input.purpose,
      basis: input.basis,
      source: input.source.slice(0, 50),
      evidence: (input.evidence ?? {}) as Prisma.InputJsonValue,
      obtainedAt: input.obtainedAt,
      expiresAt: input.expiresAt ?? null,
      recordedBy: input.recordedBy ?? null,
    },
  });
}

/**
 * Marks every consent still in force for these leads, or given for this number, as withdrawn. The rows
 * stay, so the history shows what was given, when, and when it was taken back.
 */
export async function withdrawConsent(db: Db, orgId: string, who: { leadIds: string[]; phone: string | null }, reason: string, at = new Date()): Promise<number> {
  const or: Prisma.ConsentRecordWhereInput[] = [];
  if (who.leadIds.length) or.push({ leadId: { in: who.leadIds } });
  if (who.phone) or.push({ phone: who.phone });
  if (!or.length) return 0;
  const { count } = await db.consentRecord.updateMany({ where: { orgId, revokedAt: null, OR: or }, data: { revokedAt: at, revokedReason: reason.slice(0, 200) } });
  return count;
}

/** The lead fields the consent questions need. */
export const CONSENT_LEAD_FIELDS = {
  consentStatus: true,
  consentAt: true,
  consentSource: true,
  createdAt: true,
  lastSubmissionAt: true,
  normalizedPhone: true,
  phone: true,
  leadSource: { select: { provider: true, connectionMethod: true } },
} satisfies Prisma.LeadSelect;

type ConsentLead = Prisma.LeadGetPayload<{ select: typeof CONSENT_LEAD_FIELDS }>;

export const originOf = (lead: Pick<ConsentLead, 'leadSource'>): LeadOrigin => leadOrigin(lead.leadSource ?? null);

export type SmsConsentCheck = { applies: false } | { applies: true; standing: SmsStanding };

/**
 * Whether CASL's consent rule applies to a commercial text to this lead and, if so, whether consent is
 * in force. Only for Canadian numbers and only while the office keeps the rule on (policy.casl).
 */
export async function smsConsentFor(db: Db, orgId: string, leadId: string, policy: ConsentPolicy | undefined, now = new Date()): Promise<SmsConsentCheck> {
  const casl = caslPolicyOf(policy?.casl);
  const lead = await db.lead.findFirst({ where: { id: leadId, orgId }, select: CONSENT_LEAD_FIELDS });
  if (!lead) return { applies: false };
  // The country from the number itself (leadZone's estimate), whatever zone is stored for the lead.
  const country = leadZone({ timezone: null, normalizedPhone: lead.normalizedPhone }).jurisdiction.country;
  if (!caslApplies(country, casl)) return { applies: false };
  const records = await db.consentRecord.findMany({
    where: { orgId, OR: [{ leadId }, ...(lead.normalizedPhone ? [{ phone: lead.normalizedPhone }] : [])] },
    select: { channel: true, purpose: true, basis: true, source: true, obtainedAt: true, expiresAt: true, revokedAt: true },
  });
  const standing = smsStanding(
    records,
    {
      consentStatus: lead.consentStatus,
      consentAt: lead.consentAt,
      consentSource: lead.consentSource,
      origin: originOf(lead),
      inquiryAt: lead.lastSubmissionAt ?? lead.createdAt,
    },
    casl,
    now,
  );
  return { applies: true, standing };
}
