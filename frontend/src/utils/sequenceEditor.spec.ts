import { describe, expect, it } from 'vitest';
import { SEQUENCE_PRESETS } from './journey';
import type { Sequence, StepDraft } from './sequencesApi';
import { sequencePhase } from './sequencesApi';
import {
  MISSED_CALL_TEXT,
  branchLabel,
  clockLabel,
  contactRulesOf,
  firstStepIssue,
  freeName,
  fromDrafts,
  hasMissedText,
  isBranch,
  launchLine,
  missedTextFor,
  newStep,
  openDaysLabel,
  orderSteps,
  patchStep,
  planSummary,
  presetTags,
  removeStep,
  sendingWindowLine,
  setDay,
  situationOwners,
  stepIssue,
  stepTimes,
  stepsFromPreset,
  stepsFromSequence,
  stepsLine,
  toPayload,
  type EditorStep,
} from './sequenceEditor';

const DAY = 1440;
const sms = (delayMinutes: number, extra: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'sms', delayMinutes, messageTemplate: 'Hi {{firstName}}', maxAttempts: 1, ...extra });
const call = (delayMinutes: number, extra: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'voice', delayMinutes, voicePrompt: '', maxAttempts: 1, ...extra });
const kinds = (steps: EditorStep[]) => orderSteps(steps).map((s) => `${s.day}:${s.actionType}${s.missed ? '?' : ''}`);

describe('days: what is shown and what is saved', () => {
  it('puts each stored step on its day, Day 0 being the day they join', () => {
    const steps = fromDrafts([call(0), sms(5, { onlyIf: { lastCallMissed: true } }), call(DAY - 5), sms(2 * DAY)]);
    expect(steps.map((s) => s.day)).toEqual([0, 0, 1, 3]);
    expect(steps[1]).toMatchObject({ missed: true, parentKey: steps[0].key, offset: 5 });
  });

  it('saves a stored sequence opened and left alone exactly as it was, hours and minutes kept', () => {
    const stored = [call(90), sms(5, { onlyIf: { lastCallMissed: true } }), sms(2 * DAY + 30), call(3 * DAY, { onlyIf: { noReply: true }, voicemail: 'leave' })];
    expect(toPayload(fromDrafts(stored))).toEqual(stored);
  });

  it('saves every playbook exactly as it is defined', () => {
    for (const p of SEQUENCE_PRESETS) expect(toPayload(stepsFromPreset(p)), p.key).toEqual(p.steps());
  });

  it('keeps a condition only where it fits, as the server does', () => {
    // "Missed" after a text and "no reply" after a call do not apply; "no reply" after a text does, and its box shows.
    const steps = fromDrafts([sms(0), sms(DAY, { onlyIf: { lastCallMissed: true } }), call(DAY, { onlyIf: { noReply: true } }), sms(DAY, { onlyIf: { noReply: true } })]);
    expect(steps.map((s) => [s.missed, s.noReply, s.showNoReply])).toEqual([
      [false, false, false],
      [false, false, false],
      [false, true, true],
      [false, false, false],
    ]);
  });

  it('turns days back into waits from the step before, in running order', () => {
    const steps = [{ ...newStep('voice', []), day: 3 }, newStep('sms', [])];
    expect(toPayload(steps).map((s) => [s.actionType, s.delayMinutes])).toEqual([
      ['sms', 0],
      ['voice', 3 * DAY],
    ]);
    expect(stepTimes(steps)).toEqual([0, 3 * DAY]);
  });

  it('sends each loaded step back with its id, and a new one without', () => {
    const steps = [...stepsFromSequence({ steps: [{ id: 'a1', stepOrder: 1, actionType: 'sms', delayMinutes: 60, messageTemplate: 'Hi', voicePrompt: null, maxAttempts: 1 }] } as Pick<Sequence, 'steps'>)];
    const withNew = [...steps, { ...newStep('voice', steps), messageTemplate: '' }];
    expect(toPayload(withNew).map((s) => s.id)).toEqual(['a1', undefined]);
  });

  it('never sends the default voicemail or the text of the other type', () => {
    const [step] = fromDrafts([call(0, { voicemail: 'default' })]);
    const payload = toPayload([{ ...step, messageTemplate: 'left over' }]);
    expect(payload[0]).toEqual({ actionType: 'voice', delayMinutes: 0, maxAttempts: 1, voicePrompt: '' });
  });
});

describe('adding steps', () => {
  it('the first step is on Day 0, each later one two days after the last', () => {
    const first = newStep('voice', []);
    expect(first.day).toBe(0);
    const second = newStep('sms', [first, { ...first, key: 'x', day: 5 }]);
    expect(second.day).toBe(7);
    expect(second).toMatchObject({ missed: false, noReply: false, messageTemplate: '' });
  });

  it('"Text them if they don’t pick up" is a text on the call’s day, right after it, only if it was missed', () => {
    const c = { ...newStep('voice', []), day: 2 };
    const t = missedTextFor(c);
    expect(t).toMatchObject({ actionType: 'sms', day: 2, missed: true, parentKey: c.key, messageTemplate: MISSED_CALL_TEXT });
    const payload = toPayload([c, t]);
    expect(payload[1]).toMatchObject({ delayMinutes: 5, onlyIf: { lastCallMissed: true } });
    expect(hasMissedText([c, t], c.key)).toBe(true);
  });

  it('a missed-call text stays right after its call, whatever else is on that day', () => {
    const c = newStep('voice', []);
    const plain = { ...newStep('sms', []), messageTemplate: 'Plain' };
    const t = missedTextFor(c);
    // Added in the order call, missed text, plain text: still call, missed text, then the plain text.
    expect(kinds([c, t, plain])).toEqual(['0:voice', '0:sms?', '0:sms']);
    expect(kinds([plain, c, t])).toEqual(['0:sms', '0:voice', '0:sms?']);
    expect(isBranch(orderSteps([plain, c, t]), 2)).toBe(true);
  });

  it('moving a call to another day takes its missed-call text along', () => {
    const c = newStep('voice', []);
    const t = missedTextFor(c);
    const moved = setDay([c, t], c.key, 4);
    expect(moved.map((s) => s.day)).toEqual([4, 4]);
    // The text moved on its own leaves the call where it is.
    expect(setDay([c, t], t.key, 1).map((s) => s.day)).toEqual([0, 1]);
  });

  it('deleting a call deletes its missed-call text; deleting the text leaves the call', () => {
    const c = newStep('voice', []);
    const t = missedTextFor(c);
    const other = newStep('sms', [c]);
    expect(removeStep([c, t, other], c.key).map((s) => s.key)).toEqual([other.key]);
    expect(removeStep([c, t, other], t.key).map((s) => s.key)).toEqual([c.key, other.key]);
  });

  it('unticking "only if the call was missed" makes it a plain text, and ticking it again puts it back', () => {
    const c = newStep('voice', []);
    const t = missedTextFor(c);
    const off = patchStep([c, t], t.key, { missed: false });
    expect(toPayload(off)[1].onlyIf).toBeUndefined();
    const on = patchStep(off, t.key, { missed: true });
    expect(toPayload(on)[1].onlyIf).toEqual({ lastCallMissed: true });
  });
});

describe('what to fix', () => {
  it('a missed-call text with no call right before it says so', () => {
    const c = newStep('voice', []);
    const t = { ...missedTextFor(c), day: 3 };
    const between = { ...newStep('sms', []), day: 2, messageTemplate: 'Hello' };
    const ordered = orderSteps([c, between, t]);
    expect(stepIssue(ordered, 2)).toContain('no AI call comes right before it');
    // On a later day with nothing in between it still follows the call: fine, and labelled with the call's day.
    const fine = orderSteps([c, t]);
    expect(stepIssue(fine, 1)).toBeNull();
    expect(branchLabel(fine, 1)).toBe('If they didn’t pick up on Day 0');
    expect(branchLabel(orderSteps([c, missedTextFor(c)]), 1)).toBe('If they don’t pick up');
  });

  it('an empty text, an unknown {detail} and a day out of range are named, with the step number', () => {
    const empty = newStep('sms', []);
    expect(firstStepIssue([empty])).toMatchObject({ number: 1, message: 'Write the text this step sends.' });
    const unknown = { ...newStep('sms', []), messageTemplate: 'Hi {Agent}' };
    expect(firstStepIssue([newStep('voice', []), unknown])?.message).toBe('{Agent} isn’t a detail we can fill in. Use the buttons under the message to add one.');
    expect(firstStepIssue([{ ...newStep('voice', []), day: 400 }])?.message).toBe('Pick a day from 0 to 365.');
    expect(firstStepIssue([newStep('voice', [])])).toBeNull();
  });
});

describe('reading it back', () => {
  it('the steps line, the list line and the launch line', () => {
    const c = newStep('voice', []);
    const t = missedTextFor(c);
    const later = { ...newStep('voice', [c]), day: 7 };
    expect(stepsLine([])).toBe('0 calls · 0 texts · through Day 0');
    expect(stepsLine([c, t, later])).toBe('2 calls · 1 text · through Day 7');
    expect(launchLine([c, t, later])).toBe('2 AI calls and 1 text, Day 0 to Day 7');
    expect(launchLine([t])).toBe('1 text, on Day 0');
    expect(planSummary([])).toBe('No steps yet');
    expect(planSummary(toPayload([c, t, later]))).toBe('2 calls · 1 text · through Day 7');
  });

  it('a playbook shows its steps by day, with the missed-call text marked', () => {
    const tags = presetTags(SEQUENCE_PRESETS.find((p) => p.key === 'no-answer')!);
    expect(tags).toEqual([
      { label: 'Day 1 · Call', tone: 'call' },
      { label: 'Day 1 · Text if missed', tone: 'missed' },
      { label: 'Day 3 · Call', tone: 'call' },
      { label: 'Day 7 · Text', tone: 'text' },
    ]);
  });

  it('suggests a name no other sequence has', () => {
    expect(freeName('Untitled sequence', [])).toBe('Untitled sequence');
    expect(freeName('Warm lead', ['warm lead', 'Warm lead 2'])).toBe('Warm lead 3');
  });

  it('knows which categories a live sequence already has, leaving out the one being edited', () => {
    const s = (id: string, status: Sequence['status'], enrollTriggers: Sequence['enrollTriggers']) => ({ id, name: id, status, enrollTriggers }) as Sequence;
    const all = [s('a', 'active', ['qualified_warm']), s('b', 'inactive', ['qualified_cold']), s('c', 'active', ['qualified_cold'])];
    expect([...situationOwners(all).keys()]).toEqual(['qualified_warm', 'qualified_cold']);
    expect(situationOwners(all, 'a').has('qualified_warm')).toBe(false);
  });

  it('a sequence is a draft until it ran, then live or paused', () => {
    const counts = { activeCount: 0, pausedCount: 0, completedCount: 0, stoppedCount: 0 };
    expect(sequencePhase({ status: 'inactive', ...counts })).toBe('draft');
    expect(sequencePhase({ status: 'active', ...counts })).toBe('live');
    expect(sequencePhase({ status: 'inactive', ...counts, completedCount: 1 })).toBe('paused');
    // Launched, then turned off before anyone joined: paused, with its On switch, not a draft.
    expect(sequencePhase({ status: 'inactive', ...counts, launchedAt: '2026-12-23T10:00:00.000Z' })).toBe('paused');
    expect(sequencePhase({ status: 'inactive', ...counts, launchedAt: null })).toBe('draft');
  });
});

describe('contact rules, read-only', () => {
  it('writes clock times the way people say them', () => {
    expect(clockLabel('09:00')).toBe('9 AM');
    expect(clockLabel('20:30')).toBe('8:30 PM');
    expect(clockLabel('12:00')).toBe('12 PM');
    expect(clockLabel('00:15')).toBe('12:15 AM');
  });

  it('names the open days, from Monday', () => {
    expect(openDaysLabel([])).toBe('Every day');
    expect(openDaysLabel([0, 6])).toBe('Mon–Fri');
    expect(openDaysLabel([1])).toBe('Tue–Sun');
    expect(openDaysLabel([1, 2, 3, 4, 5])).toBe('Sat, Sun');
    expect(openDaysLabel([0, 2, 4, 6])).toBe('Mon, Wed, Fri');
  });

  it('turns the stored quiet hours into the sending window', () => {
    const rules = contactRulesOf({ respectQuietHours: true, quietHours: { start: '20:00', end: '09:00' }, skipDays: [0], limits: { callsPerDay: 1, smsPerDay: 0, redialGapMinutes: 30, chatQuietMinutes: 30 } });
    expect(rules.hours).toBe('9 AM – 8 PM');
    expect(rules.days).toBe('Mon–Sat');
    expect(rules.limits.callsPerDay).toBe(1);
    expect(sendingWindowLine(rules)).toBe('Calls and texts only go out 9 AM – 8 PM, Mon–Sat, in the lead’s time zone.');
    const none = contactRulesOf(null);
    expect(sendingWindowLine(none)).toBe('Calls and texts only go out 8 AM – 9 PM in the lead’s time zone.');
    expect(none.limits).toMatchObject({ callsPerDay: 2, smsPerDay: 3 });
  });
});
