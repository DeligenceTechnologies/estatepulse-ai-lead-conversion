import { DelayedError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callIntent } from './call.types';
import { DEFAULT_LIMITS } from '@/followup/journey';
import { CALLBACK_NEEDS_CONSENT_REVIEW, CALLBACK_NOT_PLACED_REVIEW } from '@/followup/followup.service';
import { NumberNotAllowedError } from '../destinations';
import { CallWorker, SEQUENCE_OFF_RECHECK_MS, TELNYX_BUSY_HOLD, WEBHOOK_DOWN_HOLD, isAmbiguousDialError, isCapacityError, isInvalidNumberError, isTransientDialError } from './call.worker';
import { NO_ASSISTANT_HOLD, SETUP_RECHECK_MS } from '@/telnyx/sender-readiness';

const ORG = 'org-1';
const LEAD = 'lead-1';

function setup(
  overrides: {
    lead?: Record<string, unknown> | null;
    slot?: boolean;
    quietUntil?: Date;
    placeCall?: () => Promise<unknown>;
    liveCalls?: number;
    lastCall?: Record<string, unknown>;
    meetings?: number;
    enrolment?: Record<string, unknown> | null;
    redialGapMinutes?: number;
    /** When the lead last texted us. */
    lastText?: Date;
    /** Calls to the number in the last day, newest first (the state call caps). */
    recentCalls?: { createdAt: Date }[];
    /** Whether this job gets the number's dial claim. */
    numberClaim?: boolean;
    /** When the office's limit for the number lets the next call go (FollowupService.contactSlot). */
    contactSlot?: { at: Date; reason: string | null };
  } = {},
) {
  const lead = overrides.lead === undefined ? { phone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false } : overrides.lead;
  const prisma = {
    lead: { findUnique: vi.fn().mockResolvedValue(lead) },
    call: {
      count: vi.fn().mockResolvedValue(overrides.liveCalls ?? 0),
      findFirst: vi.fn().mockResolvedValue(overrides.lastCall ?? null),
      findMany: vi.fn().mockResolvedValue(overrides.recentCalls ?? []),
    },
    calendarMeeting: { count: vi.fn().mockResolvedValue(overrides.meetings ?? 0) },
    message: { findFirst: vi.fn().mockResolvedValue(overrides.lastText ? { createdAt: overrides.lastText } : null) },
    sequenceEnrollment: { findFirst: vi.fn().mockResolvedValue(overrides.enrolment === undefined ? { sequence: { status: 'active' } } : overrides.enrolment) },
    organizationSetting: { findUnique: vi.fn().mockResolvedValue({ maxConcurrentCalls: 2 }) },
    contactSuppression: { findMany: vi.fn().mockResolvedValue([]) },
  };
  const config = { get: vi.fn() };
  const limits = { ...DEFAULT_LIMITS, ...(overrides.redialGapMinutes === undefined ? {} : { redialGapMinutes: overrides.redialGapMinutes }) };
  const followup = {
    guardrailsFor: vi.fn().mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits }),
    holdOnce: vi.fn(),
    senderReadiness: vi.fn().mockResolvedValue({ sms: null, voice: null }),
    flagForPerson: vi.fn().mockResolvedValue(undefined),
    contactSlot: vi.fn().mockResolvedValue(overrides.contactSlot ?? { at: new Date(0), reason: null }),
  };
  const voice = { placeCall: vi.fn(overrides.placeCall ?? (() => Promise.resolve({ call_control_id: 'ccid-1' }))) };
  const activity = { startCall: vi.fn(), recordCallFailed: vi.fn(), markInvalid: vi.fn() };
  const slots = {
    acquire: vi.fn().mockResolvedValue(overrides.slot ?? true),
    rename: vi.fn(),
    release: vi.fn(),
    claimNumber: vi.fn().mockResolvedValue(overrides.numberClaim ?? true),
    releaseNumber: vi.fn().mockResolvedValue(undefined),
  };
  const state = { quietly: vi.fn() };
  const worker = new CallWorker(prisma as any, config as any, followup as any, voice as any, activity as any, slots as any, state as any);
  const job = {
    id: 'job-1',
    name: 'dial',
    data: { orgId: ORG, leadId: LEAD, source: 'strategy' } as Record<string, unknown>,
    opts: { attempts: 3 },
    attemptsMade: 1,
    moveToDelayed: vi.fn(),
    updateData: vi.fn(),
  };
  return { worker, job, prisma, voice, activity, slots, followup, state };
}

/** The lead's contact window, as the gate helper would answer it; "now" unless a test says otherwise. */
const gate = vi.hoisted(() => ({ verdict: null as null | { allowedAt: Date | null; reason: string | null } }));

vi.mock('@/common/utils/quiet-hours', () => ({
  TZ_RECHECK_MS: 60 * 60_000,
  gateLine: () => '',
  nextLeadContactAt: (_zone: unknown, _rules: unknown, now: Date) => gate.verdict ?? { allowedAt: now, reason: null },
}));

describe('CallWorker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    gate.verdict = null;
  });

  describe("the lead's contact window", () => {
    it('holds the call for an hour, and says why once, while the lead has no usable time zone', async () => {
      gate.verdict = { allowedAt: null, reason: 'no valid phone number' };
      const { worker, job, voice, followup } = setup();
      const before = Date.now();
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      const [until] = job.moveToDelayed.mock.calls[0];
      expect(until).toBeGreaterThanOrEqual(before + 60 * 60_000);
      expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('no valid phone number'), 'call_worker', 'voice');
    });

    it('a callback promoted before its time waits for the time the lead asked for', async () => {
      // Setting a lead's time zone promotes every delayed job they have; the callback hour is theirs.
      const callbackAt = new Date(Date.now() + 2 * 60 * 60_000);
      const { worker, job, voice } = setup({ lead: { phone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false, callbackAt } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(job.moveToDelayed).toHaveBeenCalledWith(callbackAt.getTime(), 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });

    it('waits for the window to open when it is closed', async () => {
      const opens = new Date(Date.now() + 5 * 60 * 60_000);
      gate.verdict = { allowedAt: opens, reason: 'Legal calling hours (CA)' };
      const { worker, job, voice } = setup();
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(job.moveToDelayed).toHaveBeenCalledWith(opens.getTime(), 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });
  });

  it('dials within a free slot, then keys the slot by the call id', async () => {
    const { worker, job, voice, slots, activity } = setup();
    await worker.process(job as any, 'tok');
    expect(slots.acquire).toHaveBeenCalledWith(ORG, 'job-1', 2);
    expect(voice.placeCall).toHaveBeenCalledWith(ORG, '+12895550100', { leadId: LEAD, orgId: ORG, dial: 'job-1' });
    expect(activity.startCall).toHaveBeenCalledWith(ORG, LEAD, 'ccid-1', {});
    expect(slots.rename).toHaveBeenCalledWith(ORG, 'job-1', 'ccid-1');
  });

  it('never fails the job once the call is placed, so the lead is not dialed twice', async () => {
    const { worker, job, voice, slots, activity } = setup();
    slots.rename.mockRejectedValueOnce(new Error('Redis connection lost'));
    await expect(worker.process(job as any, 'tok')).resolves.toBeUndefined();
    // The record that lets the AI join the call is made before the slot is touched.
    expect(activity.startCall).toHaveBeenCalledWith(ORG, LEAD, 'ccid-1', {});
    expect(voice.placeCall).toHaveBeenCalledTimes(1);

    activity.startCall.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(worker.process(job as any, 'tok')).resolves.toBeUndefined();
    expect(slots.rename).toHaveBeenCalledTimes(2);
  });

  it('waits without dialing when the org is at its limit', async () => {
    const { worker, job, voice } = setup({ slot: false });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(job.moveToDelayed).toHaveBeenCalledOnce();
    expect(voice.placeCall).not.toHaveBeenCalled();
  });

  it("passes the step's voicemail choice and call context to the call, through client_state", async () => {
    const { worker, job, voice, activity } = setup();
    job.data = { ...job.data, voicemail: 'skip', context: 'Second try; mention the open house' };
    await worker.process(job as any, 'tok');
    const intent = { voicemail: 'skip', context: 'Second try; mention the open house' };
    expect(voice.placeCall).toHaveBeenCalledWith(ORG, '+12895550100', { leadId: LEAD, orgId: ORG, ...intent, dial: 'job-1' });
    expect(activity.startCall).toHaveBeenCalledWith(ORG, LEAD, 'ccid-1', intent);
  });

  describe('a callback', () => {
    const AT = '2026-10-28T11:30:00.000Z';
    const callbackJob = (job: any) => ({ ...job, data: { ...job.data, source: 'callback', callbackAt: AT } });

    it('the office on hold (suspended, or its trial ended): dropped with a history line, and a person is asked to call', async () => {
      const { worker, job, voice, prisma, followup, state } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt: new Date(AT) } });
      (prisma as any).organization = { findUnique: vi.fn().mockResolvedValue({ status: 'inactive' }) };
      // Its own organization id: the hold is cached per organization.
      const cb = { ...callbackJob(job), data: { ...callbackJob(job).data, orgId: 'org-on-hold' } };
      await worker.process(cb, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped', reason: expect.stringContaining('suspended') }));
      expect(followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('dials a hot lead too: the AI promised the callback', async () => {
      const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'interested', dncStatus: false, automationPaused: false, callbackAt: new Date(AT) } });
      await worker.process(callbackJob(job), 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
    });

    it('is dropped once the lead moved or cleared the callback', async () => {
      for (const callbackAt of [null, new Date('2026-10-29T11:30:00.000Z')]) {
        const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt } });
        await worker.process(callbackJob(job), 'tok');
        expect(voice.placeCall).not.toHaveBeenCalled();
      }
    });

    it('waits while the lead is still on our previous call', async () => {
      const { worker, job, voice } = setup({ liveCalls: 1, lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt: new Date(AT) } });
      const cb = callbackJob(job);
      await expect(worker.process(cb, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(cb.moveToDelayed).toHaveBeenCalledOnce();
      expect(voice.placeCall).not.toHaveBeenCalled();
    });

    it('is dropped for a booked lead', async () => {
      const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'appointment_booked', dncStatus: false, automationPaused: false, callbackAt: new Date(AT) } });
      await worker.process(callbackJob(job), 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });

    it('an ordinary call to a hot lead is still dropped', async () => {
      const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'interested', dncStatus: false, automationPaused: false, callbackAt: null } });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });
  });

  describe('redials', () => {
    it('waits 30 minutes after the lead declined or was busy', async () => {
      for (const disposition of ['busy', 'rejected']) {
        const endedAt = new Date(Date.now() - 5 * 60_000);
        const { worker, job, voice, followup } = setup({ lastCall: { disposition, endedAt } });
        await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
        expect(job.moveToDelayed).toHaveBeenCalledWith(endedAt.getTime() + 30 * 60_000, 'tok');
        expect(voice.placeCall).not.toHaveBeenCalled();
        // Said in the lead's history, with the office's own number and where it is set.
        expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringMatching(/declined the last call or was busy.*30 min \(set in Contact rules\)/), 'call_worker', 'voice');
      }
    });

    it("keeps to the organization's own wait, and to none when it is 0", async () => {
      const endedAt = new Date(Date.now() - 45 * 60_000);
      const longer = setup({ lastCall: { disposition: 'busy', endedAt }, redialGapMinutes: 60 });
      await expect(longer.worker.process(longer.job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(longer.job.moveToDelayed).toHaveBeenCalledWith(endedAt.getTime() + 60 * 60_000, 'tok');

      const off = setup({ lastCall: { disposition: 'rejected', endedAt: new Date() }, redialGapMinutes: 0 });
      await off.worker.process(off.job as any, 'tok');
      expect(off.voice.placeCall).toHaveBeenCalled();
    });

    it('dials once the gap has passed, or after a call that was simply not answered', async () => {
      for (const lastCall of [{ disposition: 'busy', endedAt: new Date(Date.now() - 31 * 60_000) }, { disposition: 'no_answer', endedAt: new Date() }]) {
        const { worker, job, voice } = setup({ lastCall });
        await worker.process(job as any, 'tok');
        expect(voice.placeCall).toHaveBeenCalled();
      }
    });

    it('a failure on Telnyx\'s side is retried once after 10 minutes, then recorded', async () => {
      const failing = () => Promise.reject(new Error('Telnyx POST /calls failed 503: Service Unavailable'));
      const first = setup({ placeCall: failing });
      await expect(first.worker.process(first.job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(first.job.updateData).toHaveBeenCalledWith(expect.objectContaining({ dialRetried: true }));
      expect(first.activity.recordCallFailed).not.toHaveBeenCalled();
      expect(first.slots.release).toHaveBeenCalled();

      const second = setup({ placeCall: failing });
      second.job.data = { ...second.job.data, dialRetried: true };
      await second.worker.process(second.job as any, 'tok');
      expect(second.activity.recordCallFailed).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('503'), 'failed');
    });

    it('a refused account or a bad request is not retried', () => {
      expect(isTransientDialError('Telnyx POST /calls failed 403: Account is disabled D17')).toBe(false);
      expect(isTransientDialError('Telnyx POST /calls failed 422: invalid number')).toBe(false);
      expect(isTransientDialError('Telnyx unreachable: The operation was aborted due to timeout')).toBe(true);
    });

    it('a dial Telnyx took but did not answer in time is ambiguous: never retried, logged, and a callback goes to a person', async () => {
      expect(isAmbiguousDialError('Telnyx unreachable: The operation was aborted due to timeout')).toBe(true);
      expect(isAmbiguousDialError('Telnyx unreachable: fetch failed')).toBe(false);
      expect(isAmbiguousDialError('Telnyx POST /calls failed 503: Service Unavailable')).toBe(false);
      const timeout = () => Promise.reject(new Error('Telnyx unreachable: The operation was aborted due to timeout'));
      const seq = setup({ placeCall: timeout });
      await expect(seq.worker.process(seq.job as any, 'tok')).resolves.toBeUndefined();
      expect(seq.job.moveToDelayed).not.toHaveBeenCalled();
      expect(seq.job.updateData).not.toHaveBeenCalledWith(expect.objectContaining({ dialRetried: true }));
      expect(seq.activity.recordCallFailed).not.toHaveBeenCalled();
      expect(seq.state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped', reason: expect.stringContaining('not dialed again') }));
      expect(seq.followup.flagForPerson).not.toHaveBeenCalled();

      const callbackAt = new Date(Date.now() - 60_000);
      const cb = setup({ placeCall: timeout, lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt } });
      cb.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await cb.worker.process(cb.job as any, 'tok');
      expect(cb.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('the one retry is not placed when the first dial got through after all (its call is on record since)', async () => {
      const { worker, job, voice, prisma } = setup();
      const firstDialAt = new Date(Date.now() - 10 * 60_000).toISOString();
      job.data = { ...job.data, dialRetried: true, firstDialAt };
      prisma.call.findFirst.mockResolvedValue({ id: 'adopted-call' });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(prisma.call.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ leadId: LEAD }) }));
    });
  });

  describe('a run that never came back from the dial (the server stopped; BullMQ hands the stalled job out again)', () => {
    it('marks the job before dialing, so the next run knows the phone may be ringing', async () => {
      const { worker, job, voice } = setup();
      await worker.process(job as any, 'tok');
      expect(job.updateData).toHaveBeenCalledWith(expect.objectContaining({ dialing: expect.any(String) }));
      expect(job.updateData.mock.invocationCallOrder[0]).toBeLessThan(voice.placeCall.mock.invocationCallOrder[0]);
    });

    it('is never dialed again: with no call on record it is logged as dropped, and a callback goes to a person', async () => {
      const seq = setup();
      seq.job.data = { ...seq.job.data, dialing: new Date(Date.now() - 60_000).toISOString() };
      await seq.worker.process(seq.job as any, 'tok');
      expect(seq.voice.placeCall).not.toHaveBeenCalled();
      expect(seq.state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped', reason: expect.stringContaining('whether the phone rang is not known') }));
      expect(seq.followup.flagForPerson).not.toHaveBeenCalled();

      const callbackAt = new Date(Date.now() - 120_000);
      const cb = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt } });
      cb.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString(), dialing: new Date(Date.now() - 60_000).toISOString() };
      await cb.worker.process(cb.job as any, 'tok');
      expect(cb.voice.placeCall).not.toHaveBeenCalled();
      expect(cb.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('with the call on record (startCall ran, or its webhooks were adopted) it is simply done', async () => {
      const { worker, job, voice, state, prisma } = setup();
      job.data = { ...job.data, dialing: new Date(Date.now() - 60_000).toISOString() };
      prisma.call.findFirst.mockResolvedValue({ id: 'call-1' });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(state.quietly).not.toHaveBeenCalled();
    });
  });

  describe('never two calls to one person at once', () => {
    it('a sequence or strategy call waits while another call to the number is ringing or live', async () => {
      const { worker, job, voice, prisma } = setup({ liveCalls: 1, lead: { phone: '+12895550100', normalizedPhone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false } });
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      // Counted over the number, across every lead with it.
      expect(prisma.call.count).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ lead: { orgId: ORG, normalizedPhone: '+12895550100' } }) }));
    });

    it('two jobs for one number at the same moment: only the holder of the number claim dials; the other waits and gives its slot back', async () => {
      const { worker, job, voice, slots } = setup({ numberClaim: false, lead: { phone: '+12895550100', normalizedPhone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false } });
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(slots.claimNumber).toHaveBeenCalledWith(ORG, '+12895550100', 'job-1');
      expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    });

    it('a call another job placed between the first check and the claim is seen by the check under the claim', async () => {
      const { worker, job, voice, prisma, slots } = setup();
      prisma.call.count.mockResolvedValueOnce(0).mockResolvedValueOnce(1);
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(slots.releaseNumber).toHaveBeenCalledWith(ORG, LEAD, 'job-1');
    });

    it('the claim is let go once the call is on record (its record holds the number from then on), and after a clear refusal', async () => {
      const placed = setup();
      await placed.worker.process(placed.job as any, 'tok');
      expect(placed.activity.startCall).toHaveBeenCalled();
      expect(placed.slots.releaseNumber).toHaveBeenCalledWith(ORG, LEAD, 'job-1');

      const refused = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 422: invalid')) });
      await refused.worker.process(refused.job as any, 'tok');
      expect(refused.slots.releaseNumber).toHaveBeenCalledWith(ORG, LEAD, 'job-1');
    });

    it('the claim is kept (it lapses on its own) while the phone may be ringing with no record: a timed-out dial, or a record that failed', async () => {
      const timedOut = setup({ placeCall: () => Promise.reject(new Error('Telnyx unreachable: The operation was aborted due to timeout')) });
      await timedOut.worker.process(timedOut.job as any, 'tok');
      expect(timedOut.slots.releaseNumber).not.toHaveBeenCalled();

      const unrecorded = setup();
      unrecorded.activity.startCall.mockRejectedValueOnce(new Error('db down'));
      await unrecorded.worker.process(unrecorded.job as any, 'tok');
      expect(unrecorded.voice.placeCall).toHaveBeenCalledOnce();
      expect(unrecorded.slots.releaseNumber).not.toHaveBeenCalled();
    });

    it('a sequence call is dropped once its enrolment has gone on past the step after it (it would ring out of order)', async () => {
      const { worker, job, voice, state } = setup({ enrolment: { currentStep: 4, sequence: { status: 'active' } } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 2 };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped' }));
    });

    it('a sequence call goes while its enrolment waits on the step right after it', async () => {
      const { worker, job, voice } = setup({ enrolment: { currentStep: 3, sequence: { status: 'active' } } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 2 };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
    });

    it('a sequence call is found by its step id after the steps were saved: a step added in front does not make it look gone past', async () => {
      // Queued from step 1 ("b"); a step added in front made "b" the second step and the enrolment's place 3.
      const steps = [{ id: 'new' }, { id: 'b' }, { id: 'c' }].map((s) => ({ ...s, actionType: 'sms', delayMinutes: 0 }));
      const { worker, job, voice } = setup({ enrolment: { currentStep: 3, sequence: { status: 'active', steps } } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 1, stepId: 'b' };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
    });

    it('found by its id, a call whose enrolment really went on past the step after it is still dropped', async () => {
      const steps = [{ id: 'b' }, { id: 'c' }, { id: 'd' }].map((s) => ({ ...s, actionType: 'sms', delayMinutes: 0 }));
      const { worker, job, voice } = setup({ enrolment: { currentStep: 3, sequence: { status: 'active', steps } } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 1, stepId: 'b' };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });
  });

  describe("the office's limit for the number, looked at again before the dial", () => {
    const sequenceJob = { orgId: ORG, leadId: LEAD, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 1 };

    it('a sequence call waits when another lead record with the number was called since it was queued', async () => {
      const tomorrow = new Date(Date.now() + 20 * 3_600_000);
      const { worker, job, voice, slots, followup } = setup({ contactSlot: { at: tomorrow, reason: 'Daily limit of 1 call reached' } });
      job.data = { ...sequenceJob };
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(job.moveToDelayed).toHaveBeenCalledWith(tomorrow.getTime(), 'tok');
      expect(slots.release).toHaveBeenCalled();
      expect(slots.releaseNumber).toHaveBeenCalled();
      expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, 'Call waits: Daily limit of 1 call reached', 'call_worker', 'voice');
    });

    it('the one retry of a call the carrier failed, and a callback, are not held by it', async () => {
      const later = { at: new Date(Date.now() + 3_600_000), reason: 'Daily limit of 1 call reached' };
      const retry = setup({ contactSlot: later });
      retry.job.data = { ...sequenceJob, providerRetry: true };
      await retry.worker.process(retry.job as any, 'tok');
      expect(retry.voice.placeCall).toHaveBeenCalled();
      expect(retry.followup.contactSlot).not.toHaveBeenCalled();

      const callbackAt = new Date(Date.now() - 60_000);
      const cb = setup({ contactSlot: later, lead: { phone: '+12895550100', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt } });
      cb.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await cb.worker.process(cb.job as any, 'tok');
      expect(cb.voice.placeCall).toHaveBeenCalled();
      expect(cb.followup.contactSlot).not.toHaveBeenCalled();
    });
  });

  describe("a state's cap on calls in 24 hours (Florida, Maryland, Oklahoma)", () => {
    const floridaLead = { phone: '+13055550100', normalizedPhone: '+13055550100', timezone: 'America/New_York', status: 'contacting', dncStatus: false, automationPaused: false };
    const hoursAgo = (h: number) => ({ createdAt: new Date(Date.now() - h * 3_600_000) });

    it('a fourth call in 24 hours to a Florida number waits until the oldest of the three is a day old', async () => {
      const { worker, job, voice, followup } = setup({ lead: floridaLead, recentCalls: [hoursAgo(1), hoursAgo(5), hoursAgo(20)] });
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      const until = job.moveToDelayed.mock.calls[0][0] as number;
      expect(until).toBeGreaterThanOrEqual(Date.now() + 4 * 3_600_000 - 1000);
      expect(until).toBeLessThanOrEqual(Date.now() + 4 * 3_600_000 + 2 * 60_000);
      expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('US-FL allows 3 calls in 24 hours'), 'call_worker', 'voice');
    });

    it('a third call goes', async () => {
      const { worker, job, voice } = setup({ lead: floridaLead, recentCalls: [hoursAgo(1), hoursAgo(5)] });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
    });

    it('a callback that would be the fourth is not placed hours late: a person is asked to call', async () => {
      const callbackAt = new Date(Date.now() - 60_000);
      const { worker, job, voice, followup } = setup({ lead: { ...floridaLead, status: 'follow_up', callbackAt }, recentCalls: [hoursAgo(1), hoursAgo(2), hoursAgo(3)] });
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('a number in a state without a cap is not counted', async () => {
      const { worker, job, voice, prisma } = setup({ lead: { ...floridaLead, phone: '+12125550100', normalizedPhone: '+12125550100' }, recentCalls: [hoursAgo(1), hoursAgo(2), hoursAgo(3)] });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
      expect(prisma.call.findMany).not.toHaveBeenCalled();
    });
  });

  describe('the journey that queued it', () => {
    it('drops a strategy call once the lead has left the strategy', async () => {
      const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false } });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });

    it('drops a sequence call once its enrolment is no longer active, and dials while it is', async () => {
      const followup = (job: any) => ({ ...job, data: { ...job.data, source: 'followup', sequenceId: 'seq-1' } });
      const stopped = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false }, enrolment: null });
      await stopped.worker.process(followup(stopped.job), 'tok');
      expect(stopped.voice.placeCall).not.toHaveBeenCalled();
      expect(stopped.prisma.sequenceEnrollment.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({ where: { leadId: LEAD, sequenceId: 'seq-1', status: 'active' } }),
      );

      const live = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false } });
      await live.worker.process(followup(live.job), 'tok');
      expect(live.voice.placeCall).toHaveBeenCalled();
    });

    it('a sequence call waits while the lead is texting with the AI, until the chat has been quiet as long as the office set', async () => {
      const lead = { phone: '+1', status: 'engaged', dncStatus: false, automationPaused: false };
      const texted = new Date(Date.now() - 5 * 60_000);
      const busy = setup({ lead, lastText: texted });
      const job = { ...busy.job, data: { ...busy.job.data, source: 'followup', sequenceId: 'seq-1' } };
      await expect(busy.worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(busy.voice.placeCall).not.toHaveBeenCalled();
      const [until] = busy.job.moveToDelayed.mock.calls[0] as unknown as [number];
      expect(Math.abs(until - (texted.getTime() + 30 * 60_000))).toBeLessThan(1000);
      expect(busy.followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringMatching(/the lead is texting.*quiet for 30 min/), 'call_worker', 'voice');

      const quiet = setup({ lead, lastText: new Date(Date.now() - 31 * 60_000) });
      await quiet.worker.process({ ...quiet.job, data: { ...quiet.job.data, source: 'followup', sequenceId: 'seq-1' } } as any, 'tok');
      expect(quiet.voice.placeCall).toHaveBeenCalled();
    });

    it('a callback the lead asked for in the chat does not wait for the chat to go quiet', async () => {
      const due = new Date(Date.now() - 1000);
      const lead = { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt: due };
      const s = setup({ lead, lastText: new Date(Date.now() - 60_000) });
      await s.worker.process({ ...s.job, data: { ...s.job.data, source: 'callback', callbackAt: due.toISOString() } } as any, 'tok');
      expect(s.voice.placeCall).toHaveBeenCalled();
    });

    it('holds a sequence call, without dialing or dropping it, while its sequence is switched off', async () => {
      const off = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false }, enrolment: { sequence: { status: 'inactive' } } });
      const job = { ...off.job, data: { ...off.job.data, source: 'followup', sequenceId: 'seq-1' } };
      await expect(off.worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(off.voice.placeCall).not.toHaveBeenCalled();
      const [until] = off.job.moveToDelayed.mock.calls[0] as unknown as [number];
      expect(Math.abs(until - (Date.now() + SEQUENCE_OFF_RECHECK_MS))).toBeLessThan(1000);
      expect(off.followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('its follow-up sequence is switched off'), 'call_worker', 'voice');
    });

    it('drops any call while a meeting with the lead is on the calendar, whatever the status says', async () => {
      const { worker, job, voice } = setup({ meetings: 1 });
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
    });
  });

  it('a strategy call queued before the lead asked to be texted waits until after that text', async () => {
    const textBackAt = new Date(Date.now() + 10 * 60_000);
    const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'engaged', dncStatus: false, automationPaused: false, callbackAt: null, textBackAt } });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    // It looks again within 5 minutes, in case the lead cancelled the text by texting first.
    expect(job.moveToDelayed).toHaveBeenCalledWith(expect.any(Number), 'tok');
    const until = (job.moveToDelayed.mock.calls[0] as unknown[])[0] as number;
    expect(until - Date.now()).toBeGreaterThan(4 * 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(5 * 60_000);
    expect(voice.placeCall).not.toHaveBeenCalled();
  });

  it('drops the call when the lead opted out while it was queued', async () => {
    const { worker, job, voice, slots } = setup({ lead: { phone: '+1', status: 'contacting', dncStatus: true, automationPaused: false } });
    await worker.process(job as any, 'tok');
    expect(slots.acquire).not.toHaveBeenCalled();
    expect(voice.placeCall).not.toHaveBeenCalled();
  });

  it('frees the slot and records a failed call when Telnyx rejects the call', async () => {
    const { worker, job, slots, activity } = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 422: invalid number')) });
    await worker.process(job as any, 'tok');
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(activity.recordCallFailed).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('invalid number'), 'failed');
    expect(activity.markInvalid).not.toHaveBeenCalled();
  });

  it('marks the lead invalid when Telnyx says the number does not exist (D50)', async () => {
    // The body Telnyx returned on 2026-10-26 for a dial to +1 289 555 0142.
    const d50 =
      'Telnyx POST /calls failed 403: {"data":{"call_control_id":"v3:abc"},"errors":[{"code":"10010","title":null,' +
      '"detail":"The destination number is invalid D50. The destination number is a US/CA number that does not have a valid LRN."}]}';
    const { worker, job, activity } = setup({ placeCall: () => Promise.reject(new Error(d50)) });
    await worker.process(job as any, 'tok');
    expect(activity.recordCallFailed).toHaveBeenCalledWith(ORG, LEAD, d50, 'invalid_number');
    expect(activity.markInvalid).toHaveBeenCalledWith(LEAD, expect.stringContaining('D50'));
  });

  it('marks the lead invalid for a premium-rate number refused before dialing, with no retry', async () => {
    const refused = new NumberNotAllowedError({ kind: 'premium', reason: 'This is a premium-rate number.' });
    const { worker, job, slots, activity } = setup({ placeCall: () => Promise.reject(refused) });
    await worker.process(job as any, 'tok');
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(job.updateData).not.toHaveBeenCalledWith(expect.objectContaining({ dialRetried: true }));
    expect(activity.recordCallFailed).toHaveBeenCalledWith(ORG, LEAD, 'This is a premium-rate number.', 'invalid_number');
    expect(activity.markInvalid).toHaveBeenCalledWith(LEAD, 'Invalid number: This is a premium-rate number.');
  });

  it('records a failed call but leaves the lead as is for a country the office has not added', async () => {
    const refused = new NumberNotAllowedError({ kind: 'country', reason: 'This number is in India, which is not one of the countries your office contacts.' });
    const { worker, job, activity } = setup({ placeCall: () => Promise.reject(refused) });
    await worker.process(job as any, 'tok');
    expect(activity.recordCallFailed).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('India'), 'failed');
    expect(activity.markInvalid).not.toHaveBeenCalled();
  });

  it('waits without dialing or recording a failure while our webhook URL is unreachable', async () => {
    const down = () => Promise.reject(new Error('Webhook unreachable: https://x.trycloudflare.com answered 530'));
    const { worker, job, slots, activity, followup } = setup({ placeCall: down });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(job.moveToDelayed).toHaveBeenCalled();
    expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, WEBHOOK_DOWN_HOLD, 'call_worker', 'voice');
    expect(job.updateData).not.toHaveBeenCalledWith(expect.objectContaining({ dialRetried: true }));
    // Nothing was dialed: the mark is taken off, so the next run dials normally.
    expect(job.updateData).toHaveBeenLastCalledWith(expect.not.objectContaining({ dialing: expect.anything() }));
    expect(activity.recordCallFailed).not.toHaveBeenCalled();
  });

  it('waits, without recording a failed call, when Telnyx refuses the office key (F4)', async () => {
    const { worker, job, slots, activity } = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 401: {"errors":[{"code":"10009"}]}')) });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(activity.recordCallFailed).not.toHaveBeenCalled();
    expect(job.updateData).toHaveBeenLastCalledWith(expect.not.objectContaining({ dialing: expect.anything() }));
  });

  it('frees the slot and waits when Telnyx is at capacity', async () => {
    const { worker, job, slots, activity, followup } = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 429: too many requests')) });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(activity.recordCallFailed).not.toHaveBeenCalled();
    // Not lost and not silent: the history says the account had no free line and that it is tried again.
    expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, TELNYX_BUSY_HOLD, 'call_worker', 'voice');
  });
});

describe('isCapacityError', () => {
  it('tells capacity rejections from real failures', () => {
    expect(isCapacityError('Telnyx POST /calls failed 429: slow down')).toBe(true);
    expect(isCapacityError('Channel limit exceeded')).toBe(true);
    expect(isCapacityError('Telnyx POST /calls failed 422: invalid number')).toBe(false);
  });
});

describe('isInvalidNumberError', () => {
  it('matches only the dial rejection for a number that does not exist', () => {
    expect(isInvalidNumberError('failed 403: {"errors":[{"code":"10010","detail":"The destination number is invalid D50."}]}')).toBe(true);
    expect(isInvalidNumberError('Telnyx POST /calls failed 429: too many requests')).toBe(false);
    expect(isInvalidNumberError('Telnyx POST /calls failed 403: D13 destination not allowed by your outbound profile')).toBe(false);
  });
});

describe('callIntent', () => {
  const encode = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64');

  it("reads a step's choices back from a webhook's client_state", () => {
    expect(callIntent(encode({ leadId: 'l', orgId: 'o', voicemail: 'leave', context: ' Follow up on the open house ' }))).toEqual({
      voicemail: 'leave',
      context: 'Follow up on the open house',
    });
  });

  it('ignores anything it does not know, or cannot read', () => {
    expect(callIntent(encode({ voicemail: 'shout', context: 42 }))).toEqual({});
    expect(callIntent('not base64 json')).toEqual({});
    expect(callIntent(undefined)).toEqual({});
  });

  describe('a call that will not be placed is said in the lead history', () => {
    const sequenceJob = (job: any) => ({ ...job, data: { ...job.data, source: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 2 } });

    it('logs call_dropped with why, and which sequence, enrolment and step queued it', async () => {
      const { worker, job, voice, state } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: true, automationPaused: false } });
      await worker.process(sequenceJob(job), 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(state.quietly).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'call_dropped',
          leadId: LEAD,
          reason: expect.stringContaining('asked not to be contacted'),
          payload: { purpose: 'followup', sequenceId: 'seq-1', enrollmentId: 'enr-1', step: 2 },
        }),
      );
    });

    it('checks the very enrolment that queued the call, not just any one of that sequence', async () => {
      const { worker, job, prisma } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false } });
      await worker.process(sequenceJob(job), 'tok');
      expect(prisma.sequenceEnrollment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { leadId: LEAD, sequenceId: 'seq-1', status: 'active', id: 'enr-1' } }));
    });

    it('drops a call to a number that opted out on another lead record', async () => {
      const { worker, job, voice, prisma, state } = setup({ lead: { phone: '+12895550100', normalizedPhone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false } });
      prisma.contactSuppression.findMany.mockResolvedValue([{ normalizedPhone: '+12895550100' }]);
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped' }));
    });
  });

  describe("the office's consent policy", () => {
    const recordedVoice = (followup: any) =>
      followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS }, consent: { sms: 'any', voice: 'recorded' } });

    it('holds a call to a lead without consent on record for an hour, and says why once', async () => {
      const { worker, job, voice, followup } = setup({ lead: { phone: '+1', status: 'contacting', dncStatus: false, automationPaused: false, consentStatus: 'pending' } });
      recordedVoice(followup);
      const before = Date.now();
      await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(job.moveToDelayed.mock.calls[0][0]).toBeGreaterThanOrEqual(before + 60 * 60_000);
      expect(followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, expect.stringContaining('consent'), 'call_worker', 'voice');
    });

    it('holds a callback too, since asking to be called is not consent on record: not placed hours late, a person is asked to call', async () => {
      const callbackAt = new Date(Date.now() - 60_000);
      const { worker, job, voice, followup, state } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, consentStatus: 'pending', callbackAt } });
      recordedVoice(followup);
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).not.toHaveBeenCalled();
      expect(job.moveToDelayed).not.toHaveBeenCalled();
      expect(followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NEEDS_CONSENT_REVIEW);
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped', reason: expect.stringContaining('consent') }));
    });

    it('the imports rule: a callback to an imported lead without consent on record goes to a person; a form lead\'s still goes', async () => {
      const callbackAt = new Date(Date.now() - 60_000);
      const imports = (followup: any) =>
        followup.guardrailsFor.mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits: { ...DEFAULT_LIMITS }, consent: { sms: 'any', voice: 'any', imports: 'recorded' } });
      const base = { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, consentStatus: 'pending', callbackAt };

      const fromCrm = setup({ lead: { ...base, leadSource: { provider: 'HUBSPOT', connectionMethod: 'SYNC' } } });
      imports(fromCrm.followup);
      fromCrm.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await fromCrm.worker.process(fromCrm.job as any, 'tok');
      expect(fromCrm.voice.placeCall).not.toHaveBeenCalled();
      expect(fromCrm.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NEEDS_CONSENT_REVIEW);

      const fromForm = setup({ lead: { ...base, leadSource: { provider: 'TYPEFORM', connectionMethod: 'SYNC' } } });
      imports(fromForm.followup);
      fromForm.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await fromForm.worker.process(fromForm.job as any, 'tok');
      expect(fromForm.voice.placeCall).toHaveBeenCalled();
    });

    it('the default policy still places the callback', async () => {
      const callbackAt = new Date(Date.now() - 60_000);
      const { worker, job, voice } = setup({ lead: { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, consentStatus: 'pending', callbackAt } });
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await worker.process(job as any, 'tok');
      expect(voice.placeCall).toHaveBeenCalled();
    });
  });

  describe('a callback that cannot be placed is never left to lapse', () => {
    const callbackAt = new Date(Date.now() - 60_000);
    const callbackLead = { phone: '+1', status: 'follow_up', dncStatus: false, automationPaused: false, callbackAt };

    it('a dial the provider refuses (not a missing number) flags a person to call', async () => {
      const { worker, job, followup, activity } = setup({ lead: callbackLead, placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 403: account not permitted')) });
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await worker.process(job as any, 'tok');
      expect(activity.recordCallFailed).toHaveBeenCalled();
      expect(followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('with no AI assistant attached nothing is dialed: a strategy or sequence call waits, a callback goes to a person', async () => {
      const block = { code: 'no_assistant', reason: NO_ASSISTANT_HOLD };
      const waits = setup();
      waits.followup.senderReadiness.mockResolvedValue({ sms: null, voice: block });
      const before = Date.now();
      await expect(waits.worker.process(waits.job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
      expect(waits.voice.placeCall).not.toHaveBeenCalled();
      expect(waits.followup.holdOnce).toHaveBeenCalledWith(ORG, LEAD, `Call held — ${NO_ASSISTANT_HOLD}`, 'call_worker', 'voice');
      expect(waits.job.moveToDelayed.mock.calls[0][0]).toBeGreaterThanOrEqual(before + SETUP_RECHECK_MS);

      const cb = setup({ lead: callbackLead });
      cb.followup.senderReadiness.mockResolvedValue({ sms: null, voice: block });
      cb.job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      await cb.worker.process(cb.job as any, 'tok');
      expect(cb.voice.placeCall).not.toHaveBeenCalled();
      expect(cb.followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW);
    });

    it('a sequence or strategy call that fails is left to its sequence (it tries the call again itself)', async () => {
      const { worker, job, followup } = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 403: account not permitted')) });
      await worker.process(job as any, 'tok');
      expect(followup.flagForPerson).not.toHaveBeenCalled();
    });

    it('a job out of tries is logged as dropped, and a callback goes to a person', async () => {
      const { worker, job, followup, state } = setup();
      job.data = { orgId: ORG, leadId: LEAD, source: 'callback', callbackAt: callbackAt.toISOString() };
      job.attemptsMade = 3;
      worker.onFailed(job as any, new Error('redis timeout'));
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'call_dropped', reason: expect.stringContaining('kept failing') }));
      await vi.waitFor(() => expect(followup.flagForPerson).toHaveBeenCalledWith(LEAD, CALLBACK_NOT_PLACED_REVIEW));
    });

    it('a job with tries left, or one only delayed, logs nothing yet', () => {
      const { worker, job, state } = setup();
      job.attemptsMade = 1;
      worker.onFailed(job as any, new Error('redis timeout'));
      worker.onFailed(job as any, new DelayedError());
      expect(state.quietly).not.toHaveBeenCalled();
    });
  });
});
