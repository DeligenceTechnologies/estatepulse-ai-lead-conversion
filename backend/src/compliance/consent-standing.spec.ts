import { describe, expect, it } from 'vitest';
import { DEFAULT_CASL_POLICY, caslApplies, leadOrigin, smsStanding, type ConsentEvidence, type LegacyConsent } from './consent-standing';

const NOW = new Date('2026-12-18T12:00:00Z');
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);
const legacy = (over: Partial<LegacyConsent> = {}): LegacyConsent => ({ consentStatus: 'pending', consentAt: null, consentSource: null, origin: 'form', inquiryAt: ago(10), ...over });
const record = (over: Partial<ConsentEvidence> = {}): ConsentEvidence => ({ channel: 'sms', purpose: 'marketing', basis: 'express', source: 'consent_review', obtainedAt: ago(400), expiresAt: null, revokedAt: null, ...over });

describe('leadOrigin', () => {
  it('forms and website webhooks are forms, read by a sync or posted to us', () => {
    expect(leadOrigin({ provider: 'WEBHOOK', connectionMethod: 'MANUAL' })).toBe('form');
    expect(leadOrigin({ provider: 'CUSTOM', connectionMethod: 'API' })).toBe('form');
    for (const provider of ['TYPEFORM', 'TALLY', 'GOOGLE_FORMS', 'JOTFORM'] as const) expect(leadOrigin({ provider, connectionMethod: 'SYNC' })).toBe('form');
  });

  it('CRM syncs, sheets and files are imports, Follow Up Boss (WEBHOOK + SYNC) included', () => {
    for (const provider of ['HUBSPOT', 'AIRTABLE', 'GOOGLE_SHEETS', 'BOLDTRAIL', 'WEBHOOK'] as const) expect(leadOrigin({ provider, connectionMethod: 'SYNC' })).toBe('import');
    expect(leadOrigin({ provider: 'FILE_UPLOAD', connectionMethod: 'UPLOAD' })).toBe('import');
  });

  it('lead-portal emails are portal leads; no source is inbound, manual or unknown by the hint', () => {
    expect(leadOrigin({ provider: 'GMAIL', connectionMethod: 'SYNC' })).toBe('portal');
    expect(leadOrigin(null, { inbound: true })).toBe('inbound');
    expect(leadOrigin(null, { manual: true })).toBe('manual');
    expect(leadOrigin(null)).toBe('unknown');
  });
});

describe('smsStanding (CASL)', () => {
  const policy = DEFAULT_CASL_POLICY;

  it('a form inquiry gives implied consent for 6 months from the inquiry, then it runs out', () => {
    expect(smsStanding([], legacy({ inquiryAt: ago(30) }), policy, NOW)).toMatchObject({ ok: true, basis: 'inquiry' });
    const lapsed = smsStanding([], legacy({ inquiryAt: ago(200) }), policy, NOW);
    expect(lapsed).toMatchObject({ ok: false, code: 'casl_expired' });
    expect(lapsed.ok ? null : lapsed.expiredAt?.toISOString().slice(0, 10)).toBe('2026-12-01');
  });

  it('a new inquiry starts the period again', () => {
    expect(smsStanding([record({ basis: 'inquiry', obtainedAt: ago(20) })], legacy({ inquiryAt: ago(200) }), policy, NOW)).toMatchObject({ ok: true, basis: 'inquiry' });
  });

  it('an import with nothing on record has no consent: no inquiry is assumed for it', () => {
    expect(smsStanding([], legacy({ origin: 'import', inquiryAt: ago(1) }), policy, NOW)).toMatchObject({ ok: false, code: 'casl_none' });
    expect(smsStanding([], legacy({ origin: 'manual', inquiryAt: ago(1) }), policy, NOW)).toMatchObject({ ok: false, code: 'casl_none' });
  });

  it('a business relationship lasts 2 years from the purchase or contract', () => {
    const rel = (days: number) => [record({ basis: 'relationship', obtainedAt: ago(days) })];
    expect(smsStanding(rel(600), legacy({ origin: 'import' }), policy, NOW)).toMatchObject({ ok: true, basis: 'relationship' });
    expect(smsStanding(rel(800), legacy({ origin: 'import' }), policy, NOW)).toMatchObject({ ok: false, code: 'casl_expired' });
  });

  it('express consent does not run out, unless it carries its own end; the lead row counts as express when granted', () => {
    expect(smsStanding([record()], legacy({ origin: 'import' }), policy, NOW)).toMatchObject({ ok: true, basis: 'express', until: null });
    expect(smsStanding([record({ expiresAt: ago(1) })], legacy({ origin: 'import' }), policy, NOW)).toMatchObject({ ok: false, code: 'casl_expired' });
    expect(smsStanding([], legacy({ origin: 'import', consentStatus: 'granted', consentSource: 'manual_entry' }), policy, NOW)).toMatchObject({ ok: true, basis: 'express', source: 'manual_entry' });
  });

  it('a withdrawn record, a voice-only record and a callback request do not let a text go', () => {
    const lead = legacy({ origin: 'import' });
    expect(smsStanding([record({ revokedAt: ago(1) })], lead, policy, NOW)).toMatchObject({ ok: false });
    expect(smsStanding([record({ channel: 'voice' })], lead, policy, NOW)).toMatchObject({ ok: false });
    expect(smsStanding([record({ basis: 'request', purpose: 'callback', obtainedAt: ago(0) })], lead, policy, NOW)).toMatchObject({ ok: false, code: 'casl_none' });
  });

  it('a shorter office period applies to every lead at once', () => {
    expect(smsStanding([], legacy({ inquiryAt: ago(100) }), { ...policy, inquiryMonths: 3 }, NOW)).toMatchObject({ ok: false, code: 'casl_expired' });
  });

  it('applies to Canadian numbers only, and only while the office keeps it on', () => {
    expect(caslApplies('CA', policy)).toBe(true);
    expect(caslApplies('US', policy)).toBe(false);
    expect(caslApplies(null, policy)).toBe(false);
    expect(caslApplies('CA', { ...policy, enabled: false })).toBe(false);
  });
});
