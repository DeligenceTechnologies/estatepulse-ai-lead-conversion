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
      sequenceEnrollment: {
        findFirst: vi.fn(async () => last),
        create: vi.fn(async (a: any) => ({ id: 'enr-new', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: a.data.currentStep })),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma)),
    };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date('2026-12-20T10:00:00Z'));
    const startedAt = () => (prisma.sequenceEnrollment.create.mock.calls[0] as any)[0].data.currentStep;
    const joined = () => (prisma.leadEvent.createMany.mock.calls[0] as any)[0].data[0];
    return { svc, prisma, startedAt, joined };
  };
  const stoppedAgo = (ms: number, stoppedReason: string, currentStep = 3) => ({ status: 'stopped', stoppedReason, stoppedAt: new Date(Date.now() - ms), currentStep });

  it.each(['callback_requested', 'lead_talked', 'moved_to_other_sequence'])('goes on from the step it stood at after "%s"', async (reason) => {
    const s = setup(stoppedAgo(3_600_000, reason));
    expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(true);
    expect(s.startedAt()).toBe(3);
    expect(s.svc.dueAt).toHaveBeenCalledWith('org-1', 5);
    // The lead's history says it joined again, from the step it had reached.
    expect(s.joined()).toMatchObject({ type: 'sequence_enrolled', payload: { enrollmentId: 'enr-new', step: 3, resumed: true, reasonCode: 'resumed_where_it_left_off' } });
  });

  it('never starts a sales sequence on a lead that already reached a result', async () => {
    for (const status of ['interested', 'appointment_booked', 'not_interested', 'unresponsive', 'invalid', 'closed']) {
      const s = setup(null);
      s.prisma.lead.findFirst.mockResolvedValue({ dncStatus: false, status, firstContactAt: new Date(0), automationPaused: false, callbackAt: null, consentStatus: 'granted' } as any);
      expect(await s.svc.enroll('org-1', 'lead-1', 'warm')).toBe(false);
      expect(s.prisma.sequenceEnrollment.create).not.toHaveBeenCalled();
    }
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
  it('ends the live sequence, says where it stood, and logs why in the same transaction', async () => {
    const prisma: any = {
      sequenceEnrollment: {
        findMany: vi.fn(async () => [{ id: 'enr-1', status: 'active' }]),
        updateManyAndReturn: vi.fn(async () => [{ id: 'enr-1', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: 2 }]),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    prisma.$transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma));
    const svc = new FollowupService(prisma, {} as any, {} as any);
    expect(await svc.stopLive('org-1', 'lead-1', 'moved_to_other_sequence')).toEqual([{ sequenceId: 'seq-1', currentStep: 2 }]);
    expect(prisma.sequenceEnrollment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-1', leadId: 'lead-1', status: { in: ['active', 'paused'] } } }),
    );
    expect(prisma.sequenceEnrollment.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: ['enr-1'] }, status: { in: ['active', 'paused'] } },
        data: expect.objectContaining({ status: 'stopped', stoppedReason: 'moved_to_other_sequence', nextActionAt: null }),
      }),
    );
    expect(prisma.leadEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({
      type: 'sequence_stopped',
      payload: { enrollmentId: 'enr-1', from: 'active', to: 'stopped', reasonCode: 'moved_to_other_sequence' },
    });
  });

  it('logs nothing and moves nothing when no sequence is live', async () => {
    const prisma: any = {
      sequenceEnrollment: { findMany: vi.fn(async () => []), updateManyAndReturn: vi.fn() },
      leadEvent: { createMany: vi.fn() },
    };
    prisma.$transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma));
    const svc = new FollowupService(prisma, {} as any, {} as any);
    expect(await svc.stopLive('org-1', 'lead-1', 'callback_requested')).toEqual([]);
    expect(prisma.sequenceEnrollment.updateManyAndReturn).not.toHaveBeenCalled();
    expect(prisma.leadEvent.createMany).not.toHaveBeenCalled();
  });
});

describe('enroll and resume: a lead whose outreach is paused', () => {
  it('joins paused (shown so from today) with its first step time kept', async () => {
    const due = new Date('2026-12-25T10:00:00Z');
    const prisma: any = {
      lead: { findFirst: vi.fn(async () => ({ dncStatus: false, status: 'follow_up', firstContactAt: new Date(0), automationPaused: true, callbackAt: null, consentStatus: 'granted', phone: null })) },
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'warm', status: 'active', steps: [{ id: 's1', actionType: 'voice', delayMinutes: 2880 }], closeOutHours: 48 })) },
      sequenceEnrollment: {
        findFirst: vi.fn(async () => null),
        create: vi.fn(async (a: any) => ({ id: 'enr-new', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: a.data.currentStep })),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    prisma.$transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma));
    const svc = new FollowupService(prisma, {} as any, {} as any);
    vi.spyOn(svc, 'dueAt').mockResolvedValue(due);
    expect(await svc.enroll('org-1', 'lead-1', 'warm')).toBe(true);
    expect(prisma.sequenceEnrollment.create.mock.calls[0][0].data).toMatchObject({ status: 'paused', nextActionAt: due, currentStep: 1 });
    expect(prisma.leadEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({ type: 'sequence_enrolled', payload: { to: 'paused', reasonCode: 'joined_paused' } });
  });

  it('on resume, a step still ahead keeps its time (no Day 2 call right away); one already past goes now', async () => {
    const at = new Date('2026-12-23T12:00:00Z');
    const prisma: any = {
      sequenceEnrollment: {
        updateManyAndReturn: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'enr-ahead', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: 1, nextActionAt: new Date('2026-12-25T10:00:00Z') }])
          .mockResolvedValueOnce([{ id: 'enr-past', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-2', currentStep: 2 }]),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    prisma.$transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma));
    const svc = new FollowupService(prisma, {} as any, {} as any);
    expect(await svc.resumeForLead('org-1', 'lead-1', at)).toBe(2);
    const [kept, rest] = prisma.sequenceEnrollment.updateManyAndReturn.mock.calls.map((c: any[]) => c[0]);
    expect(kept.where).toEqual({ orgId: 'org-1', leadId: 'lead-1', status: 'paused', nextActionAt: { gt: at } });
    expect(kept.data.nextActionAt).toBeUndefined();
    expect(rest.data.nextActionAt).toEqual(at);
    const logged = prisma.leadEvent.createMany.mock.calls.map((c: any[]) => c[0].data[0].payload);
    expect(logged).toEqual([
      expect.objectContaining({ enrollmentId: 'enr-ahead', dueAt: '2026-12-25T10:00:00.000Z' }),
      expect.objectContaining({ enrollmentId: 'enr-past', dueAt: at.toISOString() }),
    ]);
  });
});
