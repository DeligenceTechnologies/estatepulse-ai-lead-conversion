import { describe, expect, it } from 'vitest';
import { stepConditionHint } from './stepConditionHint';

describe('the line under a step’s "When" choice', () => {
  it('never says "Sent even if they replied": a text is skipped once the lead has texted', () => {
    const hint = stepConditionHint({ channel: 'sms', previous: 'sms', only: false });
    expect(hint).not.toMatch(/even if they replied/i);
    expect(hint).toMatch(/skipped anyway once the lead has texted/);
  });

  it('a call step on "Every time" after a text: it waits for the chat to go quiet, then goes ahead', () => {
    const hint = stepConditionHint({ channel: 'voice', previous: 'sms', only: false });
    expect(hint).toMatch(/waits until the chat has been quiet/);
    expect(hint).toMatch(/2 minutes at least/);
    expect(hint).toMatch(/then goes ahead/);
  });

  it('"Only if they haven’t texted back" skips the step, text or call', () => {
    expect(stepConditionHint({ channel: 'sms', previous: 'sms', only: true })).toBe('Skipped once the lead has texted you.');
    expect(stepConditionHint({ channel: 'voice', previous: 'sms', only: true })).toBe('Skipped once the lead has texted you.');
  });

  it('a call is "placed", a text is "sent"', () => {
    expect(stepConditionHint({ channel: 'voice', previous: 'voice', only: true })).toMatch(/^Placed only if they did not pick up/);
    expect(stepConditionHint({ channel: 'sms', previous: 'voice', only: true })).toMatch(/^Sent only if they did not pick up/);
  });

  it('after a call on "Every time": a pick-up skips the later steps, and a reply is covered too', () => {
    expect(stepConditionHint({ channel: 'sms', previous: 'voice', only: false })).toBe(
      'If they pick up, the AI talks to them and the later steps are skipped. This text is also skipped once the lead has texted you.',
    );
    expect(stepConditionHint({ channel: 'voice', previous: 'voice', only: false })).toBe(
      'If they pick up, the AI talks to them and the later steps are skipped. If the lead has texted, this call waits for the chat to go quiet.',
    );
  });

  it('with the AI not answering texts, a reply pauses outreach: no hint promises a later step', () => {
    for (const channel of ['sms', 'voice'] as const) {
      for (const previous of ['sms', 'voice'] as const) {
        for (const only of [true, false]) {
          const hint = stepConditionHint({ channel, previous, only, aiAnswersTexts: false });
          expect(hint).toMatch(/If the lead texts back, outreach to them pauses\.$/);
          expect(hint).not.toMatch(/goes ahead|chat to go quiet/);
        }
      }
    }
  });
});
