import { describe, expect, it } from 'vitest';
import { reviewHeadline, reviewHolds } from './reviewHold';

/** QA M-9, second pass: the page says "not called or texted until approved" only when that is true. */
describe('reviewHolds', () => {
  const NO_SEQUENCE = 'Talked, but no live follow-up sequence is for what they said: add them to a sequence or reach out';
  it('holds a lead waiting for a decision, and a flagged lead with no reason', () => {
    expect(reviewHolds({ needsReview: true, reviewReasons: ['Added manually without consent to be contacted'] })).toBe(true);
    expect(reviewHolds({ needsReview: true, reviewReasons: [] })).toBe(true);
    expect(reviewHolds({ needsReview: true, reviewReasons: [NO_SEQUENCE, 'Phone has no country code (e.g. +1) — it cannot be dialed'] })).toBe(true);
  });
  it('does not hold a lead listed only with notes, or one not in review', () => {
    expect(reviewHolds({ needsReview: true, reviewReasons: [NO_SEQUENCE] })).toBe(false);
    expect(reviewHolds({ needsReview: false, reviewReasons: ['x'] })).toBe(false);
  });
  it('words the banner to match', () => {
    expect(reviewHeadline({ needsReview: true, reviewReasons: [] })).toContain('not called or texted until approved');
    expect(reviewHeadline({ needsReview: true, reviewReasons: [NO_SEQUENCE] })).toContain('can still contact');
  });
});
