import { reviewHolds } from '../lead/review-hold';
import { ConsentStatus, LeadStatus } from '@prisma/client';
import { OUTCOME_STATUSES } from '@/lead/lead-status';
import { DEFAULT_CASL_POLICY, caslPolicyOf, type CaslPolicy, type LeadOrigin } from './consent-standing';

/**
 * The last check before anything automated reaches a lead: a sequence step, a strategy step or a
 * callback. Pure, so every sender asks the same question and the order of the rules is tested in one
 * place. Timing (quiet hours, legal calling hours, daily limits, chat quiet time) is not here: those
 * move a contact later, they never forbid it. This decides whether it may happen at all.
 *
 * The order follows the priority the engine keeps everywhere:
 *   1. the law and the lead's own wishes: an opt-out, withdrawn consent, a number on the suppression list;
 *   2. consent the office requires on record (its consent policy);
 *   3. a result reached: booked, hot, not interested, invalid, closed, unresponsive;
 *   4. a meeting on the calendar;
 *   5. outreach paused for the lead (a person, a takeover, a review).
 * A callback the lead asked for comes before ordinary scheduling (it is checked by its own timer),
 * but never before 1 or 2, and only a hot lead keeps it through 3. Asking to be called back is consent
 * to that one call at most, never consent on record: an office that keeps AI calls to leads with
 * consent on record holds a callback like any other call (the call worker hands it to a person).
 */

/** Whether the office contacts only leads whose consent is on record, per channel. 'any': every lead that did not withdraw it. */
export type ConsentRequirement = 'any' | 'recorded';
export interface ConsentPolicy {
  sms: ConsentRequirement;
  voice: ConsentRequirement;
  /**
   * Leads the office imported (a CRM sync, a sheet, a file): 'recorded' holds them on both channels
   * until consent is on record, whatever sms and voice say, while form and portal leads keep the
   * channel rules. 'any' (default): imports are treated like every other lead.
   */
  imports: ConsentRequirement;
  /** Canada's implied-consent periods for commercial texts (compliance/consent-standing.ts). */
  casl: CaslPolicy;
}

/**
 * The default is the office owner's rule (2026-11-26): a lead that came in by itself (form, webhook,
 * CRM, sheet) filled in its own details, so pending consent does not hold it back; a lead typed in by
 * hand waits in consent review. Turning a channel to 'recorded' holds every lead without consent on
 * record for that channel. This is a business setting, not a legal opinion: see
 * docs/smart-follow-up-architecture.md, "Compliance".
 */
export const DEFAULT_CONSENT_POLICY: ConsentPolicy = { sms: 'any', voice: 'any', imports: 'any', casl: DEFAULT_CASL_POLICY };

const requirementOf = (v: unknown): ConsentRequirement => (v === 'recorded' ? 'recorded' : 'any');

/** The stored policy (strategy guardrails.consent), anything unreadable being the default. */
export function consentPolicyOf(raw: unknown): ConsentPolicy {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<ConsentPolicy>) : {};
  return { sms: requirementOf(v.sms), voice: requirementOf(v.voice), imports: requirementOf(v.imports), casl: caslPolicyOf(v.casl) };
}

/** Whether this lead needs consent on record before an automated contact on this channel. */
export function consentRequired(policy: ConsentPolicy, channel: OutboundChannel, origin: LeadOrigin | undefined): boolean {
  return policy[channel] === 'recorded' || (policy.imports === 'recorded' && origin === 'import');
}

export type OutboundPurpose = 'sequence' | 'strategy' | 'callback';
export type OutboundChannel = 'sms' | 'voice';

export interface OutboundFacts {
  status: LeadStatus;
  dncStatus: boolean;
  consentStatus: ConsentStatus;
  automationPaused: boolean;
  /** The lead is waiting in Needs review: nothing automated contacts it until a person approves it. */
  needsReview?: boolean;
  /** With needsReview: a lead listed only with notes (review-hold.ts) is not held. */
  reviewReasons?: readonly string[] | null;
  mergedIntoId: string | null;
  /** The phone is on the office's suppression list (it opted out on another lead's record). */
  suppressed: boolean;
  /** A meeting with the lead is still ahead on the calendar. */
  meetingAhead: boolean;
  /** How the lead reached the office (consent-standing.ts leadOrigin); unknown counts as not imported. */
  origin?: LeadOrigin;
}

/** 'end': this contact, and the journey that sent it, are over. 'pause': it waits for a person. 'hold': it waits and is looked at again. */
export type GateAction = 'end' | 'pause' | 'hold';
export type GateCode =
  | 'lead_merged'
  | 'opted_out'
  | 'consent_revoked'
  | 'consent_not_recorded'
  | 'appointment_booked'
  | 'paused'
  | 'needs_review'
  | `lead_${LeadStatus}`;

export type GateVerdict = { ok: true } | { ok: false; action: GateAction; code: GateCode; reason: string };

/** Statuses a callback still goes ahead in: a hot lead (or one that asked for a meeting) was promised it. */
const CALLBACK_KEEPS: LeadStatus[] = [LeadStatus.interested, LeadStatus.appointment_requested];

/** Said in the lead's history while a step or call waits for the review. */
export const NEEDS_REVIEW_HOLD = 'Waiting in Needs review: not texted or called until someone approves the lead';

export function outboundGate(lead: OutboundFacts, opts: { channel: OutboundChannel; purpose: OutboundPurpose; policy?: ConsentPolicy }): GateVerdict {
  const no = (action: GateAction, code: GateCode, reason: string): GateVerdict => ({ ok: false, action, code, reason });
  if (lead.mergedIntoId) return no('end', 'lead_merged', 'The lead was merged into another lead');
  if (lead.dncStatus || lead.suppressed) return no('end', 'opted_out', 'The lead asked not to be contacted');
  if (lead.consentStatus === ConsentStatus.revoked) return no('end', 'consent_revoked', 'The lead withdrew consent to be contacted');
  // Every purpose, a callback included: the office's rule is about consent on record, which a request
  // made on a call or in a chat is not (docs/follow-up-production-readiness.md, consent and callbacks).
  const policy = opts.policy ?? DEFAULT_CONSENT_POLICY;
  if (consentRequired(policy, opts.channel, lead.origin) && lead.consentStatus !== ConsentStatus.granted) {
    const what = opts.channel === 'voice' ? 'AI calls' : 'texts';
    const whom = policy[opts.channel] === 'recorded' ? 'leads' : 'imported leads';
    return no('hold', 'consent_not_recorded', `Waiting for consent on record: this office only sends ${what} to ${whom} whose consent is recorded`);
  }
  const ended = opts.purpose === 'callback' ? OUTCOME_STATUSES.filter((s) => !CALLBACK_KEEPS.includes(s)) : OUTCOME_STATUSES;
  if (ended.includes(lead.status)) return no('end', `lead_${lead.status}`, `The lead's status is ${lead.status.replace(/_/g, ' ')}`);
  if (lead.meetingAhead) return no('end', 'appointment_booked', 'A meeting with the lead is on the calendar');
  if (lead.automationPaused) return no('pause', 'paused', 'Outreach is paused for this lead');
  // Needs review means no contact (product decision 2026-12-29, QA M-9): held, and looked at again, so an
  // approval lets it go. A callback the lead asked for is theirs to get and is not held by a flag.
  if (reviewHolds(lead) && opts.purpose !== 'callback') return no('hold', 'needs_review', NEEDS_REVIEW_HOLD);
  return { ok: true };
}
