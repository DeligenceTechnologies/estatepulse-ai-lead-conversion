import { describe, expect, it } from 'vitest';
import { SEQUENCE_PRESETS } from './journey';
import type { Sequence, StepDraft } from './sequencesApi';
import {
  blankStep,
  clockLabel,
  duplicateStep,
  closeOutSentence,
  contactRulesOf,
  effectiveOnlyIf,
  freeName,
  insertStep,
  moveStep,
  openDaysLabel,
  patchStep,
  removeStep,
  stepsFromPreset,
  stepsFromSequence,
  summarizeSteps,
  toEditorStep,
  toPayload,
  waitPatch,
  type EditorStep,
} from './sequenceEditor';

/** The save mapping the old SequenceEditorModal used, copied as it was: the new editor must send the same. */
const oldPayload = (steps: StepDraft[]): StepDraft[] =>
  steps.map((s, i) => ({
    actionType: s.actionType,
    delayMinutes: s.delayMinutes,
    maxAttempts: s.maxAttempts ?? 1,
    ...(s.actionType === 'sms'
      ? { messageTemplate: s.messageTemplate ?? '' }
      : { voicePrompt: s.voicePrompt ?? '', ...(s.voicemail && s.voicemail !== 'default' ? { voicemail: s.voicemail } : {}) }),
    ...(i > 0 && (s.onlyIf?.lastCallMissed || s.onlyIf?.noReply) ? { onlyIf: s.onlyIf } : {}),
  }));

const seq = (steps: Sequence['steps']): Pick<Sequence, 'steps'> => ({ steps });

const channels = (steps: EditorStep[]) => steps.map((s) => s.actionType);

describe('sequence editor: what is saved', () => {
  it('sends every template exactly as the old editor did', () => {
    for (const preset of SEQUENCE_PRESETS) {
      const raw = preset.steps();
      expect(toPayload(stepsFromPreset(preset))).toEqual(oldPayload(raw.map((s) => ({ ...s, messageTemplate: s.messageTemplate ?? '', voicePrompt: s.voicePrompt ?? '' }))));
    }
  });

  it('saves an existing sequence opened and left alone with the same steps it was stored with', () => {
    const stored: Sequence['steps'] = [
      { stepOrder: 1, actionType: 'voice', delayMinutes: 1440, messageTemplate: null, voicePrompt: 'First try', maxAttempts: 1, voicemail: 'skip' },
      { stepOrder: 2, actionType: 'sms', delayMinutes: 5, messageTemplate: 'Hi {{firstName}}', voicePrompt: null, maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { stepOrder: 3, actionType: 'voice', delayMinutes: 2880, messageTemplate: null, voicePrompt: null, maxAttempts: 3, onlyIf: { noReply: true } },
      { stepOrder: 4, actionType: 'sms', delayMinutes: 0, messageTemplate: 'Last one', voicePrompt: null, maxAttempts: 1 },
    ];
    const payload = toPayload(stepsFromSequence(seq(stored)));
    expect(payload).toEqual(oldPayload(stored.map((s) => ({ ...s, messageTemplate: s.messageTemplate ?? '', voicePrompt: s.voicePrompt ?? '' }))));
    // maxAttempts the UI never shows still goes back as it was.
    expect(payload[2].maxAttempts).toBe(3);
    expect(payload[0]).toEqual({ actionType: 'voice', delayMinutes: 1440, maxAttempts: 1, voicePrompt: 'First try', voicemail: 'skip' });
  });

  it('never sends a condition on the first step, the default voicemail, or the unused text of the other type', () => {
    const steps = [
      { ...blankStep('sms'), messageTemplate: 'Hello', voicePrompt: 'left over from a call', onlyIf: { noReply: true } },
      { ...blankStep('voice'), messageTemplate: 'left over from a text', voicemail: 'default' as const },
    ];
    expect(toPayload(steps)).toEqual([
      { actionType: 'sms', delayMinutes: 1440, maxAttempts: 1, messageTemplate: 'Hello' },
      { actionType: 'voice', delayMinutes: 1440, maxAttempts: 1, voicePrompt: '' },
    ]);
  });

  it('keeps both texts while a step switches type, so switching back loses nothing', () => {
    const [step] = stepsFromPreset(SEQUENCE_PRESETS[0]);
    const asText = patchStep([step], 0, { actionType: 'sms', messageTemplate: 'A text' });
    const back = patchStep(asText, 0, { actionType: 'voice' });
    expect(back[0].voicePrompt).toBe(step.voicePrompt);
    expect(back[0].messageTemplate).toBe('A text');
  });
});

describe('sequence editor: changing the list', () => {
  const base = () => stepsFromPreset(SEQUENCE_PRESETS.find((p) => p.key === 'no-answer')!); // call, text (missed), call (no reply), text (missed)

  it('applies each condition only where it fits after a move, as the server does on save', () => {
    const steps = base();
    // Moving the text with "only if the call was missed" to the top: the first step never has a condition.
    const moved = moveStep(steps, 1, -1);
    expect(channels(moved)).toEqual(['sms', 'voice', 'voice', 'sms']);
    expect(effectiveOnlyIf(moved, 0)).toBeUndefined();
    // The call that had "only if no reply" now follows a call: that condition no longer fits.
    expect(effectiveOnlyIf(moved, 2)).toBeUndefined();
    const sent = toPayload(moved);
    expect(sent[0].onlyIf).toBeUndefined();
    expect(sent[2].onlyIf).toBeUndefined();
    // The last text still follows a call, so its "only if missed" stays.
    expect(sent[3].onlyIf).toEqual({ lastCallMissed: true });
    // Out of range: nothing moves.
    expect(moveStep(steps, 0, -1)).toBe(steps);
    expect(moveStep(steps, steps.length - 1, 1)).toBe(steps);
  });

  it('removes a step and refits, but never the last one left', () => {
    const steps = base();
    const fewer = removeStep(steps, 0);
    expect(fewer).toHaveLength(3);
    expect(toPayload(fewer)[0].onlyIf).toBeUndefined();
    const one = [blankStep('sms')];
    expect(removeStep(one, 0)).toBe(one);
  });

  it('keeps a condition through a rearrangement that puts the step back where it fits', () => {
    // Put a text in after step 3, then delete it. Step 4's "only if step 3's call was missed"
    // stops fitting while the text stands before it, and applies again once it is gone.
    const steps = base();
    const copyMoved = insertStep(steps, { ...blankStep('sms'), messageTemplate: 'x' }, 3);
    expect(effectiveOnlyIf(copyMoved, 4)).toBeUndefined();
    const back = removeStep(copyMoved, 3);
    expect(back.map((s) => s.key)).toEqual(steps.map((s) => s.key));
    expect(toPayload(back)).toEqual(toPayload(steps));
    expect(toPayload(back)[3].onlyIf).toEqual({ lastCallMissed: true });
  });

  it('inserts at a position, clamped to the list', () => {
    const steps = base();
    const added = insertStep(steps, blankStep('sms'), 99);
    expect(added).toHaveLength(steps.length + 1);
    expect(added[added.length - 1].actionType).toBe('sms');
  });

  it('turns a typed wait into minutes, and a half-typed one into NaN for the checks to catch', () => {
    expect(waitPatch(2, 'days')).toEqual({ wait: { value: 2, unit: 'days' }, delayMinutes: 2880 });
    expect(waitPatch(1.5, 'hours').delayMinutes).toBeNaN();
    expect(waitPatch(NaN, 'hours').delayMinutes).toBeNaN();
  });

  it('gives each step a key of its own', () => {
    const keys = new Set(Array.from({ length: 50 }, () => toEditorStep({ actionType: 'sms', delayMinutes: 0 }).key));
    expect(keys.size).toBe(50);
  });
});

describe('sequence editor: reading it back', () => {
  it('counts the calls and texts and the time to the last step', () => {
    const s = summarizeSteps([
      { actionType: 'voice', delayMinutes: 1440 },
      { actionType: 'sms', delayMinutes: 5 },
      { actionType: 'sms', delayMinutes: NaN },
    ]);
    expect(s).toEqual({ calls: 1, texts: 2, totals: [1440, 1445, 1445], span: 1445 });
  });

  it('suggests a name no other sequence has', () => {
    expect(freeName('Warm lead', [])).toBe('Warm lead');
    expect(freeName('Warm lead', ['warm lead', 'Warm lead 2'])).toBe('Warm lead 3');
  });

  it('reads the close-out back', () => {
    expect(closeOutSentence(48, true)).toBe('Wait 2 days after the final follow-up. If the lead doesn’t respond, update their status to Unresponsive.');
    expect(closeOutSentence(5, false)).toBe('Wait 5 hours after the final follow-up. If the lead doesn’t respond, keep them in Follow-up.');
  });
});

describe('sequence editor: contact rules, read-only', () => {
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

  it('turns the stored quiet hours into contact hours, as the Contact rules card does', () => {
    const rules = contactRulesOf({ respectQuietHours: true, quietHours: { start: '20:00', end: '09:00' }, skipDays: [0], limits: { callsPerDay: 1, smsPerDay: 0, redialGapMinutes: 30, chatQuietMinutes: 30 } });
    expect(rules.hours).toBe('9 AM to 8 PM');
    expect(rules.days).toBe('Mon–Sat');
    expect(rules.limits.callsPerDay).toBe(1);
    // Nothing stored: the legal window and the default limits.
    const none = contactRulesOf(null);
    expect(none.hours).toBe('8 AM to 9 PM');
    expect(none.limits).toMatchObject({ callsPerDay: 2, smsPerDay: 3 });
  });
});

describe('step ids', () => {
  const stored = (id?: string) => ({ ...(id ? { id } : {}), stepOrder: 1, actionType: 'sms' as const, delayMinutes: 60, messageTemplate: 'Hi', voicePrompt: null, maxAttempts: 1 });

  it('sends each loaded step back with its id, so leads in the sequence keep their place', () => {
    const steps = [toEditorStep(stored('a1')), toEditorStep(stored())];
    const payload = toPayload(steps);
    expect(payload[0].id).toBe('a1');
    expect('id' in payload[1]).toBe(false);
  });

  it('a duplicated step is a new step, without the id of the one it copies', () => {
    const steps = duplicateStep([toEditorStep(stored('a1'))], 0);
    expect(toPayload(steps).map((s) => s.id)).toEqual(['a1', undefined]);
  });
});
