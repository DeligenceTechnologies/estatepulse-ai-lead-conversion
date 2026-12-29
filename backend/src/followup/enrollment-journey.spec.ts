import { CallDisposition, CallStatus, EnrollmentStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { journeySteps, stepMinutes, type JourneyLogEntry } from './enrollment-journey';
import type { SequenceStep } from './followup.service';

const DAY = 1440;
const T0 = new Date('2026-12-20T15:00:00Z');
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);

const text = (id: string, delay: number, extra: Partial<SequenceStep> = {}): SequenceStep => ({
  id,
  actionType: 'sms',
  delayMinutes: delay,
  messageTemplate: `Hi from ${id}`,
  voicePrompt: null,
  maxAttempts: 1,
  ...extra,
});
const call = (id: string, delay: number, extra: Partial<SequenceStep> = {}): SequenceStep => ({
  id,
  actionType: 'voice',
  delayMinutes: delay,
  messageTemplate: null,
  voicePrompt: `Call about ${id}`,
  maxAttempts: 1,
  ...extra,
});
const entry = (type: string, stepId: string, minute: number, reason: string | null = null, enrollmentId = 'e1'): JourneyLogEntry => ({
  type,
  reason,
  payload: { enrollmentId, stepId },
  createdAt: at(minute),
});

// Text Day 0, call Day 2, "text if the call was missed" Day 2, text Day 5.
const STEPS = [text('t1', 0), call('c2', 2 * DAY), text('t3', 5, { onlyIf: { lastCallMissed: true } }), text('t4', 3 * DAY - 5)];
const enrollment = (o: Partial<Parameters<typeof journeySteps>[0]['enrollment']> = {}) => ({
  id: 'e1',
  status: EnrollmentStatus.active,
  currentStep: 1,
  nextActionAt: null,
  completedAt: null,
  ...o,
});
const run = (o: Partial<Parameters<typeof journeySteps>[0]> = {}) =>
  journeySteps({ steps: STEPS, enrollment: enrollment(), closeOutHours: 48, closeOutUnresponsive: true, log: [], calls: [], ...o });

describe('stepMinutes', () => {
  it('is each step\'s minute after joining, the builder\'s Day N', () => {
    expect(stepMinutes(STEPS)).toEqual([0, 2 * DAY, 2 * DAY + 5, 5 * DAY]);
  });
});

describe('journeySteps: one lead\'s way through its sequence', () => {
  it('a lead halfway: what each step did, the one it waits for, and when the rest are expected', () => {
    const due = at(5 * DAY);
    const { steps, closeOut } = run({
      enrollment: enrollment({ currentStep: 4, nextActionAt: due }),
      log: [
        entry('step_started', 't1', 0),
        entry('step_sent', 't1', 0),
        entry('step_sent', 'c2', 2 * DAY, 'Call queued'),
        entry('step_skipped', 't3', 2 * DAY + 10, 'The last call was answered'),
        // Another time the lead was in a sequence: not this one.
        entry('step_sent', 't4', 10, null, 'e-other'),
      ],
      calls: [{ status: CallStatus.completed, disposition: CallDisposition.no_answer, createdAt: at(2 * DAY + 1) }],
    });
    expect(steps.map((s) => [s.index, s.state, s.outcome])).toEqual([
      [1, 'done', 'Text sent'],
      [2, 'done', 'No answer'],
      [3, 'skipped', 'Skipped'],
      [4, 'current', null],
    ]);
    expect(steps[2].detail).toBe('The last call was answered');
    expect(steps[3].at).toBe(due.toISOString());
    expect(steps[1].text).toBe('Call about c2');
    expect(steps[2].onlyIf).toEqual({ lastCallMissed: true });
    // The wait after the last step: 48 h after the last step is expected.
    expect(closeOut).toEqual({ state: 'upcoming', at: new Date(due.getTime() + 48 * 3_600_000).toISOString(), hours: 48, unresponsive: true });
  });

  it('steps still ahead are expected as far after the current one as their days are', () => {
    const due = at(2 * DAY);
    const { steps } = run({ enrollment: enrollment({ currentStep: 2, nextActionAt: due }), log: [entry('step_sent', 't1', 0)] });
    expect(steps[1]).toMatchObject({ state: 'current', at: due.toISOString(), estimated: false });
    expect(steps[2]).toMatchObject({ state: 'upcoming', at: new Date(due.getTime() + 5 * 60_000).toISOString(), estimated: true });
    expect(steps[3]).toMatchObject({ state: 'upcoming', at: new Date(due.getTime() + 3 * DAY * 60_000).toISOString() });
  });

  it('a call queued but not placed yet, a call being retried, a call that was never placed', () => {
    const sent = [entry('step_sent', 't1', 0), entry('step_sent', 'c2', 2 * DAY, 'Call queued')];
    const queued = run({ enrollment: enrollment({ currentStep: 3, nextActionAt: at(2 * DAY + 5) }), log: sent }).steps;
    expect(queued[1]).toMatchObject({ state: 'current', outcome: 'Call queued' });
    // One step to watch at a time: the "text if missed" after it is due, but waits behind the call.
    expect(queued[2]).toMatchObject({ state: 'upcoming', at: at(2 * DAY + 5).toISOString(), estimated: false });

    const failedOnce = [{ status: CallStatus.failed, disposition: CallDisposition.failed, createdAt: at(2 * DAY + 1) }];
    const retrying = run({
      enrollment: enrollment({ currentStep: 3 }),
      log: [...sent, entry('step_retry', 'c2', 2 * DAY + 2, 'placed once more in 30 min')],
      calls: failedOnce,
    });
    expect(retrying.steps[1]).toMatchObject({ state: 'current', outcome: 'Retrying', detail: 'placed once more in 30 min' });

    const dropped = run({
      enrollment: enrollment({ currentStep: 3 }),
      log: [...sent, { type: 'call_dropped', reason: 'Call not placed: the lead opted out', payload: { enrollmentId: 'e1', step: 2 }, createdAt: at(2 * DAY + 1) }],
    });
    expect(dropped.steps[1]).toMatchObject({ state: 'failed', outcome: 'Call not placed', detail: 'Call not placed: the lead opted out' });
  });

  it('a call that did not go through failed; voicemail is the step done', () => {
    const sent = [entry('step_sent', 't1', 0), entry('step_sent', 'c2', 2 * DAY, 'Call queued')];
    const failed = run({ enrollment: enrollment({ currentStep: 3 }), log: sent, calls: [{ status: CallStatus.failed, disposition: CallDisposition.invalid_number, createdAt: at(2 * DAY + 1) }] });
    expect(failed.steps[1]).toMatchObject({ state: 'failed', outcome: 'Invalid number' });
    const voicemail = run({ enrollment: enrollment({ currentStep: 3 }), log: sent, calls: [{ status: CallStatus.completed, disposition: CallDisposition.voicemail, createdAt: at(2 * DAY + 1) }] });
    expect(voicemail.steps[1]).toMatchObject({ state: 'done', outcome: 'Voicemail' });
  });

  it('only the calls placed between this step and the next count for it', () => {
    const { steps } = run({
      enrollment: enrollment({ currentStep: 4 }),
      log: [entry('step_sent', 't1', 0), entry('step_sent', 'c2', 2 * DAY), entry('step_sent', 't3', 2 * DAY + 10)],
      calls: [
        { status: CallStatus.completed, disposition: CallDisposition.connected, createdAt: at(30) }, // before the call step: a manual call
        { status: CallStatus.completed, disposition: CallDisposition.busy, createdAt: at(2 * DAY + 1) },
        { status: CallStatus.completed, disposition: CallDisposition.connected, createdAt: at(2 * DAY + 60) }, // after the next step began
      ],
    });
    expect(steps[1]).toMatchObject({ state: 'done', outcome: 'Busy' });
  });

  it('stopped: the steps it never reached say so, and so does the wait after the last', () => {
    const { steps, closeOut } = run({ enrollment: enrollment({ status: EnrollmentStatus.stopped, currentStep: 2 }), log: [entry('step_sent', 't1', 0)] });
    expect(steps.map((s) => s.state)).toEqual(['done', 'not_reached', 'not_reached', 'not_reached']);
    expect(closeOut.state).toBe('not_reached');
  });

  it('every step ran: the lead has until the close-out to answer; finished: the close-out is done', () => {
    const end = at(7 * DAY);
    expect(run({ enrollment: enrollment({ currentStep: 5, nextActionAt: end }) }).closeOut).toMatchObject({ state: 'current', at: end.toISOString() });
    expect(run({ enrollment: enrollment({ status: EnrollmentStatus.completed, currentStep: 5, completedAt: end }) }).closeOut).toMatchObject({ state: 'done', at: end.toISOString() });
  });

  it('a step added in front of where the lead already was is "Not sent", not a step to come', () => {
    const { steps } = run({ enrollment: enrollment({ currentStep: 3, nextActionAt: at(2 * DAY + 5) }), log: [entry('step_sent', 'c2', 2 * DAY)] });
    expect(steps[0]).toMatchObject({ state: 'skipped', outcome: 'Not sent' });
  });

  it('a paused lead keeps its due step, and its later steps are still expected', () => {
    const due = at(2 * DAY);
    const { steps } = run({ enrollment: enrollment({ status: EnrollmentStatus.paused, currentStep: 2, nextActionAt: due }), log: [entry('step_sent', 't1', 0)] });
    expect(steps[1]).toMatchObject({ state: 'current', at: due.toISOString() });
    expect(steps[3].state).toBe('upcoming');
  });
});

/** QA L-30: a sent step showed the raw wording "Hi {First name}" although the lead got "Hi Ana". */
describe('a text step as the lead reads it', () => {
  it('puts in the lead and office names, the way the sender does', async () => {
    const { withNames } = await import('./enrollment-journey');
    const names = { firstName: 'Ana', lastName: '', fullName: 'Ana', brokerage: 'Maple Realty' };
    expect(withNames('Hi {{firstName}} {{lastName}}, this is {{brokerage}}.', names)).toBe('Hi Ana, this is Maple Realty.');
    // Other details stay placeholders: the page shows them by their label.
    expect(withNames('Still looking around {{location}}?', names)).toBe('Still looking around {{location}}?');
    expect(withNames('Hi {{firstName}}')).toBe('Hi {{firstName}}');
  });

  it('the step list carries the filled-in wording', () => {
    const steps = [{ id: 's1', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Hi {{firstName}}, still looking?' }] as never;
    const out = journeySteps({ steps, enrollment: { id: 'e1', status: 'active', currentStep: 1, nextActionAt: null, completedAt: null } as never, closeOutHours: 48, closeOutUnresponsive: true, log: [], calls: [], names: { firstName: 'Ana' } });
    expect(out.steps[0].text).toBe('Hi Ana, still looking?');
  });
});
