import { describe, expect, it, vi } from 'vitest';
import { FollowupService } from './followup.service';

const SEQUENCE = {
  id: 'seq-1',
  code: 'NOT_READY',
  status: 'active',
  steps: [{ actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Hi', voicePrompt: null, maxAttempts: 1 }],
};

function setup(leads: Array<Record<string, unknown>>, opts: { liveEnrolments?: number } = {}) {
  const sequenceEnrollment = {
    updateMany: vi.fn(async () => ({ count: opts.liveEnrolments ?? 0 })),
    create: vi.fn(async () => ({})),
    createManyAndReturn: vi.fn(async ({ data }: { data: Array<{ leadId: string }> }) => data.map((d) => ({ leadId: d.leadId }))),
  };
  const prisma = {
    organizationSetting: { findUnique: vi.fn(async () => ({ timezone: 'UTC' })) },
    lead: {
      findFirst: vi.fn(async () => leads[0]),
      findMany: vi.fn(async () => leads),
      count: vi.fn(async () => leads.length),
    },
    sequence: { findFirst: vi.fn(async () => SEQUENCE) },
    sequenceEnrollment,
    $transaction: vi.fn(async (run: (tx: unknown) => unknown) => run({ sequenceEnrollment })),
  };
  const strategies = { getStrategy: vi.fn(async () => ({ guardrails: { respectQuietHours: false } })) };
  const state = { moveMany: vi.fn(async () => []) };
  return { service: new FollowupService(prisma as any, strategies as any, state as any), prisma, state };
}

const lead = (over: Record<string, unknown> = {}) => ({
  id: 'lead-1',
  firstName: 'Maria',
  lastName: 'Lopez',
  dncStatus: false,
  status: 'follow_up',
  firstContactAt: new Date('2026-11-01T00:00:00Z'),
  automationPaused: false,
  consentStatus: 'granted',
  callbackAt: null,
  ...over,
});

describe('FollowupService.enroll', () => {
  it('replaces the sequence the lead is still in, so a scored call never leaves it in none', async () => {
    const s = setup([lead()], { liveEnrolments: 1 });
    await expect(s.service.enroll('org-1', 'lead-1', 'NOT_READY')).resolves.toBe(true);
    expect(s.prisma.sequenceEnrollment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ leadId: 'lead-1' }), data: expect.objectContaining({ status: 'stopped', stoppedReason: 'replaced_by_NOT_READY' }) }),
    );
    expect(s.prisma.sequenceEnrollment.create).toHaveBeenCalled();
  });
});

describe('FollowupService.enrollLeads', () => {
  it('re-engages a lead that went silent: it joins and moves back to follow-up', async () => {
    const s = setup([lead({ status: 'unresponsive' })]);
    const result = await s.service.enrollLeads('org-1', 'seq-1', { leadIds: ['lead-1'] }, 'user-1');
    expect(result.enrolled).toBe(1);
    expect(s.state.moveMany).toHaveBeenCalledWith(['lead-1'], 'follow_up', expect.objectContaining({ alsoFrom: ['unresponsive'] }));
  });

  it('refuses a lead that already has an outcome instead of counting it as added', async () => {
    const s = setup([lead({ status: 'appointment_booked' })]);
    const result = await s.service.enrollLeads('org-1', 'seq-1', { leadIds: ['lead-1'] }, 'user-1');
    expect(result.enrolled).toBe(0);
    expect(result.skipped).toEqual([{ leadId: 'lead-1', leadName: 'Maria Lopez', reason: 'finished' }]);
  });

  it('refuses a lead waiting for a callback it asked for', async () => {
    const s = setup([lead({ callbackAt: new Date(Date.now() + 3_600_000) })]);
    const result = await s.service.enrollLeads('org-1', 'seq-1', { leadIds: ['lead-1'] }, 'user-1');
    expect(result.skipped[0]?.reason).toBe('callback_pending');
  });
});
