import parsePhoneNumberFromString from 'libphonenumber-js';

/**
 * The checks every form makes on a person's name, email and phone, in one place: signup, team
 * members, leads typed by hand and the Contact us form. The web app makes the same checks before
 * sending (frontend/src/lib/validation.ts): keep the two in step.
 *
 * Each check returns the message to show, or null when the value is fine.
 */

export const NAME_MAX = 100;
export const EMAIL_MAX = 254;
const EMAIL_LOCAL_MAX = 64;

// --- Names --------------------------------------------------------------------------------------

/** Letters in any script and their accents, with the spaces, hyphens, apostrophes and dots names have. */
export const PERSON_NAME = /^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u;

/** A person's first or last name: letters only, never digits or symbols. Empty passes (required is checked apart). */
export function nameProblem(raw: string, label: string, max = NAME_MAX): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.length > max) return `${label} can be at most ${max} characters.`;
  if (/\p{N}/u.test(value)) return `${label} cannot contain numbers.`;
  if (!/^[\p{L}\p{M}]/u.test(value)) return `${label} must start with a letter.`;
  if (!PERSON_NAME.test(value)) return `${label} can only have letters, spaces, hyphens (-), apostrophes (') and dots.`;
  return null;
}

/** A business name: anything people write ("21st Century Realty", "RE/MAX"), with at least one letter. */
export function businessNameProblem(raw: string, label: string): string | null {
  const value = raw.trim();
  if (!value) return null;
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

/** Domains that never belong to a real person: reserved for examples and tests (RFC 2606, 6761), and common stand-ins. */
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
 * An email address: the right shape, and not on a domain no one receives mail at. Accounts
 * (signup, team members) also refuse throwaway inboxes. Empty passes (required is checked apart).
 */
export function emailProblem(raw: string, { allowDisposable = true }: { allowDisposable?: boolean } = {}): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (!isEmailShape(value)) return 'Enter a valid email address, e.g. name@company.com.';
  const kind = emailDomainKind(value);
  if (kind === 'placeholder') return `${value.split('@')[1]} is a placeholder domain. Enter a real email address.`;
  if (kind === 'disposable' && !allowDisposable) return 'Temporary email addresses cannot be used. Enter your work or personal email.';
  return null;
}

// --- Phone --------------------------------------------------------------------------------------

/** "+91 98765 43210" → "+919876543210"; null unless it carries its country code and is valid for that country. */
export function phoneE164(raw: string): string | null {
  const value = raw.trim();
  if (!value.startsWith('+') || /[^\d\s().+-]/.test(value)) return null;
  const parsed = parsePhoneNumberFromString(value);
  return parsed?.isValid() ? parsed.number : null;
}

/** A phone number with its country code. Empty passes (required is checked apart). */
export function phoneProblem(raw: string, label = 'Phone number'): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (!value.startsWith('+')) return `Add the country code to the ${label.toLowerCase()}, e.g. +1 416 555 0123.`;
  if (phoneE164(value)) return null;
  return `${label} is not valid. Check the country code and the number of digits.`;
}
