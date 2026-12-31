import { describe, expect, it } from 'vitest';
import { outboundGate } from '../compliance/outbound-gate';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_REVIEW_REASON } from './consent';
import { NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW, SEQUENCE_DELETED_REVIEW, reviewHolds } from './review-hold';

/**
 * QA M-9, second pass: Needs review means no contact for a lead waiting for a person's decision.
 * A lead listed there only because nothing is running for it may still join a sequence.
 */
describe('reviewHolds', () => {
  it('a lead that is not in Needs review is never held', () => {
    expect(reviewHolds({ needsReview: false, reviewReasons: ['anything'] })).toBe(false);
    expect(reviewHolds({})).toBe(false);
  });

  it('holds a lead waiting for a decision: import, consent, phone, country, "an agent should reach out"', () => {
    for (const reason of [
      CONSENT_REVIEW_REASON,
      CONSENT_POLICY_REVIEW,
      'Received while the webhook was being set up — review before contacting',
      'Phone has no country code (e.g. +1) — it cannot be dialed',
      'Answered during follow-up, but nothing was booked: an agent should reach out',
      'A text could not be checked for an opt-out: read it before contacting the lead again',
      'A follow-up step may not have gone out (the server stopped while sending it): check the lead',
      'A reason added next year',
    ]) {
      expect(reviewHolds({ needsReview: true, reviewReasons: [reason] })).toBe(true);
    }
  });

  it('holds a flagged lead with no reason on record: the safe reading', () => {
    expect(reviewHolds({ needsReview: true, reviewReasons: [] })).toBe(true);
    expect(reviewHolds({ needsReview: true })).toBe(true);
  });

  it('does not hold a lead listed only because nothing is running for it, or for the CASL note', () => {
    for (const reason of [NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW, SEQUENCE_DELETED_REVIEW, CASL_CONSENT_REVIEW]) {
      expect(reviewHolds({ needsReview: true, reviewReasons: [reason] })).toBe(false);
    }
    expect(reviewHolds({ needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW] })).toBe(false);
  });

  it('one decision reason among notes still holds', () => {
    expect(reviewHolds({ needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW, CONSENT_REVIEW_REASON] })).toBe(true);
  });
});

describe('the contact gate and Needs review', () => {
  const lead = { status: 'follow_up', dncStatus: false, consentStatus: 'granted', automationPaused: false, phone: '+12025550123', normalizedPhone: '+12025550123', timezone: 'America/New_York' };
  const opts = { channel: 'sms', purpose: 'followup', policy: undefined } as never;

  it('holds texts and calls for a lead waiting for a decision', () => {
    const verdict = outboundGate({ ...lead, needsReview: true, reviewReasons: [CONSENT_REVIEW_REASON] } as never, opts);
    expect(verdict).toMatchObject({ ok: false, action: 'hold', code: 'needs_review' });
  });

  it('lets a sequence step go to a lead listed only with a note', () => {
    const verdict = outboundGate({ ...lead, needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW] } as never, opts);
    expect((verdict as { code?: string }).code).not.toBe('needs_review');
  });
});
