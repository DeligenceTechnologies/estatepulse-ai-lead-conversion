import { describe, expect, it, vi } from 'vitest';
import { FILE_IMPORT_REVIEW_REASON } from '@/file-import/import-rows';
import { DUPLICATE_REASON } from './duplicate-reasons';
import { NO_PHONE_REASON } from '@/lead/review-reasons';
import { LeadIntakeService, type Submission } from './lead-intake.service';

/**
 * attach() with releaseHeld: a fresh form or webhook submission from someone already held
 * only for an app import's go-ahead, or only for the phone this submission brings, starts
 * their outreach. Anything else to check keeps them held.
 */

const HELD_FOR_TALLY = 'Imported from Tally — awaiting owner approval';

const lead = (over: Record<string, unknown> = {}) => ({
  firstName: 'Ava',
  lastName: null,
  email: 'ava@example.com',
  phone: '+15125550141',
  location: null,
  timeline: null,
  motivation: null,
  minBudget: null,
  maxBudget: null,
  bedrooms: null,
  status: 'new',
  customFields: {},
  reviewReasons: [HELD_FOR_TALLY],
  dncStatus: false,
  lastSubmissionAt: null,
  needsReview: true,
  automationPaused: true,
  normalizedPhone: '+15125550141',
  takenOverById: null,
  ...over,
});

const submission = (over: Partial<Submission> = {}): Submission => ({
  orgId: 'org-1',
  leadSourceId: 'src-1',
  sourceName: 'Website form',
  channel: 'webhook',
  normalizedPhone: '+15125550141',
  normalizedEmail: 'ava@example.com',
  values: { firstName: 'Ava', phone: '+15125550141', email: 'ava@example.com' } as Submission['values'],
  submittedAt: new Date('2026-12-22T10:00:00Z'),
  releaseHeld: true,
  ...over,
});

async function attach(existing: Record<string, unknown>, s: Submission) {
  const update = vi.fn().mockResolvedValue({});
  const tx = {
    lead: { findUniqueOrThrow: vi.fn().mockResolvedValue(existing), update },
    contactSuppression: { findMany: vi.fn().mockResolvedValue([]) },
    leadSubmission: { create: vi.fn().mockResolvedValue({}) },
  };
  const state = { record: vi.fn().mockResolvedValue(undefined) };
  await new LeadIntakeService({} as never, state as never).attach(tx as never, 'lead-1', 'phone', s);
  return { data: update.mock.calls[0][0].data as Record<string, unknown>, reason: state.record.mock.calls[0][0].reason as string };
}

describe('a held lead submits again', () => {
  it('held only for an app import: released to outreach, and its history says so', async () => {
    const { data, reason } = await attach(lead(), submission());
    expect(data).toMatchObject({ needsReview: false, reviewReasons: [], automationPaused: false });
    expect(reason).toContain('outreach starts');
  });

  it('held only for a missing phone, and the phone arrives now: released', async () => {
    const existing = lead({ phone: null, normalizedPhone: null, reviewReasons: [NO_PHONE_REASON] });
    const { data } = await attach(existing, submission());
    expect(data).toMatchObject({ phone: '+15125550141', normalizedPhone: '+15125550141', automationPaused: false, needsReview: false });
  });

  it('still no phone that can be dialed: stays held', async () => {
    const existing = lead({ phone: null, normalizedPhone: null, reviewReasons: [NO_PHONE_REASON] });
    const { data } = await attach(existing, submission({ normalizedPhone: null, values: { email: 'ava@example.com' } as Submission['values'] }));
    expect(data.automationPaused).toBeUndefined();
    expect(data.needsReview).toBeUndefined();
  });

  it('something else to check (a possible duplicate): stays held', async () => {
    const { data } = await attach(lead({ reviewReasons: [HELD_FOR_TALLY, DUPLICATE_REASON] }), submission());
    expect(data.automationPaused).toBeUndefined();
  });

  it('a file import waits for its own approval: not released', async () => {
    const { data } = await attach(lead({ reviewReasons: [FILE_IMPORT_REVIEW_REASON] }), submission());
    expect(data.automationPaused).toBeUndefined();
  });

  it('do-not-contact, taken over, or past new: never released', async () => {
    for (const over of [{ dncStatus: true }, { takenOverById: 'agent-1' }, { status: 'contacted' }]) {
      const { data } = await attach(lead(over), submission());
      expect(data.automationPaused).toBeUndefined();
    }
  });

  it('an arrival that does not start outreach by itself (a held import, a manual entry) releases nothing', async () => {
    const { data } = await attach(lead(), submission({ releaseHeld: false }));
    expect(data.automationPaused).toBeUndefined();
    expect(data.needsReview).toBeUndefined();
  });
});
