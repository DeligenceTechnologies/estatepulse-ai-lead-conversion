import { describe, expect, it } from 'vitest';
import { ALL_COUNTRIES, NumberNotAllowedError, contactCountries, contactCountry, contactOnly, contactOnlyRefusal, destinationRefusal, isJunkRefusal } from './destinations';

const US = '+15125550188';
const CA = '+12895550100';
const INDIA = '+919876543210';

describe('destinationRefusal', () => {
  it('lets a number in any country through until the office picks its countries', () => {
    for (const phone of [US, CA, '+18005550100', INDIA, '+13456491234']) {
      expect(destinationRefusal(phone, ALL_COUNTRIES)).toBeNull();
      expect(destinationRefusal(phone, contactCountries(null))).toBeNull();
    }
  });

  it('still refuses premium-rate, no-country and undialable numbers when every country is contacted', () => {
    expect(destinationRefusal('+19005550188', ALL_COUNTRIES)?.kind).toBe('premium');
    expect(destinationRefusal('+881612345678', ALL_COUNTRIES)?.kind).toBe('no_country');
    expect(destinationRefusal('+15555550123', ALL_COUNTRIES)?.kind).toBe('invalid');
  });

  it('refuses premium-rate kinds of number whatever the office allows', () => {
    for (const phone of ['+19005550188', '+448712345678', '+447011112222']) {
      expect(destinationRefusal(phone, ['US', 'CA', 'GB'])?.kind).toBe('premium');
      expect(destinationRefusal(phone, null)?.kind).toBe('premium');
    }
  });

  it('refuses a number in no single country (satellite, international service)', () => {
    const refusal = destinationRefusal('+881612345678', ['US', 'CA']);
    expect(refusal?.kind).toBe('no_country');
    expect(refusal?.reason).toContain('+881');
  });

  it('refuses what nobody can dial', () => {
    for (const phone of ['', '+1', '+15555550123', 'not a number']) {
      expect(destinationRefusal(phone, ['US'])?.kind).toBe('invalid');
    }
  });

  it("refuses a country the office does not contact, says which and where to add it, until it is added", () => {
    const refusal = destinationRefusal(INDIA, ['US', 'CA']);
    expect(refusal?.kind).toBe('country');
    expect(refusal?.reason).toContain('India');
    expect(refusal?.reason).toContain('Outreach tab, Countries the AI Contacts');
    expect(destinationRefusal(INDIA, ['US', 'CA', 'IN'])).toBeNull();
    // The Caribbean shares +1 but is not the US or Canada.
    expect(destinationRefusal('+13456491234', ['US', 'CA'])?.kind).toBe('country');
  });

  it('checks only the kind of number when no country list is given (an agent abroad)', () => {
    expect(destinationRefusal(INDIA, null)).toBeNull();
  });

  it('never puts the number itself in the reason, so it can be logged', () => {
    for (const phone of ['+19005550188', INDIA, '+15555550123']) {
      expect(destinationRefusal(phone, ['US'])?.reason).not.toContain(phone.slice(2));
    }
  });
});

describe('contactCountries', () => {
  it('keeps known countries, upper-cased and once each', () => {
    expect(contactCountries(['us', 'IN', 'US', ' ca '])).toEqual(['US', 'IN', 'CA']);
    expect(contactCountry('zz')).toBeNull();
  });

  it('is empty, meaning every country, when nothing usable is stored', () => {
    expect(contactCountries(null)).toEqual([]);
    expect(contactCountries([])).toEqual([]);
    expect(contactCountries(['ZZ'])).toEqual([]);
  });
});

describe('NumberNotAllowedError', () => {
  it('is junk for a premium or undialable number, not for a country the office has not added', () => {
    expect(new NumberNotAllowedError({ kind: 'premium', reason: 'x' }).junk).toBe(true);
    expect(new NumberNotAllowedError({ kind: 'invalid', reason: 'x' }).junk).toBe(true);
    expect(new NumberNotAllowedError({ kind: 'country', reason: 'x' }).junk).toBe(false);
  });
});

describe('test mode (CONTACT_ONLY_NUMBERS)', () => {
  it('is off when unset or empty', () => {
    expect(contactOnly(undefined)).toBeNull();
    expect(contactOnly(' , ')).toBeNull();
    expect(contactOnlyRefusal(US, 'voice', null)).toBeNull();
  });

  it('reads E.164 numbers, and "sms:" ones as text only', () => {
    expect(contactOnly(`${US}, sms:${CA}`)).toEqual({ numbers: [US, CA], textOnly: [CA] });
  });

  it('lets only listed numbers through, matching however the lead number is written', () => {
    const only = contactOnly(US);
    expect(contactOnlyRefusal('(512) 555-0188', 'voice', only)).not.toBeNull(); // no country code: not E.164, refused
    expect(contactOnlyRefusal('+1 512 555 0188', 'voice', only)).toBeNull();
    expect(contactOnlyRefusal(CA, 'sms', only)?.kind).toBe('test_only');
  });

  it('a text-only number may be texted but never called', () => {
    const only = contactOnly(`sms:${CA}`);
    expect(contactOnlyRefusal(CA, 'sms', only)).toBeNull();
    expect(contactOnlyRefusal(CA, 'voice', only)?.reason).toMatch(/texted but not called/);
  });

  it('is never junk: the lead is not marked invalid for it', () => {
    expect(isJunkRefusal({ kind: 'test_only' })).toBe(false);
    expect(isJunkRefusal({ kind: 'country' })).toBe(false);
    expect(isJunkRefusal({ kind: 'premium' })).toBe(true);
    expect(new NumberNotAllowedError({ kind: 'test_only', reason: 'x' }).junk).toBe(false);
  });
});
