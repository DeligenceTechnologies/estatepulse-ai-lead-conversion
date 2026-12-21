import { describe, expect, it } from 'vitest';
import { DEFAULT_CONSENT_POLICY, DEFAULT_LIMITS, SEQUENCE_PRESETS, STRATEGY_PRESETS, allowedConditions, consentPolicyOf, dailyLimitClash, fitConditions, fitSteps } from './journey';
import { runningTotals, toMinutes } from './duration';

describe('step conditions follow the step before', () => {
  it('the first step has none; after a text only "no reply", after a call only "not answered"', () => {
    expect(allowedConditions(undefined)).toEqual({ lastCallMissed: false, noReply: false });
    expect(allowedConditions('sms')).toEqual({ lastCallMissed: false, noReply: true });
    expect(allowedConditions('voice')).toEqual({ lastCallMissed: true, noReply: false });
    expect(fitConditions({ lastCallMissed: true, noReply: true }, 'sms')).toEqual({ noReply: true });
  });

  it('moving a step refits every condition, and leaves a step that still fits untouched', () => {
    type S = { id: string; channel: 'sms' | 'voice'; onlyIf?: { lastCallMissed?: boolean; noReply?: boolean } };
    const text: S = { id: 'a', channel: 'sms' };
    const call: S = { id: 'b', channel: 'voice', onlyIf: { noReply: true } };
    const tried: S = { id: 'c', channel: 'sms', onlyIf: { lastCallMissed: true } };
    const fitted = fitSteps([text, call, tried], (s) => s.channel);
    expect(fitted[1]).toBe(call);
    expect(fitted[2]).toBe(tried);
    // The call moved first: nothing before it, and the text after it can no longer ask about a reply.
    expect(fitSteps([call, text, tried], (s) => s.channel).map((s) => s.onlyIf)).toEqual([undefined, undefined, undefined]);
  });

  it('every template already fits the rule', () => {
    for (const preset of STRATEGY_PRESETS) {
      const steps = preset.steps();
      expect(fitSteps(steps, (s) => s.channel)).toEqual(steps);
    }
    for (const preset of SEQUENCE_PRESETS) {
      const steps = preset.steps();
      expect(fitSteps(steps, (s) => s.actionType)).toEqual(steps);
    }
  });
});

describe('steps that plan more on one day than the daily limits', () => {
  const DAY = 24 * 60;
  const limits = { callsPerDay: 2, smsPerDay: 3 };

  it('says which day, what, and that the extra waits for the next day', () => {
    const steps = [
      { channel: 'voice' as const, at: 0 },
      { channel: 'voice' as const, at: 60 },
      { channel: 'voice' as const, at: 120 },
    ];
    expect(dailyLimitClash(steps, limits)).toBe(
      'Day 1 has up to 3 AI calls, but your contact rules allow 2 a day, so the last one waits until the next day.',
    );
  });

  it('counts each day on its own, and says "the last 2" when two are over', () => {
    const steps = [
      { channel: 'sms' as const, at: 0 },
      { channel: 'sms' as const, at: DAY + 1 },
      { channel: 'sms' as const, at: DAY + 2 },
      { channel: 'sms' as const, at: DAY + 3 },
      { channel: 'sms' as const, at: DAY + 4 },
      { channel: 'sms' as const, at: DAY + 5 },
    ];
    expect(dailyLimitClash(steps, limits)).toBe(
      'Day 2 has up to 5 texts, but your contact rules allow 3 a day, so the last 2 wait until the next day.',
    );
  });

  it('is quiet when the steps fit, or when the limit is 0 (no limit)', () => {
    const three = [0, 1, 2].map((at) => ({ channel: 'voice' as const, at }));
    expect(dailyLimitClash(three.slice(0, 2), limits)).toBeNull();
    expect(dailyLimitClash(three, { callsPerDay: 0, smsPerDay: 0 })).toBeNull();
  });

  it('no template plans more than the default limits allow', () => {
    for (const p of STRATEGY_PRESETS) {
      const steps = p.steps();
      const totals = runningTotals(steps.map((s) => toMinutes({ value: s.after.value, unit: s.after.unit === 'seconds' ? 'minutes' : s.after.unit })));
      expect(dailyLimitClash(steps.map((s, i) => ({ channel: s.channel, at: totals[i] })), DEFAULT_LIMITS), p.key).toBeNull();
    }
    for (const p of SEQUENCE_PRESETS) {
      const steps = p.steps();
      const totals = runningTotals(steps.map((s) => s.delayMinutes));
      expect(dailyLimitClash(steps.map((s, i) => ({ channel: s.actionType, at: totals[i] })), DEFAULT_LIMITS), p.key).toBeNull();
    }
  });
});

describe('consent policy', () => {
  it('reads what is stored, each channel on its own', () => {
    expect(consentPolicyOf({ sms: 'recorded', voice: 'any' })).toMatchObject({ sms: 'recorded', voice: 'any', imports: 'any' });
    expect(consentPolicyOf({ voice: 'recorded', imports: 'recorded' })).toMatchObject({ sms: 'any', voice: 'recorded', imports: 'recorded' });
  });

  it('nothing stored, or anything it does not know, is the default: every lead but those who withdrew', () => {
    expect(DEFAULT_CONSENT_POLICY).toEqual({ sms: 'any', voice: 'any', imports: 'any', casl: { enabled: true, inquiryMonths: 6, relationshipMonths: 24 } });
    expect(consentPolicyOf(undefined)).toEqual(DEFAULT_CONSENT_POLICY);
    expect(consentPolicyOf(null)).toEqual(DEFAULT_CONSENT_POLICY);
    expect(consentPolicyOf(['recorded'])).toEqual(DEFAULT_CONSENT_POLICY);
    expect(consentPolicyOf({ sms: 'yes', voice: true, imports: 1 })).toEqual(DEFAULT_CONSENT_POLICY);
  });

  it('CASL periods can be shortened, never lengthened; only an explicit false turns the check off', () => {
    expect(consentPolicyOf({ casl: { inquiryMonths: 3, relationshipMonths: 12 } }).casl).toEqual({ enabled: true, inquiryMonths: 3, relationshipMonths: 12 });
    expect(consentPolicyOf({ casl: { inquiryMonths: 9, relationshipMonths: 36 } }).casl).toEqual({ enabled: true, inquiryMonths: 6, relationshipMonths: 24 });
    expect(consentPolicyOf({ casl: { inquiryMonths: 0, relationshipMonths: 2.5 } }).casl).toEqual({ enabled: true, inquiryMonths: 6, relationshipMonths: 24 });
    expect(consentPolicyOf({ casl: { enabled: false } }).casl.enabled).toBe(false);
    expect(consentPolicyOf({ casl: { enabled: 'no' } }).casl.enabled).toBe(true);
  });
});
