import { describe, expect, it, vi } from 'vitest';
import { FollowupService, RESUME_WITHIN_MS } from './followup.service';

/**
 * A lead back in a sequence that a conversation ended part-way (they talked, asked for a callback,
 * or were moved to another sequence by what they said) goes on from where it stood, so they never
 * get its first steps twice. Anything else starts the sequence again.
 */
describe('enroll: back in a sequence it left part-way', () => {
  const STEPS = [
    { id: 's1', channel: 'sms', delayMinutes: 0, template: 'Hi' },
    { id: 's2', channel: 'voice', delayMinutes: 1440 },
    { id: 's3', channel: 'sms', delayMinutes: 5, onlyIf: 'lastCallMissed', template: 'Tried you' },
    { id: 's4', channel: 'voice', delayMinutes: 2880 },
  ];
  const setup = (last: Record<string, unknown> | null) => {
    const prisma = {
      lead: { findFirst: vi.fn(async () => ({ dncStatus: false, status: 'follow_up', firstContactAt: new Date(0), automationPaused: false, callbackAt: null, consentStatus: 'granted' })) },
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'warm', status: 'active', steps: STEPS, closeOutHours: 48 })) },
      sequenceEnrollment: { findFirst: vi.fn(async () => last), create: vi.fn(async () => ({})) },
    };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date('2026-12-20T10:00:00Z'));
    const startedAt = () => (prisma.sequenceEnrollment.create.mock.calls[0] as any)[0].data.currentStep;
    return { svc, prisma, startedAt };
  };
  const stoppedAgo = (ms: number, stoppedReason: string, currentStep = 3) => ({ status: 'stopped', stoppedReason, stoppedAt: new Date(Date.now() - ms), currentStep });

  it.each(['callback_requested', 'lead_talked', 'moved_to_other_sequence'])('goes on from the step it stood at after "%s"', async (reason) => {
    const s = setup(stoppedAgo(3_600_000, reason));
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(true);
    expect(s.startedAt()).toBe(3);
    expect(s.svc.dueAt).toHaveBeenCalledWith('org-1', 5);
  });

  it('starts again when the last time ended for another reason, ran to its end, or was long ago', async () => {
    for (const last of [stoppedAgo(3_600_000, 'removed_by_user'), { status: 'completed', stoppedReason: null, stoppedAt: null, currentStep: 5 }, stoppedAgo(RESUME_WITHIN_MS + 1000, 'callback_requested'), null]) {
      const s = setup(last);
      await s.svc.enroll('org-1', 'lead-1', 'warm');
      expect(s.startedAt()).toBe(1);
    }
  });

  it('where a call scoring says the lead stood wins over the last row', async () => {
    const s = setup(stoppedAgo(3_600_000, 'callback_requested', 2));
    await s.svc.enroll('org-1', 'lead-1', 'warm', { resume: [{ sequenceId: 'seq-1', currentStep: 4 }] });
    expect(s.startedAt()).toBe(4);
  });

  it('stopped after its last step: back into the close-out wait, no step sent again', async () => {
    const s = setup(stoppedAgo(3_600_000, 'lead_talked', 5));
    await s.svc.enroll('org-1', 'lead-1', 'warm');
    expect(s.startedAt()).toBe(5);
    expect(s.svc.dueAt).not.toHaveBeenCalled();
  });
});

describe('stopLive', () => {
  it('ends the live sequence and says where it stood', async () => {
    const updateManyAndReturn = vi.fn(async () => [{ sequenceId: 'seq-1', currentStep: 2 }]);
    const svc = new FollowupService({ sequenceEnrollment: { updateManyAndReturn } } as any, {} as any, {} as any);
    expect(await svc.stopLive('org-1', 'lead-1', 'moved_to_other_sequence')).toEqual([{ sequenceId: 'seq-1', currentStep: 2 }]);
    expect(updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { orgId: 'org-1', leadId: 'lead-1', status: { in: ['active', 'paused'] } },
        data: expect.objectContaining({ status: 'stopped', stoppedReason: 'moved_to_other_sequence', nextActionAt: null }),
      }),
    );
  });
});
