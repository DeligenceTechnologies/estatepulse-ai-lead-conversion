import { CASL_CONSENT_REVIEW } from './consent';

/**
 * Needs review holds two kinds of lead (QA M-9, decided 2026-12-29):
 *
 * - Waiting for a person's decision (an import to check, consent to record, a phone or country
 *   problem, a text that could not be read, "an agent should reach out"...). Nothing texts or calls
 *   such a lead, and no sequence takes it in, until someone approves it. This is every reason not
 *   listed below, so a new reason holds by default.
 * - Listed only so a person sees it (the notes below). These do not stop contact.
 */

/** It talked (on a call), its sequence ended for that, and no live sequence is for what it said: nothing else will reach out. */
export const NO_SEQUENCE_REVIEW = 'Talked, but no live follow-up sequence is for what they said: add them to a sequence or reach out';
/** Its sequence ran to its end without one text delivered or one call going through. */
export const NOT_REACHED_REVIEW = 'Follow-up never reached them: no text was delivered and no call went through';
/** Its sequence was deleted while it ran: nothing else will reach out unless a person decides to. */
export const SEQUENCE_DELETED_REVIEW = 'Its follow-up sequence was deleted while it ran: an agent should decide what is next';

/**
 * "Nothing is running for this lead": its outreach or sequence ended and no sequence fits. Such a
 * lead may still join a sequence (a new one launched for its situation, or added by hand), and
 * joining takes the note off, since it is no longer true.
 */
export const NOTHING_RUNNING_NOTES: readonly string[] = [NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW, SEQUENCE_DELETED_REVIEW];

/**
 * Notes that do not hold contact. The CASL note is one: its texts are already skipped by the CASL
 * rule itself and its calls go on (followup.runner.ts), until someone records consent.
 */
export const REVIEW_NOTES: readonly string[] = [...NOTHING_RUNNING_NOTES, CASL_CONSENT_REVIEW];

export interface ReviewState {
  needsReview?: boolean | null;
  reviewReasons?: readonly string[] | null;
}

/** The lead waits for a person's decision: not texted or called, and not taken into a sequence, until approved. */
export function reviewHolds(lead: ReviewState): boolean {
  if (!lead.needsReview) return false;
  const reasons = lead.reviewReasons ?? [];
  // Flagged with no reason on record: held, the safe reading.
  return reasons.length === 0 || reasons.some((reason) => !REVIEW_NOTES.includes(reason));
}
