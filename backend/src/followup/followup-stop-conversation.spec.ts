import { describe, expect, it, vi } from 'vitest';
import { FollowupService } from './followup.service';

/** A lead who talked on a call leaves the sequence they were in, so the call's score can pick the next one. */
describe('stopForConversation', () => {
  it('ends only a live sequence that began before the call', async () => {
    const prisma: any = {
      sequenceEnrollment: {
        findMany: vi.fn(async () => [{ id: 'enr-1', status: 'active' }]),
        updateManyAndReturn: vi.fn(async () => [{ id: 'enr-1', orgId: 'org-1', leadId: 'lead-1', sequenceId: 'seq-1', currentStep: 2 }]),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
    };
    prisma.$transaction = vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma));
    const svc = new FollowupService(prisma, {} as any, {} as any);
    const callStartedAt = new Date('2026-12-15T10:00:00Z');
    expect(await svc.stopForConversation('org-1', 'lead-1', callStartedAt)).toEqual([{ sequenceId: 'seq-1', currentStep: 2 }]);
    expect(prisma.sequenceEnrollment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-1', leadId: 'lead-1', enrolledAt: { lt: callStartedAt }, status: { in: ['active', 'paused'] } } }),
    );
    expect(prisma.sequenceEnrollment.updateManyAndReturn).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'stopped', stoppedReason: 'lead_talked', nextActionAt: null }) }),
    );
    expect(prisma.leadEvent.createMany.mock.calls[0][0].data[0]).toMatchObject({ type: 'sequence_stopped', source: 'scoring', payload: { reasonCode: 'lead_talked' } });
  });
});
