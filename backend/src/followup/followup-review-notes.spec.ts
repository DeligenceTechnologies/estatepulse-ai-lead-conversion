import { SequenceTrigger } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { CONSENT_REVIEW_REASON } from '../lead/consent';
import { NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW } from '../lead/review-hold';
import { FollowupService, matchingWhere } from './followup.service';

/**
 * QA M-9, second pass. A lead waiting in Needs review for a person's decision joins no sequence.
 * A lead listed there only because nothing is running for it (its outreach ended, no sequence
 * fitted) still joins one, and the note comes off when it does.
 */
describe('joining a sequence from Needs review', () => {
  const STEPS = [{ id: 's1', channel: 'sms', delayMinutes: 0, template: 'Hi' }];
  const setup = (review: { needsReview: boolean; reviewReasons: string[] }) => {
    const prisma = {
      lead: { findFirst: vi.fn(async () => ({ dncStatus: false, status: 'follow_up', firstContactAt: new Date(0), automationPaused: false, callbackAt: null, consentStatus: 'granted', ...review })) },
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'warm', status: 'active', steps: STEPS, closeOutHours: 48 })) },
      sequenceEnrollment: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (a: any) => ({ id: 'enr-new', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: a.data.currentStep })),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
      $executeRaw: vi.fn(async () => 1),
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma)),
    };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date('2026-12-30T10:00:00Z'));
    return { svc, prisma };
  };

  it('a lead waiting for a decision (consent to record) is not taken in', async () => {
    const s = setup({ needsReview: true, reviewReasons: [CONSENT_REVIEW_REASON] });
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(false);
    expect(s.prisma.sequenceEnrollment.create).not.toHaveBeenCalled();
  });

  it('a decision reason next to a note still keeps it out', async () => {
    const s = setup({ needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW, CONSENT_REVIEW_REASON] });
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(false);
  });

  it.each([NO_SEQUENCE_REVIEW, NOT_REACHED_REVIEW])('a lead listed only with "%s" joins, once, and the note is taken off', async (note) => {
    const s = setup({ needsReview: true, reviewReasons: [note] });
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(true);
    expect(s.prisma.sequenceEnrollment.create).toHaveBeenCalledOnce();
    expect(s.prisma.$executeRaw).toHaveBeenCalledOnce();
    // The update names the lead and the notes it removes; a decision reason on the lead would stay.
    const values = (s.prisma.$executeRaw.mock.calls[0] as unknown as unknown[]).slice(1);
    expect(values).toContainEqual(['lead-1']);
    expect(values[0]).toContain(note);
  });

  it('a lead that is not in Needs review joins as before, and nothing is rewritten', async () => {
    const s = setup({ needsReview: false, reviewReasons: [] });
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(true);
    expect(s.prisma.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('"leads that match today" and Needs review', () => {
  it('counts only leads outside Needs review when no lead is listed with notes alone', () => {
    const where = matchingWhere('org-1', [SequenceTrigger.qualified_cold])!;
    expect(where.needsReview).toBe(false);
    expect(where.AND as object[]).toHaveLength(3);
  });

  it('also counts the leads listed with notes alone, by id, and never the ones waiting for a decision', () => {
    const where = matchingWhere('org-1', [SequenceTrigger.qualified_cold], undefined, new Date(), ['lead-note'])!;
    expect(where).not.toHaveProperty('needsReview');
    expect((where.AND as object[])[3]).toEqual({ OR: [{ needsReview: false }, { id: { in: ['lead-note'] } }] });
  });

  it('finds the note-only leads: one with a decision reason as well is left out', async () => {
    const findMany = vi.fn(async () => [
      { id: 'lead-note', needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW] },
      { id: 'lead-held', needsReview: true, reviewReasons: [NO_SEQUENCE_REVIEW, CONSENT_REVIEW_REASON] },
    ]);
    const svc = new FollowupService({ lead: { findMany } } as any, {} as any, {} as any);
    expect(await (svc as any).noteOnlyLeadIds('org-1')).toEqual(['lead-note']);
    expect((findMany.mock.calls[0] as any)[0].where).toMatchObject({ orgId: 'org-1', status: 'follow_up', needsReview: true });
  });
});
