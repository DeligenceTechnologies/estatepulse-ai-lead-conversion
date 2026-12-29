import { describe, expect, it } from 'vitest';
import { OUTCOME_STATUSES } from '@/lead/lead-status';
import { DEFAULT_CONSENT_POLICY, consentPolicyOf, outboundGate, type OutboundFacts } from './outbound-gate';

const lead = (over: Partial<OutboundFacts> = {}): OutboundFacts => ({
  status: 'follow_up',
  dncStatus: false,
  consentStatus: 'pending',
  automationPaused: false,
  mergedIntoId: null,
  suppressed: false,
  meetingAhead: false,
  ...over,
});
const seq = { channel: 'sms' as const, purpose: 'sequence' as const };
const recorded = { ...DEFAULT_CONSENT_POLICY, sms: 'recorded' as const, voice: 'recorded' as const };

describe('outbound gate', () => {
  it('lets an ordinary lead through, pending consent included (the default policy)', () => {
    expect(outboundGate(lead(), seq)).toEqual({ ok: true });
    expect(outboundGate(lead({ consentStatus: 'granted' }), { ...seq, channel: 'voice' })).toEqual({ ok: true });
  });

  it('an opt-out, on this lead or on its phone number, ends it for every purpose', () => {
    for (const purpose of ['sequence', 'strategy', 'callback'] as const) {
      expect(outboundGate(lead({ dncStatus: true }), { channel: 'sms', purpose })).toMatchObject({ ok: false, action: 'end', code: 'opted_out' });
      expect(outboundGate(lead({ suppressed: true }), { channel: 'voice', purpose })).toMatchObject({ ok: false, action: 'end', code: 'opted_out' });
    }
  });

  it('withdrawn consent ends it, even for a callback the lead once asked for', () => {
    expect(outboundGate(lead({ consentStatus: 'revoked' }), { channel: 'voice', purpose: 'callback' })).toMatchObject({ ok: false, action: 'end', code: 'consent_revoked' });
  });

  it('a merged lead is never contacted through its old record', () => {
    expect(outboundGate(lead({ mergedIntoId: 'other' }), seq)).toMatchObject({ ok: false, action: 'end', code: 'lead_merged' });
  });

  it('the compliance checks come first: an opted-out lead with a meeting ahead is an opt-out, not a booking', () => {
    expect(outboundGate(lead({ dncStatus: true, meetingAhead: true, status: 'appointment_booked' }), seq)).toMatchObject({ code: 'opted_out' });
    expect(outboundGate(lead({ consentStatus: 'revoked', automationPaused: true }), seq)).toMatchObject({ code: 'consent_revoked' });
  });

  describe('the office consent policy', () => {
    it('"recorded" holds a lead without consent on record, per channel, and says why', () => {
      const smsOnly = { ...DEFAULT_CONSENT_POLICY, sms: 'recorded' as const };
      expect(outboundGate(lead(), { ...seq, policy: smsOnly })).toMatchObject({ ok: false, action: 'hold', code: 'consent_not_recorded', reason: expect.stringContaining('texts') });
      expect(outboundGate(lead(), { channel: 'voice', purpose: 'sequence', policy: smsOnly })).toEqual({ ok: true });
      expect(outboundGate(lead(), { channel: 'voice', purpose: 'strategy', policy: recorded })).toMatchObject({ action: 'hold', reason: expect.stringContaining('AI calls') });
    });

    it('"recorded" for imports holds only imported leads, on both channels; form and portal leads keep the channel rule', () => {
      const imports = { ...DEFAULT_CONSENT_POLICY, imports: 'recorded' as const };
      for (const channel of ['sms', 'voice'] as const) {
        expect(outboundGate(lead({ origin: 'import' }), { channel, purpose: 'sequence', policy: imports })).toMatchObject({ ok: false, action: 'hold', code: 'consent_not_recorded', reason: expect.stringContaining('imported leads') });
        expect(outboundGate(lead({ origin: 'import', consentStatus: 'granted' }), { channel, purpose: 'sequence', policy: imports })).toEqual({ ok: true });
        for (const origin of ['form', 'portal', 'inbound', 'manual', 'unknown'] as const) {
          expect(outboundGate(lead({ origin }), { channel, purpose: 'sequence', policy: imports })).toEqual({ ok: true });
        }
      }
      // A callback the lead asked for is held for an imported lead too.
      expect(outboundGate(lead({ origin: 'import' }), { channel: 'voice', purpose: 'callback', policy: imports })).toMatchObject({ action: 'hold' });
      // The default leaves imports alone, as before.
      expect(outboundGate(lead({ origin: 'import' }), seq)).toEqual({ ok: true });
    });

    it('lets through a lead whose consent is on record', () => {
      expect(outboundGate(lead({ consentStatus: 'granted' }), { ...seq, policy: recorded })).toEqual({ ok: true });
    });

    it('holds a callback too: asking to be called back is not consent on record', () => {
      expect(outboundGate(lead(), { channel: 'voice', purpose: 'callback', policy: recorded })).toMatchObject({ ok: false, action: 'hold', code: 'consent_not_recorded' });
      expect(outboundGate(lead({ consentStatus: 'granted' }), { channel: 'voice', purpose: 'callback', policy: recorded })).toEqual({ ok: true });
      // The default policy is unchanged: a callback to a lead without recorded consent still goes.
      expect(outboundGate(lead(), { channel: 'voice', purpose: 'callback' })).toEqual({ ok: true });
    });

    it('reads anything unexpected as the default, and never as stricter than asked', () => {
      expect(consentPolicyOf(undefined)).toEqual(DEFAULT_CONSENT_POLICY);
      expect(consentPolicyOf('recorded')).toEqual(DEFAULT_CONSENT_POLICY);
      expect(consentPolicyOf({ sms: 'recorded', voice: 'whatever' })).toEqual({ ...DEFAULT_CONSENT_POLICY, sms: 'recorded', voice: 'any' });
      // CASL periods can be shortened, never lengthened past the statute's; junk falls back to the default.
      expect(consentPolicyOf({ imports: 'recorded', casl: { enabled: false, inquiryMonths: 3, relationshipMonths: 99 } })).toEqual({
        ...DEFAULT_CONSENT_POLICY,
        imports: 'recorded',
        casl: { enabled: false, inquiryMonths: 3, relationshipMonths: 24 },
      });
    });
  });

  it('a lead with a result reached gets no more sales steps', () => {
    for (const status of OUTCOME_STATUSES) {
      expect(outboundGate(lead({ status }), seq)).toMatchObject({ ok: false, action: 'end', code: `lead_${status}` });
    }
  });

  it('a callback promised to a hot lead, or one who asked for a meeting, still goes ahead; other results end it', () => {
    const cb = { channel: 'voice' as const, purpose: 'callback' as const };
    expect(outboundGate(lead({ status: 'interested' }), cb)).toEqual({ ok: true });
    expect(outboundGate(lead({ status: 'appointment_requested' }), cb)).toEqual({ ok: true });
    expect(outboundGate(lead({ status: 'not_interested' }), cb)).toMatchObject({ ok: false, code: 'lead_not_interested' });
  });

  it('a meeting on the calendar ends it whatever the status says', () => {
    expect(outboundGate(lead({ meetingAhead: true }), seq)).toMatchObject({ ok: false, action: 'end', code: 'appointment_booked' });
  });

  it('a lead waiting in Needs review is held for outreach and sequences on both channels, and let go once approved (M-9)', () => {
    for (const purpose of ['sequence', 'strategy'] as const) {
      for (const channel of ['sms', 'voice'] as const) {
        expect(outboundGate(lead({ needsReview: true }), { channel, purpose })).toMatchObject({ ok: false, action: 'hold', code: 'needs_review' });
      }
    }
    expect(outboundGate(lead({ needsReview: false }), seq)).toEqual({ ok: true });
    // The lead chose the hour of a callback: a flag does not take it away.
    expect(outboundGate(lead({ needsReview: true, status: 'interested' }), { channel: 'voice', purpose: 'callback' })).toEqual({ ok: true });
    // An opt-out still wins over the review hold.
    expect(outboundGate(lead({ needsReview: true, dncStatus: true }), seq)).toMatchObject({ action: 'end', code: 'opted_out' });
  });

  it('outreach paused for the lead pauses, last of all', () => {
    expect(outboundGate(lead({ automationPaused: true }), seq)).toMatchObject({ ok: false, action: 'pause', code: 'paused' });
    expect(outboundGate(lead({ automationPaused: true, meetingAhead: true }), seq)).toMatchObject({ code: 'appointment_booked' });
  });
});
