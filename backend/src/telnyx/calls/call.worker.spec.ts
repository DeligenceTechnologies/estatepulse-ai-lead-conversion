import { DelayedError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callIntent } from './call.types';
import { DEFAULT_LIMITS } from '@/followup/journey';
import { NumberNotAllowedError } from '../destinations';
import { CallWorker, SEQUENCE_OFF_RECHECK_MS, isCapacityError, isInvalidNumberError, isTransientDialError } from './call.worker';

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
  } = {},
) {
  const lead = overrides.lead === undefined ? { phone: '+12895550100', status: 'contacting', dncStatus: false, automationPaused: false } : overrides.lead;
  const prisma = {
    lead: { findUnique: vi.fn().mockResolvedValue(lead) },
    call: {
      count: vi.fn().mockResolvedValue(overrides.liveCalls ?? 0),
      findFirst: vi.fn().mockResolvedValue(overrides.lastCall ?? null),
    },
    calendarMeeting: { count: vi.fn().mockResolvedValue(overrides.meetings ?? 0) },
    message: { findFirst: vi.fn().mockResolvedValue(overrides.lastText ? { createdAt: overrides.lastText } : null) },
    sequenceEnrollment: { findFirst: vi.fn().mockResolvedValue(overrides.enrolment === undefined ? { sequence: { status: 'active' } } : overrides.enrolment) },
    organizationSetting: { findUnique: vi.fn().mockResolvedValue({ maxConcurrentCalls: 2 }) },
  };
  const config = { get: vi.fn() };
  const limits = { ...DEFAULT_LIMITS, ...(overrides.redialGapMinutes === undefined ? {} : { redialGapMinutes: overrides.redialGapMinutes }) };
  const followup = { guardrailsFor: vi.fn().mockResolvedValue({ timeZone: 'UTC', quiet: undefined, skipDays: [], limits }), holdOnce: vi.fn() };
  const voice = { placeCall: vi.fn(overrides.placeCall ?? (() => Promise.resolve({ call_control_id: 'ccid-1' }))) };
  const activity = { startCall: vi.fn(), recordCallFailed: vi.fn(), markInvalid: vi.fn() };
  const slots = {
    acquire: vi.fn().mockResolvedValue(overrides.slot ?? true),
    rename: vi.fn(),
    release: vi.fn(),
  };
  const worker = new CallWorker(prisma as any, config as any, followup as any, voice as any, activity as any, slots as any);
  const job = { id: 'job-1', name: 'dial', data: { orgId: ORG, leadId: LEAD, source: 'strategy' } as Record<string, unknown>, moveToDelayed: vi.fn(), updateData: vi.fn() };
  return { worker, job, prisma, voice, activity, slots, followup };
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
    expect(voice.placeCall).toHaveBeenCalledWith(ORG, '+12895550100', { leadId: LEAD, orgId: ORG });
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
    expect(voice.placeCall).toHaveBeenCalledWith(ORG, '+12895550100', { leadId: LEAD, orgId: ORG, ...intent });
    expect(activity.startCall).toHaveBeenCalledWith(ORG, LEAD, 'ccid-1', intent);
  });

  describe('a callback', () => {
    const AT = '2026-10-28T11:30:00.000Z';
    const callbackJob = (job: any) => ({ ...job, data: { ...job.data, source: 'callback', callbackAt: AT } });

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
        const { worker, job, voice } = setup({ lastCall: { disposition, endedAt } });
        await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
        expect(job.moveToDelayed).toHaveBeenCalledWith(endedAt.getTime() + 30 * 60_000, 'tok');
        expect(voice.placeCall).not.toHaveBeenCalled();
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
    expect(job.updateData).not.toHaveBeenCalled();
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
    const { worker, job, slots, activity } = setup({ placeCall: down });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(job.moveToDelayed).toHaveBeenCalled();
    expect(job.updateData).not.toHaveBeenCalled();
    expect(activity.recordCallFailed).not.toHaveBeenCalled();
  });

  it('frees the slot and waits when Telnyx is at capacity', async () => {
    const { worker, job, slots, activity } = setup({ placeCall: () => Promise.reject(new Error('Telnyx POST /calls failed 429: too many requests')) });
    await expect(worker.process(job as any, 'tok')).rejects.toBeInstanceOf(DelayedError);
    expect(slots.release).toHaveBeenCalledWith(ORG, 'job-1');
    expect(activity.recordCallFailed).not.toHaveBeenCalled();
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
});
