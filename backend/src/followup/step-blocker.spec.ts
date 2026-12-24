import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONSENT_POLICY } from '@/compliance/outbound-gate';
import { NO_ACCOUNT_HOLD, NO_ASSISTANT_HOLD, NO_NUMBER_HOLD, READY, readinessOf } from '@/telnyx/sender-readiness';
import { executionPhase } from './execution-state';
import { stepBlocker, type StepBlockerFacts } from './step-blocker';

const NOW = new Date('2026-12-23T18:00:00Z'); // 12:00 in Chicago, a Wednesday

const facts = (over: Partial<StepBlockerFacts> = {}, lead: Partial<StepBlockerFacts['lead']> = {}): StepBlockerFacts => ({
  channel: 'voice',
  office: READY,
  lead: {
    status: 'follow_up',
    dncStatus: false,
    consentStatus: 'granted',
    automationPaused: false,
    mergedIntoId: null,
    phone: '+13125550160',
    normalizedPhone: '+13125550160',
    timezone: 'America/Chicago',
    ...lead,
  },
  policy: DEFAULT_CONSENT_POLICY,
  countries: ['US', 'CA'],
  rules: { skipDays: [] },
  now: NOW,
  ...over,
});

describe('readinessOf: can the office send at all', () => {
  const full = { apiKey: 'KEY', fromNumber: '+12895550100', assistantId: 'assistant-1' };

  it('ready with an account, a number and an assistant', () => {
    expect(readinessOf(null, full)).toEqual(READY);
  });

  it('a call needs the AI assistant; texts do not', () => {
    expect(readinessOf(null, { ...full, assistantId: '' })).toEqual({ sms: null, voice: { code: 'no_assistant', reason: NO_ASSISTANT_HOLD } });
  });

  it('no account or no number holds both, and an office on hold holds both with its reason', () => {
    expect(readinessOf(null, null).sms?.reason).toBe(NO_ACCOUNT_HOLD);
    expect(readinessOf(null, { ...full, fromNumber: '' }).voice?.reason).toBe(NO_NUMBER_HOLD);
    expect(readinessOf('access_ended', full)).toEqual({
      sms: { code: 'org_on_hold', reason: 'Waiting: the free trial has ended' },
      voice: { code: 'org_on_hold', reason: 'Waiting: the free trial has ended' },
    });
  });

  it('an account that could not be read counts as ready (a database blip goes down the retry path)', () => {
    expect(readinessOf(null, undefined)).toEqual(READY);
  });
});

describe('stepBlocker: why the next step cannot go, known on the day the lead joins', () => {
  it('nothing in the way', () => {
    expect(stepBlocker(facts())).toBeNull();
  });

  it("the office's setup comes first, for the step's own channel", () => {
    const office = readinessOf(null, { apiKey: 'KEY', fromNumber: '+12895550100', assistantId: '' });
    expect(stepBlocker(facts({ office }))).toBe(NO_ASSISTANT_HOLD);
    expect(stepBlocker(facts({ office, channel: 'sms' }))).toBeNull();
  });

  it("the lead's outreach is paused", () => {
    expect(stepBlocker(facts({}, { automationPaused: true }))).toBe('Outreach is paused for this lead');
  });

  it('consent the office requires and the lead has none of', () => {
    const policy = { ...DEFAULT_CONSENT_POLICY, voice: 'recorded' as const };
    expect(stepBlocker(facts({ policy }, { consentStatus: 'pending' }))).toMatch(/consent on record/);
  });

  it('test mode (CONTACT_ONLY_NUMBERS) only holds the step, and says nothing about the sequence ending', () => {
    vi.stubEnv('CONTACT_ONLY_NUMBERS', '+15125550101');
    try {
      const said = stepBlocker(facts({}, {}));
      expect(said).toMatch(/^Test mode/);
      expect(said).not.toMatch(/sequence ends/);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a country the office does not contact', () => {
    expect(stepBlocker(facts({}, { phone: '+919876543210', normalizedPhone: '+919876543210', timezone: 'Asia/Kolkata' }))).toMatch(/India, which is not one of the countries/);
    // Unlike the other blocks it does not wait: the runner ends the sequence on that step, and the row says so.
    expect(stepBlocker(facts({}, { phone: '+919876543210', normalizedPhone: '+919876543210', timezone: 'Asia/Kolkata' }))).toMatch(/the sequence ends at this step$/);
    expect(stepBlocker(facts({ countries: ['US', 'CA', 'IN'] }, { phone: '+919876543210', normalizedPhone: '+919876543210', timezone: 'Asia/Kolkata' }))).toBeNull();
  });

  it('no time zone anyone can trust', () => {
    expect(stepBlocker(facts({}, { phone: '+18005550100', normalizedPhone: '+18005550100', timezone: null }))).toMatch(/time zone/);
  });

  it('something that ends the sequence by itself (an opt-out) is not shown as blocked: its own flow stops it', () => {
    expect(stepBlocker(facts({}, { dncStatus: true }))).toBeNull();
  });
});

describe('executionPhase: blocked', () => {
  const base = { status: 'active' as const, currentStep: 1, lockedBy: null, stoppedReason: null };
  const f = { stepCount: 2, lastInboundAt: null, chatQuietMinutes: 30, callbackAt: null, now: NOW };

  it('a running lead whose next step cannot go reads as blocked, not scheduled', () => {
    expect(executionPhase(base, { ...f, blocker: NO_NUMBER_HOLD })).toBe('blocked');
    expect(executionPhase(base, f)).toBe('scheduled');
  });

  it('waiting for a reply after the last step, or a step being sent now, is not blocked', () => {
    expect(executionPhase({ ...base, currentStep: 3 }, { ...f, blocker: NO_NUMBER_HOLD })).toBe('waiting_for_response');
    expect(executionPhase({ ...base, lockedBy: 'x' }, { ...f, blocker: NO_NUMBER_HOLD })).toBe('executing');
  });
});
