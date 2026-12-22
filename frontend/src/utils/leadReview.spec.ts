import { describe, expect, it } from 'vitest';
import { reviewApprovalsMessage } from './leadReview';

describe('reviewApprovalsMessage', () => {
  it('says outreach starts for them when every lead was released', () => {
    expect(reviewApprovalsMessage({ approved: 3, released: 3, held: {}, skipped: 0 })).toBe('Approved 3 leads. Outreach starts for them.');
    expect(reviewApprovalsMessage({ approved: 1, released: 1, held: {}, skipped: 0 })).toBe('Approved 1 lead. Outreach starts for it.');
  });

  it('names the ones that stay paused, and why', () => {
    expect(reviewApprovalsMessage({ approved: 4, released: 2, held: { NO_DIALABLE_PHONE: 1, DO_NOT_CONTACT: 1 }, skipped: 1 })).toBe(
      'Approved 4 leads. Outreach starts for 2 leads. 2 leads stay paused (1 no phone number that can be called, 1 asked not to be contacted). 1 lead was already approved.',
    );
  });

  it('says when a lead stays paused because its country is not contacted', () => {
    expect(reviewApprovalsMessage({ approved: 2, released: 1, held: { COUNTRY_NOT_CONTACTED: 1 }, skipped: 0 })).toBe(
      'Approved 2 leads. Outreach starts for 1 lead. 1 lead stays paused (1 in a country your office does not contact).',
    );
  });

  it('nothing approved', () => {
    expect(reviewApprovalsMessage({ approved: 0, released: 0, held: {}, skipped: 2 })).toBe('Nothing approved: those leads were already approved.');
  });
});
