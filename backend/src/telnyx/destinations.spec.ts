import { describe, expect, it } from 'vitest';
import { DEFAULT_CONTACT_COUNTRIES, NumberNotAllowedError, contactCountries, contactCountry, destinationRefusal } from './destinations';

const US = '+15125550188';
const CA = '+12895550100';
const INDIA = '+919876543210';

describe('destinationRefusal', () => {
  it('lets US and Canadian numbers through by default', () => {
    expect(destinationRefusal(US, DEFAULT_CONTACT_COUNTRIES)).toBeNull();
    expect(destinationRefusal(CA, DEFAULT_CONTACT_COUNTRIES)).toBeNull();
    expect(destinationRefusal('+18005550100', DEFAULT_CONTACT_COUNTRIES)).toBeNull();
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
    const refusal = destinationRefusal(INDIA, DEFAULT_CONTACT_COUNTRIES);
    expect(refusal?.kind).toBe('country');
    expect(refusal?.reason).toContain('India');
    expect(refusal?.reason).toContain('Outreach tab, Countries the AI Contacts');
    expect(destinationRefusal(INDIA, ['US', 'CA', 'IN'])).toBeNull();
    // The Caribbean shares +1 but is not the US or Canada.
    expect(destinationRefusal('+13456491234', DEFAULT_CONTACT_COUNTRIES)?.kind).toBe('country');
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

  it('falls back to the US and Canada when nothing usable is stored', () => {
    expect(contactCountries(null)).toEqual(['US', 'CA']);
    expect(contactCountries([])).toEqual(['US', 'CA']);
    expect(contactCountries(['ZZ'])).toEqual(['US', 'CA']);
  });
});

describe('NumberNotAllowedError', () => {
  it('is junk for a premium or undialable number, not for a country the office has not added', () => {
    expect(new NumberNotAllowedError({ kind: 'premium', reason: 'x' }).junk).toBe(true);
    expect(new NumberNotAllowedError({ kind: 'invalid', reason: 'x' }).junk).toBe(true);
    expect(new NumberNotAllowedError({ kind: 'country', reason: 'x' }).junk).toBe(false);
  });
});
