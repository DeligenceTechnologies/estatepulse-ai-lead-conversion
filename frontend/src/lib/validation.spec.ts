import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserTimeZone, businessNameError, defaultPhoneCountry, emailError, nameError, phoneError, toE164 } from './validation';
import { joinPhone, splitPhone } from '../components/common/PhoneInput';

describe('names', () => {
  it('takes names as people write them, in any script', () => {
    for (const ok of ['Sunny', 'Mary-Jane', "O'Brien", 'J.R.', 'José', 'अमित', 'van der Berg']) {
      expect(nameError(ok, { label: 'First name' }), ok).toBeNull();
    }
  });

  it('refuses numbers and symbols, and an empty required name', () => {
    expect(nameError('Sunny123', { label: 'First name' })).toBe('First name cannot contain numbers.');
    expect(nameError('4567', { label: 'Last name' })).toBe('Last name cannot contain numbers.');
    expect(nameError('Sunny_P', { label: 'First name' })).toMatch(/only have letters/);
    expect(nameError('  ', { label: 'First name' })).toBe('First name is required.');
    expect(nameError('', { label: 'Last name', required: false })).toBeNull();
  });

  it('wants a letter in a business name', () => {
    expect(businessNameError('21st Century Realty', { label: 'Business name' })).toBeNull();
    expect(businessNameError('2024', { label: 'Business name' })).toMatch(/at least one letter/);
  });
});

describe('email', () => {
  it('refuses broken shapes', () => {
    for (const bad of ['abc', 'abc@', 'abc@xyz', 'a..b@company.org', 'a b@company.org', 'a@company.c']) {
      expect(emailError(bad), bad).toMatch(/Enter a (valid|complete) email/);
    }
  });

  it('refuses placeholder domains such as the one in the bug report', () => {
    expect(emailError('abc@xyz.com')).toBe('xyz.com is a placeholder domain. Enter a real email address.');
    expect(emailError('owner@example.com')).toMatch(/placeholder domain/);
  });

  it('refuses throwaway inboxes for accounts only', () => {
    expect(emailError('me@mailinator.com')).toBeNull();
    expect(emailError('me@mailinator.com', { allowDisposable: false })).toMatch(/Temporary email/);
  });

  it('takes a real address', () => {
    expect(emailError('sunny@deligence.com', { allowDisposable: false })).toBeNull();
  });
});

describe('phone', () => {
  it('needs the country code', () => {
    expect(phoneError('9876543210')).toMatch(/Add the country code/);
    expect(phoneError('')).toBe('Phone number is required.');
    expect(phoneError('', { required: false })).toBeNull();
  });

  it('checks the number against its country', () => {
    expect(phoneError('+91 98765 43210')).toBeNull();
    expect(phoneError('+91 98765')).toBe('Enter a valid India number (+91). Check the number of digits.');
    expect(toE164('+1 (416) 555-0123')).toBe('+14165550123');
    expect(toE164('416 555 0123')).toBeNull();
  });

  it('splits a stored number into country and number, and joins them back', () => {
    expect(splitPhone('+919876543210', 'US')).toEqual({ country: 'IN', national: '9876543210' });
    expect(splitPhone('+14165550123', 'IN')).toEqual({ country: 'CA', national: '4165550123' });
    // A number saved without its code stays as it was, on the starting country.
    expect(splitPhone('5125550188', 'US')).toEqual({ country: 'US', national: '5125550188' });
    expect(joinPhone('IN', '098765 43210')).toBe('+919876543210');
    expect(joinPhone('US', '(512) 555-0188')).toBe('+15125550188');
    expect(joinPhone('US', '')).toBe('');
    expect(phoneError(joinPhone('IN', 'call me'))).toMatch(/only have digits/);
  });
});

describe("the person's own place", () => {
  afterEach(() => vi.restoreAllMocks());

  const zone = (timeZone: string) =>
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone } as Intl.ResolvedDateTimeFormatOptions);

  it('reads the time zone from the device', () => {
    zone('Asia/Kolkata');
    expect(browserTimeZone()).toBe('Asia/Kolkata');
  });

  it('starts the phone on the country of the device time zone', () => {
    zone('Asia/Calcutta');
    expect(defaultPhoneCountry()).toBe('IN');
    zone('America/Toronto');
    expect(defaultPhoneCountry()).toBe('CA');
    zone('America/Chicago');
    expect(defaultPhoneCountry()).toBe('US');
  });
});
