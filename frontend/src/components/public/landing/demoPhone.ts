/** The demo call's phone rules, kept apart from the modal so they can be tested. */

/**
 * The only countries the demo calls (the server's DEMO_CALL_COUNTRIES must allow both). Each
 * takes the national number: ten digits, an Indian mobile starting 6–9.
 */
export const COUNTRIES = [
  { id: 'US', label: 'United States', flag: '🇺🇸', code: '+1', placeholder: '555 012 3456', valid: /^[2-9]\d{9}$/, example: '555 012 3456' },
  { id: 'IN', label: 'India', flag: '🇮🇳', code: '+91', placeholder: '98765 43210', valid: /^[6-9]\d{9}$/, example: '98765 43210' },
] as const;
export type CountryId = (typeof COUNTRIES)[number]['id'];

/** The national digits typed, without a repeated country code or trunk 0 ("+91 0987…" → "987…"). */
export function nationalDigits(raw: string, code: string): string {
  let digits = raw.replace(/\D/g, '');
  const cc = code.slice(1);
  if (digits.length > 10 && digits.startsWith(cc)) digits = digits.slice(cc.length);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

/** Numbers this browser already got a demo call on, by UTC day; the server enforces the same limit. */
const CALLED_KEY = 'rv_demo_called';
export const today = () => new Date().toISOString().slice(0, 10);
export function calledToday(phone: string): boolean {
  try {
    const seen = JSON.parse(localStorage.getItem(CALLED_KEY) ?? '{}') as Record<string, string>;
    return seen[phone] === today();
  } catch {
    return false;
  }
}
export function rememberCalled(phone: string): void {
  try {
    const seen = JSON.parse(localStorage.getItem(CALLED_KEY) ?? '{}') as Record<string, string>;
    const day = today();
    const kept = Object.fromEntries(Object.entries(seen).filter(([, d]) => d === day));
    localStorage.setItem(CALLED_KEY, JSON.stringify({ ...kept, [phone]: day }));
  } catch {
    // Storage blocked: the server still holds the limit.
  }
}

/**
 * The first name as the AI will say it, or '' when it is not one: letters (any script) with the
 * marks, spaces, apostrophes, hyphens and dots names have, at most two words and 40 characters, and
 * nothing shaped like a web address. The server checks the same.
 */
export function demoName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > 40 || name.split(' ').length > 2) return '';
  if (!/^[\p{L}\p{M}][\p{L}\p{M}'’ .-]*$/u.test(name) || /\p{L}\.\p{L}{2,}/u.test(name)) return '';
  return name;
}

/** The full number to call, or null when it is not a valid mobile number for the country. */
export function demoPhone(raw: string, country: (typeof COUNTRIES)[number]): string | null {
  const digits = nationalDigits(raw, country.code);
  return country.valid.test(digits) ? `${country.code}${digits}` : null;
}
