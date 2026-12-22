import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js';
import { CALLING_CODES, countryName } from '../utils/phoneCountries';

/**
 * The checks every form makes on a person's name, email and phone, in one place, so the
 * signup, team, lead and contact forms all say the same thing. The backend makes the same
 * checks again (backend/src/common/validation/contact-rules.ts): keep the two in step.
 *
 * Each check returns the message to show, or null when the value is fine.
 */

export const NAME_MAX = 100;
export const EMAIL_MAX = 254;
const EMAIL_LOCAL_MAX = 64;

// --- Names --------------------------------------------------------------------------------------

/** Letters in any script and their accents, with the spaces, hyphens, apostrophes and dots names have. */
const PERSON_NAME = /^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u;

interface Options {
  /** How the field is called in a message, e.g. "First name". */
  label: string;
  /** An empty value is an error; otherwise it passes. Default true. */
  required?: boolean;
}

/** A person's first or last name: letters only, never digits or symbols. */
export function nameError(raw: string, { label, required = true }: Options): string | null {
  const value = raw.trim();
  if (!value) return required ? `${label} is required.` : null;
  if (value.length > NAME_MAX) return `${label} can be at most ${NAME_MAX} characters.`;
  if (/\p{N}/u.test(value)) return `${label} cannot contain numbers.`;
  if (!/^[\p{L}\p{M}]/u.test(value)) return `${label} must start with a letter.`;
  if (!PERSON_NAME.test(value)) return `${label} can only have letters, spaces, hyphens (-), apostrophes (') and dots.`;
  return null;
}

/** A business name: anything people write, as long as it has at least one letter ("21st Century Realty", "RE/MAX"). */
export function businessNameError(raw: string, { label, required = true, max = 255 }: Options & { max?: number }): string | null {
  const value = raw.trim();
  if (!value) return required ? `${label} is required.` : null;
  if (value.length > max) return `${label} can be at most ${max} characters.`;
  if (!/\p{L}/u.test(value)) return `${label} must have at least one letter.`;
  if (/[<>{}\\]|\p{Cc}/u.test(value)) return `${label} cannot contain < > { } or \\.`;
  return null;
}

// --- Email --------------------------------------------------------------------------------------

/**
 * A plain address as mail servers take it: a local part of the usual characters with single dots
 * between them, and a domain of real labels ending in a top-level domain of letters (or an
 * internationalised one, xn--…). Catches "a..b@x.com", "a@x", "a@x.c", "a@-x.com", "a b@x.com".
 */
const EMAIL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{1,59})$/;

/**
 * Domains that never belong to a real person: the ones reserved for examples and tests
 * (RFC 2606, RFC 6761), and stand-ins people type to get past a form.
 */
const PLACEHOLDER_DOMAINS = new Set([
  'example.com',
  'example.net',
  'example.org',
  'test.com',
  'xyz.com',
  'domain.com',
  'yourdomain.com',
  'yourcompany.com',
  'company.com',
  'sample.com',
  'fake.com',
  'asdf.com',
  'qwerty.com',
  'email.test',
]);
const PLACEHOLDER_TLDS = ['test', 'example', 'invalid', 'localhost', 'local'];

/** Throwaway inboxes that delete their mail within hours: no use for an account or a reply. */
const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'yopmail.com',
  'guerrillamail.com',
  'guerrillamail.net',
  'sharklasers.com',
  'grr.la',
  '10minutemail.com',
  'tempmail.com',
  'temp-mail.org',
  'tempmailo.com',
  'tempail.com',
  'trashmail.com',
  'getnada.com',
  'dispostable.com',
  'maildrop.cc',
  'throwawaymail.com',
  'fakeinbox.com',
  'mailnesia.com',
  'mintemail.com',
  'emailondeck.com',
  'moakt.com',
  'mohmal.com',
  'burnermail.io',
  'mytemp.email',
]);

export type EmailDomainKind = 'placeholder' | 'disposable' | null;

/** Whether an address's domain is a placeholder or a throwaway inbox; null for any other. */
export function emailDomainKind(email: string): EmailDomainKind {
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  if (PLACEHOLDER_DOMAINS.has(domain) || PLACEHOLDER_TLDS.some((tld) => domain === tld || domain.endsWith(`.${tld}`))) return 'placeholder';
  if (DISPOSABLE_DOMAINS.has(domain)) return 'disposable';
  return null;
}

/** True for an address in the shape mail servers accept; says nothing of whether the inbox exists. */
export function isEmailShape(raw: string): boolean {
  const value = raw.trim();
  if (value.length > EMAIL_MAX || !EMAIL.test(value)) return false;
  return value.split('@')[0].length <= EMAIL_LOCAL_MAX;
}

/**
 * An email address: the right shape, and not on a domain no one receives mail at.
 * Accounts (signup, team members) also refuse throwaway inboxes: `allowDisposable: false`.
 */
export function emailError(
  raw: string,
  { label = 'Email', required = true, allowDisposable = true }: Partial<Options> & { allowDisposable?: boolean } = {},
): string | null {
  const value = raw.trim();
  if (!value) return required ? `${label} is required.` : null;
  if (!value.includes('@')) return `Enter a complete email address, e.g. name@company.com.`;
  if (!isEmailShape(value)) return `Enter a valid email address, e.g. name@company.com.`;
  const kind = emailDomainKind(value);
  if (kind === 'placeholder') return `${value.split('@')[1]} is a placeholder domain. Enter a real email address.`;
  if (kind === 'disposable' && !allowDisposable) return 'Temporary email addresses cannot be used. Enter your work or personal email.';
  return null;
}

// --- Phone --------------------------------------------------------------------------------------

/** Countries that share a calling code: the one a bare "+1" or "+44" means. */
const MAIN_COUNTRY: Record<string, CountryCode> = {
  '1': 'US',
  '7': 'RU',
  '39': 'IT',
  '44': 'GB',
  '47': 'NO',
  '61': 'AU',
  '212': 'MA',
  '262': 'RE',
  '290': 'SH',
  '358': 'FI',
  '590': 'GP',
  '599': 'CW',
};

/** "91" → "IN": the country a calling code belongs to. */
export function countryForCallingCode(code: string): CountryCode | null {
  if (MAIN_COUNTRY[code]) return MAIN_COUNTRY[code];
  const match = Object.keys(CALLING_CODES).find((c) => CALLING_CODES[c] === code);
  return (match as CountryCode | undefined) ?? null;
}

/** "+91 98765 43210" → "+919876543210"; null when it is not a number with a country code that can be dialed. */
export function toE164(raw: string): string | null {
  const value = raw.trim();
  if (!value.startsWith('+')) return null;
  const parsed = parsePhoneNumberFromString(value);
  return parsed?.isValid() ? parsed.number : null;
}

/** A phone number with its country code, valid for that country. */
export function phoneError(raw: string, { label = 'Phone number', required = true }: Partial<Options> = {}): string | null {
  const value = raw.trim();
  if (!value || value === '+') return required ? `${label} is required.` : null;
  if (!value.startsWith('+')) return `Add the country code to the ${label.toLowerCase()}, e.g. +1 416 555 0123.`;
  if (/[^\d\s().+-]/.test(value)) return `${label} can only have digits, spaces, dashes and brackets.`;
  const parsed = parsePhoneNumberFromString(value);
  if (parsed?.isValid()) return null;
  const country = parsed?.country ?? (parsed ? countryForCallingCode(parsed.countryCallingCode) : null);
  if (!country) return 'Enter a valid phone number with its country code, e.g. +1 416 555 0123.';
  // With how many digits were typed after the code: "You typed 11 digits" is easier to fix than "check the digits".
  const typed = parsed ? parsed.nationalNumber.length : value.replace(/\D/g, '').length;
  return `Enter a valid ${countryName(country)} number (+${CALLING_CODES[country]}). You typed ${typed} digit${typed === 1 ? '' : 's'}.`;
}

// --- The user's own location ----------------------------------------------------------------------

/** The device's IANA time zone, such as "Asia/Kolkata"; the fallback when the browser will not say. */
export function browserTimeZone(fallback = 'America/New_York'): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || fallback;
  } catch {
    return fallback;
  }
}

/** Time zones that place a person in one country, for the phone field's starting country. */
const ZONE_COUNTRY: Record<string, CountryCode> = {
  'Asia/Kolkata': 'IN',
  'Asia/Calcutta': 'IN',
  'Asia/Karachi': 'PK',
  'Asia/Dhaka': 'BD',
  'Asia/Kathmandu': 'NP',
  'Asia/Colombo': 'LK',
  'Asia/Dubai': 'AE',
  'Asia/Riyadh': 'SA',
  'Asia/Qatar': 'QA',
  'Asia/Singapore': 'SG',
  'Asia/Manila': 'PH',
  'Asia/Hong_Kong': 'HK',
  'Asia/Shanghai': 'CN',
  'Asia/Tokyo': 'JP',
  'Europe/London': 'GB',
  'Europe/Dublin': 'IE',
  'Europe/Paris': 'FR',
  'Europe/Berlin': 'DE',
  'Europe/Madrid': 'ES',
  'Europe/Rome': 'IT',
  'Europe/Amsterdam': 'NL',
  'Africa/Lagos': 'NG',
  'Africa/Nairobi': 'KE',
  'Africa/Johannesburg': 'ZA',
  'America/Mexico_City': 'MX',
  'America/Sao_Paulo': 'BR',
  'Pacific/Auckland': 'NZ',
  'Pacific/Honolulu': 'US',
};
const CANADA_ZONES = new Set([
  'America/Toronto',
  'America/Montreal',
  'America/Vancouver',
  'America/Edmonton',
  'America/Calgary',
  'America/Winnipeg',
  'America/Regina',
  'America/Swift_Current',
  'America/Halifax',
  'America/Glace_Bay',
  'America/Moncton',
  'America/Goose_Bay',
  'America/St_Johns',
  'America/Whitehorse',
  'America/Yellowknife',
  'America/Iqaluit',
  'America/Dawson_Creek',
]);
const US_ZONE = /^America\/(New_York|Chicago|Denver|Los_Angeles|Phoenix|Anchorage|Boise|Detroit|Juneau|Sitka|Nome|Adak|Yakutat|Metlakatla|Menominee|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+)$/;

/**
 * The country the phone field starts on: the one the device's time zone is in, else the region of
 * the browser's language ("en-IN"), else the United States. The person can always pick another.
 */
export function defaultPhoneCountry(): CountryCode {
  const zone = browserTimeZone('');
  if (ZONE_COUNTRY[zone]) return ZONE_COUNTRY[zone];
  if (CANADA_ZONES.has(zone)) return 'CA';
  if (US_ZONE.test(zone)) return 'US';
  if (zone.startsWith('Australia/')) return 'AU';
  const languages = typeof navigator === 'undefined' ? [] : navigator.languages ?? [navigator.language];
  for (const tag of languages) {
    const region = tag.split('-').find((part, i) => i > 0 && /^[A-Z]{2}$/.test(part));
    if (region && CALLING_CODES[region]) return region as CountryCode;
  }
  return 'US';
}
