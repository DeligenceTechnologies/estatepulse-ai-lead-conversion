import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as dns } from 'node:dns';
import { RegisterDto } from '@/auth/dto/register.dto';
import { businessNameProblem, emailProblem, isEmailShape, nameProblem, phoneE164, phoneProblem } from './contact-rules';
import { emailDomainAcceptsMail } from './email-domain';

describe('names', () => {
  it('takes names as people write them, in any script', () => {
    for (const ok of ['Sunny', 'Mary-Jane', "O'Brien", 'O’Neil', 'J.R.', 'José', 'Zoë', 'अमित', 'van der Berg']) {
      expect(nameProblem(ok, 'First name'), ok).toBeNull();
    }
  });

  it('refuses digits, symbols and anything not starting with a letter', () => {
    expect(nameProblem('Sunny123', 'First name')).toBe('First name cannot contain numbers.');
    expect(nameProblem('12345', 'Last name')).toBe('Last name cannot contain numbers.');
    expect(nameProblem('-Sunny', 'First name')).toBe('First name must start with a letter.');
    expect(nameProblem('Sunny@home', 'First name')).toMatch(/only have letters/);
    expect(nameProblem('a'.repeat(101), 'First name')).toMatch(/at most 100/);
  });

  it('wants a letter in a business name, and takes numbers and marks with it', () => {
    expect(businessNameProblem('21st Century Realty', 'Business name')).toBeNull();
    expect(businessNameProblem('RE/MAX & Co.', 'Business name')).toBeNull();
    expect(businessNameProblem('12345', 'Business name')).toMatch(/at least one letter/);
    expect(businessNameProblem('<script>', 'Business name')).toMatch(/cannot contain/);
  });
});

describe('email', () => {
  it('knows the shape of an address', () => {
    for (const ok of ['sunny@deligence.com', 'first.last+tag@sub.company.co.uk', 'a_b@xn--80ak6aa92e.com']) {
      expect(isEmailShape(ok), ok).toBe(true);
    }
    for (const bad of ['abc', 'abc@', 'abc@xyz', 'abc@xyz.c', 'a..b@xyz.org', '.a@xyz.org', 'a@-xyz.org', 'a b@xyz.org', 'a@xyz..org', 'a@xyz.c0m']) {
      expect(isEmailShape(bad), bad).toBe(false);
    }
  });

  it('refuses placeholder domains, and throwaway inboxes for accounts', () => {
    expect(emailProblem('abc@xyz.com')).toMatch(/placeholder domain/);
    expect(emailProblem('owner@example.com')).toMatch(/placeholder domain/);
    expect(emailProblem('me@office.test')).toMatch(/placeholder domain/);
    expect(emailProblem('me@mailinator.com')).toBeNull();
    expect(emailProblem('me@mailinator.com', { allowDisposable: false })).toMatch(/Temporary email/);
    expect(emailProblem('sunny@deligence.com', { allowDisposable: false })).toBeNull();
  });
});

describe('phone', () => {
  it('needs the country code and a number valid for that country', () => {
    expect(phoneE164('+91 98765 43210')).toBe('+919876543210');
    expect(phoneE164('+1 (416) 555-0123')).toBe('+14165550123');
    expect(phoneE164('9876543210')).toBeNull();
    expect(phoneProblem('9876543210')).toMatch(/Add the country code/);
    expect(phoneProblem('+91 12345')).toMatch(/not valid/);
    expect(phoneProblem('+1 416 555 0123 ext')).toMatch(/not valid/);
  });
});

describe('the signup form', () => {
  const valid = {
    organizationName: 'Oakline Realty',
    firstName: 'Sunny',
    lastName: 'Patel',
    email: 'Sunny@Deligence.com ',
    phone: '+91 98765 43210',
    password: 'a-long-password',
    timezone: 'Asia/Calcutta',
  };
  const check = async (body: Record<string, unknown>) => {
    const dto = plainToInstance(RegisterDto, body);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    return { dto, fields: errors.map((e) => e.property), messages: errors.flatMap((e) => Object.values(e.constraints ?? {})) };
  };

  it('stores a valid signup cleaned up: email lower-cased, phone in E.164, zone canonical', async () => {
    const { dto, fields } = await check(valid);
    expect(fields).toEqual([]);
    expect(dto).toMatchObject({ email: 'sunny@deligence.com', phone: '+919876543210', timezone: 'Asia/Kolkata' });
  });

  it('refuses the inputs from the bug report', async () => {
    const { fields, messages } = await check({ ...valid, firstName: 'Sunny1', lastName: '123', email: 'abc@xyz.com', phone: '9876543210' });
    expect(fields.sort()).toEqual(['email', 'firstName', 'lastName', 'phone']);
    expect(messages).toEqual(
      expect.arrayContaining([
        'First name cannot contain numbers.',
        'Last name cannot contain numbers.',
        'xyz.com is a placeholder domain. Enter a real email address.',
        'Add the country code to the phone number, e.g. +1 416 555 0123.',
      ]),
    );
  });
});

describe('whether a domain takes mail', () => {
  afterEach(() => vi.restoreAllMocks());
  const fail = (code: string) => Object.assign(new Error(code), { code });

  it('says yes for a domain with a mail server', async () => {
    vi.spyOn(dns, 'resolveMx').mockResolvedValue([{ exchange: 'aspmx.l.google.com', priority: 1 }]);
    expect(await emailDomainAcceptsMail('sunny@deligence.com')).toBe(true);
  });

  it('says no for a domain that does not exist, or publishes a null MX', async () => {
    vi.spyOn(dns, 'resolveMx').mockRejectedValueOnce(fail('ENOTFOUND'));
    expect(await emailDomainAcceptsMail('me@gmial.con')).toBe(false);
    vi.spyOn(dns, 'resolveMx').mockResolvedValueOnce([{ exchange: '', priority: 0 }]);
    expect(await emailDomainAcceptsMail('me@example.com')).toBe(false);
  });

  it('falls back to the domain address when there is no MX record', async () => {
    vi.spyOn(dns, 'resolveMx').mockRejectedValue(fail('ENODATA'));
    vi.spyOn(dns, 'resolve4').mockResolvedValueOnce(['93.184.216.34']);
    expect(await emailDomainAcceptsMail('me@small-office.org')).toBe(true);
    vi.spyOn(dns, 'resolve4').mockRejectedValueOnce(fail('ENODATA'));
    vi.spyOn(dns, 'resolve6').mockRejectedValueOnce(fail('ENODATA'));
    expect(await emailDomainAcceptsMail('me@parked.org')).toBe(false);
  });

  it('never blocks anyone when DNS itself fails', async () => {
    vi.spyOn(dns, 'resolveMx').mockRejectedValue(fail('ETIMEOUT'));
    expect(await emailDomainAcceptsMail('sunny@deligence.com')).toBe(true);
  });
});
