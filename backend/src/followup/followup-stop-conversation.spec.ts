import { describe, expect, it, vi } from 'vitest';
import { FollowupService } from './followup.service';

/** A lead who talked on a call leaves the sequence they were in, so the call's score can pick the next one. */
describe('stopForConversation', () => {
  it('ends only a live sequence that began before the call', async () => {
    const updateMany = vi.fn(async () => ({ count: 1 }));
    const svc = new FollowupService({ sequenceEnrollment: { updateMany } } as any, {} as any, {} as any);
    const callStartedAt = new Date('2026-12-15T10:00:00Z');
    expect(await svc.stopForConversation('org-1', 'lead-1', callStartedAt)).toBe(1);
    expect(updateMany).toHaveBeenCalledWith({
      where: { orgId: 'org-1', leadId: 'lead-1', status: { in: ['active', 'paused'] }, enrolledAt: { lt: callStartedAt } },
      data: expect.objectContaining({ status: 'stopped', stoppedReason: 'lead_talked', nextActionAt: null }),
    });
  });
});
