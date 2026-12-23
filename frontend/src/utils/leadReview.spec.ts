import { describe, expect, it } from 'vitest';
import { rejoinLine, rejoinsOnApprove, reviewApprovalMessage, reviewApprovalsMessage } from './leadReview';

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

describe('approving a lead whose follow-up sequence was taken away', () => {
  it('knows the flags that put a lead back in a sequence, and no others', () => {
    expect(rejoinsOnApprove(['Its follow-up sequence was deleted while it ran: an agent should decide what is next'])).toBe(true);
    expect(rejoinsOnApprove(["Its follow-up stopped: the AI doesn't contact this number's country. Add it in Call Assistant → Countries the AI Contacts, then approve to carry on"])).toBe(true);
    expect(rejoinsOnApprove(['Asked for a call back, but no time was set and no sequence will call: an agent should call them'])).toBe(false);
    expect(rejoinsOnApprove([])).toBe(false);
    expect(rejoinsOnApprove(null)).toBe(false);
  });

  it('says where one approved lead went', () => {
    expect(reviewApprovalMessage({ released: false, held: null, rejoined: 'No response' }).text).toBe('Approved. Back in No response: its next step goes on its day.');
    expect(reviewApprovalMessage({ released: false, held: null, rejoined: 'No response', rejoinedPaused: true }).text).toMatch(/paused: nothing goes until outreach is resumed/);
    expect(reviewApprovalMessage({ released: false, held: null, noSequence: true })).toMatchObject({ tone: 'info', text: expect.stringMatching(/no live sequence/) });
  });

  it('counts them in the message for many', () => {
    expect(reviewApprovalsMessage({ approved: 3, released: 0, held: {}, skipped: 0, rejoined: 2, rejoinedPaused: 1, noSequence: 1 })).toMatch(
      /2 leads went back into the follow-up sequence for their situation\. 1 lead is paused there until outreach is resumed\. 1 lead has no live sequence for their situation: see Follow-ups → Not in a sequence\./,
    );
  });

  it('tells the person before approving, and where leads go with no sequence', () => {
    expect(rejoinLine(1, 1)).toMatch(/^This lead was in a follow-up sequence .* listed under Follow-ups → Not in a sequence\.$/);
    expect(rejoinLine(2, 5)).toMatch(/^2 of them were in a follow-up sequence/);
  });
});
