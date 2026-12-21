import { describe, expect, it } from 'vitest';
import { LEGAL_CALL_CAPS, LEGAL_RULES, legalCallCap, legalWindows } from './call-windows';
import type { Jurisdiction } from './lead-timezone';

const est = (country: string | null, region: string | null = null): Jurisdiction => ({ country, region, status: country ? 'estimated' : 'unknown' });

describe('the legal rules table', () => {
  it('is well formed: codes, days and HH:MM windows that start before they end', () => {
    for (const r of LEGAL_RULES) {
      expect(r.jurisdiction).toMatch(/^[A-Z]{2}(-[A-Z]{2})?$/);
      expect(r.days.length).toBeGreaterThan(0);
      for (const d of r.days) {
        expect(d).toBeGreaterThanOrEqual(0);
        expect(d).toBeLessThanOrEqual(6);
      }
      if (r.window) {
        expect(r.window.start).toMatch(/^\d{2}:\d{2}$/);
        expect(r.window.end).toMatch(/^\d{2}:\d{2}$/);
        expect(r.window.start < r.window.end).toBe(true);
      }
      expect(r.source.length).toBeGreaterThan(3);
      expect(r.reviewedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it('covers every day exactly once per jurisdiction', () => {
    const byCode = new Map<string, number[]>();
    for (const r of LEGAL_RULES) byCode.set(r.jurisdiction, [...(byCode.get(r.jurisdiction) ?? []), ...r.days]);
    for (const [code, days] of byCode) expect([...days].sort().join(), code).toBe('0,1,2,3,4,5,6');
  });
});

describe('legal windows for a day', () => {
  it('a US state adds its own window on top of the federal one', () => {
    const fl = legalWindows(est('US', 'FL'), 'America/New_York', 2);
    expect(fl.closedBy).toBeNull();
    expect(fl.quiet).toEqual([
      { hours: { start: '21:00', end: '08:00' }, rule: 'US' },
      { hours: { start: '20:00', end: '08:00' }, rule: 'US-FL' },
    ]);
  });

  it('Texas on a Sunday starts at noon; Rhode Island on a Sunday is closed', () => {
    expect(legalWindows(est('US', 'TX'), 'America/Chicago', 0).quiet.map((w) => w.hours)).toContainEqual({ start: '21:00', end: '12:00' });
    expect(legalWindows(est('US', 'RI'), 'America/New_York', 0).closedBy).toBe('US-RI');
  });

  it('Canada differs between weekdays and the weekend', () => {
    expect(legalWindows(est('CA', 'ON'), 'America/Toronto', 3).quiet).toEqual([{ hours: { start: '21:30', end: '09:00' }, rule: 'CA' }]);
    expect(legalWindows(est('CA', 'ON'), 'America/Toronto', 6).quiet).toEqual([{ hours: { start: '18:00', end: '10:00' }, rule: 'CA' }]);
  });

  it('a disputed or unknown jurisdiction in North America gets the US and Canadian rules together, elsewhere none', () => {
    const disputed: Jurisdiction = { country: 'CA', region: 'BC', status: 'conflict' };
    expect(legalWindows(disputed, 'America/Toronto', 6).quiet.map((w) => w.rule)).toEqual(['US', 'CA']);
    expect(legalWindows(est(null), 'America/Vancouver', 1).quiet.map((w) => w.rule)).toEqual(['US', 'CA']);
    expect(legalWindows(est(null), 'Asia/Kolkata', 1).quiet).toEqual([]);
  });

  it('a disputed zone never drops the rules the phone number already earned', () => {
    const conflict = (country: string, region: string): Jurisdiction => ({ country, region, status: 'conflict' });
    // Rhode Island bans Sunday calls; a Chicago zone on a Providence number must not open it.
    expect(legalWindows(conflict('US', 'RI'), 'America/Chicago', 0).closedBy).toBe('US-RI');
    // Florida closes at 20:00; the federal 21:00 must not replace it.
    expect(legalWindows(conflict('US', 'FL'), 'America/Chicago', 2).quiet.map((w) => w.rule)).toEqual(['US', 'CA', 'US-FL']);
    // A US number stored as a European zone still answers to US (and Canadian) hours, on that zone's clock.
    expect(legalWindows(conflict('US', 'FL'), 'Europe/London', 2).quiet.map((w) => w.rule)).toEqual(['US', 'CA', 'US-FL']);
    // The number decides whether North America applies: a Mexican number is not held to US hours (#14).
    expect(legalWindows({ country: 'MX', region: null, status: 'conflict' }, 'America/Mexico_City', 2).quiet).toEqual([]);
  });

  it('a country without rules has no legal window', () => {
    expect(legalWindows(est('IN'), 'Asia/Kolkata', 1)).toEqual({ closedBy: null, quiet: [] });
  });
});

describe("the states' caps on calls in 24 hours", () => {
  const j = (country: string | null, region: string | null, status: Jurisdiction['status'] = 'estimated'): Jurisdiction => ({ country, region, status });

  it('Florida and Maryland (statute text read) and Oklahoma (enacted bill read) cap calls at three a day', () => {
    expect(legalCallCap(j('US', 'FL'))).toMatchObject({ calls: 3, hours: 24, verification: 'statute_text', source: expect.stringContaining('501.616(6)(b)') });
    expect(legalCallCap(j('US', 'MD'))).toMatchObject({ calls: 3, hours: 24, source: expect.stringContaining('14-4502(c)(2)') });
    // The cap is in §775C.4, not §775C.3 (that one is consent); only the 2022 enacted bill was read.
    expect(legalCallCap(j('US', 'OK'))).toMatchObject({ calls: 3, verification: 'enacted_text', source: expect.stringContaining('775C.4(A)(2)') });
    for (const cap of LEGAL_CALL_CAPS) expect(cap.notes, cap.jurisdiction).toMatch(/rolling|Florida/);
    expect(LEGAL_CALL_CAPS.map((c) => c.jurisdiction).sort()).toEqual(['US-FL', 'US-MD', 'US-OK']);
  });

  it('applies by the number, even when the stored zone disputes it; no state, no cap', () => {
    expect(legalCallCap(j('US', 'FL', 'conflict'))).not.toBeNull();
    expect(legalCallCap(j('US', 'NY'))).toBeNull();
    expect(legalCallCap(j('US', null))).toBeNull();
    expect(legalCallCap(j(null, null, 'unknown'))).toBeNull();
  });

  it('Maryland: no calls between 8 p.m. and 8 a.m. in the called party\'s zone', () => {
    const md = LEGAL_RULES.find((r) => r.jurisdiction === 'US-MD');
    expect(md).toMatchObject({ window: { start: '08:00', end: '20:00' }, verification: 'statute_text' });
    const w = legalWindows(j('US', 'MD'), 'America/New_York', 3);
    expect(w.quiet.map((q) => q.rule)).toEqual(expect.arrayContaining(['US', 'US-MD']));
    expect(w.quiet.find((q) => q.rule === 'US-MD')?.hours).toEqual({ start: '20:00', end: '08:00' });
  });
});
