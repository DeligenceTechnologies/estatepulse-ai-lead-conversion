import { describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS, DUPLICATE_GAP_MINUTES, conditionCheck, fitConditions, limitSlot, limitsOf, skipDaysOf, unmetCondition } from './journey';

describe('step conditions', () => {
  it('no condition: the step always runs', () => {
    expect(unmetCondition(undefined, { lastCall: null, replied: true })).toBeNull();
    expect(unmetCondition({}, { lastCall: 'connected', replied: true })).toBeNull();
  });

  it('"only if the last call was not answered" holds for every way a call goes unanswered', () => {
    for (const lastCall of ['no_answer', 'voicemail', 'busy', 'rejected', 'short'] as const) {
      expect(unmetCondition({ lastCallMissed: true }, { lastCall, replied: false })).toBeNull();
    }
  });

  it('a call that failed on the provider side, or went to a number that does not exist, is not a missed call', () => {
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'failed', replied: false })).toMatch(/never reached the lead \(it failed on the carrier or provider side\)/);
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'invalid_number', replied: false })).toMatch(/the number does not exist/);
  });

  it('records how a branch condition was judged, and nothing for a step without one', () => {
    expect(conditionCheck(undefined, { lastCall: 'no_answer', replied: false })).toBeNull();
    expect(conditionCheck({ lastCallMissed: true }, { lastCall: 'voicemail', replied: false })).toEqual({ kind: 'lastCallMissed', met: true, lastCall: 'voicemail', replied: false });
    expect(conditionCheck({ lastCallMissed: true }, { lastCall: 'failed', replied: false })).toMatchObject({ kind: 'lastCallMissed', met: false });
    expect(conditionCheck({ noReply: true }, { lastCall: null, replied: true })).toEqual({ kind: 'noReply', met: false, lastCall: null, replied: true });
  });

  it('…and not after a conversation, or before any call has ended', () => {
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'connected', replied: false })).toMatch(/it was \(connected\)/);
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: null, replied: false })).toMatch(/no call has ended/);
  });

  it('"only if the last call was not answered" is not met once the lead texted us after that call', () => {
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'no_answer', replied: true, textedSinceLastCall: true })).toMatch(/texted us since it/);
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'no_answer', replied: true, textedSinceLastCall: false })).toBeNull();
  });

  it('"only if they have not replied", and both together', () => {
    expect(unmetCondition({ noReply: true }, { lastCall: null, replied: true })).toMatch(/they have/);
    expect(unmetCondition({ noReply: true, lastCallMissed: true }, { lastCall: 'no_answer', replied: false })).toBeNull();
    expect(unmetCondition({ noReply: true, lastCallMissed: true }, { lastCall: 'no_answer', replied: true })).not.toBeNull();
  });

  it('a condition is about the step before: when that step was skipped, so is this one', () => {
    // The call before was skipped; an older missed call must not make "tried calling" true.
    expect(unmetCondition({ lastCallMissed: true }, { lastCall: 'no_answer', replied: false, previousSkipped: true })).toMatch(/step before/);
    expect(unmetCondition({ noReply: true }, { lastCall: null, replied: false, previousSkipped: true })).toMatch(/step before/);
    // A step without a condition does not depend on the one before.
    expect(unmetCondition(undefined, { lastCall: null, replied: false, previousSkipped: true })).toBeNull();
  });

  it('only the condition that fits the step before is kept', () => {
    const both = { lastCallMissed: true, noReply: true };
    expect(fitConditions(both, undefined)).toBeUndefined();
    expect(fitConditions(both, 'sms')).toEqual({ noReply: true });
    expect(fitConditions(both, 'voice')).toEqual({ lastCallMissed: true });
    expect(fitConditions({ lastCallMissed: true }, 'sms')).toBeUndefined();
    expect(fitConditions({ noReply: true }, 'voice')).toBeUndefined();
    expect(fitConditions(undefined, 'voice')).toBeUndefined();
  });
});

describe('contact limits', () => {
  it('stored values are checked; anything missing or out of range is the default', () => {
    expect(limitsOf(undefined)).toEqual(DEFAULT_LIMITS);
    expect(DEFAULT_LIMITS).toMatchObject({ redialGapMinutes: 30, chatQuietMinutes: 30 });
    // A gap saved by the old "Space them out" setting is dropped: it is not a setting any more.
    expect(limitsOf({ callsPerDay: 0, smsPerDay: 5, minGapMinutes: 15, redialGapMinutes: 0, chatQuietMinutes: 90 })).toEqual({
      callsPerDay: 0,
      smsPerDay: 5,
      redialGapMinutes: 0,
      chatQuietMinutes: 90,
    });
    expect(limitsOf({ callsPerDay: -1, smsPerDay: 2.5, redialGapMinutes: -5, chatQuietMinutes: 5000 })).toEqual(DEFAULT_LIMITS);
    expect(skipDaysOf([0, 6, 6, 9, 'x'])).toEqual([0, 6]);
    expect(skipDaysOf(null)).toEqual([]);
  });

  const NOW = new Date('2026-10-27T06:00:00.000Z');
  const TOMORROW = new Date('2026-10-28T02:30:00.000Z');
  const slot = (over: Partial<Parameters<typeof limitSlot>[0]>) =>
    limitSlot({ channel: 'voice', now: NOW, limits: DEFAULT_LIMITS, sentToday: 0, otherLeadAt: null, tomorrow: TOMORROW, ...over });

  it('a touch goes now while under the limit, whatever the steps of its own lead did a minute ago', () => {
    expect(slot({ sentToday: 1 })).toEqual({ at: NOW, reason: null });
    expect(slot({ sentToday: 1, otherLeadAt: new Date(NOW.getTime() - 11 * 60_000) })).toEqual({ at: NOW, reason: null });
  });

  it('the day\'s limit used: the next day\'s contact window', () => {
    expect(slot({ sentToday: 2 })).toEqual({ at: TOMORROW, reason: 'Daily limit of 2 AI calls per lead reached. It goes out on the next contact day (set in Contact rules)' });
    expect(slot({ channel: 'sms', sentToday: 3 })).toEqual({ at: TOMORROW, reason: 'Daily limit of 3 texts per lead reached. It goes out on the next contact day (set in Contact rules)' });
  });

  it('the same number on another lead reached minutes ago: waits for the duplicate gap', () => {
    const last = new Date(NOW.getTime() - 4 * 60_000);
    expect(slot({ sentToday: 1, otherLeadAt: last })).toEqual({
      at: new Date(last.getTime() + DUPLICATE_GAP_MINUTES * 60_000),
      reason: `Another lead with this number was sent one of our calls less than ${DUPLICATE_GAP_MINUTES} min ago`,
    });
  });

  it('a limit of 0 is off', () => {
    expect(slot({ limits: { ...DEFAULT_LIMITS, callsPerDay: 0, smsPerDay: 0 }, sentToday: 50 })).toEqual({ at: NOW, reason: null });
  });
});
