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

/** Demo calls one number gets a day: the server's DEMO_CALL_PER_NUMBER_PER_DAY default, which holds the real limit. */
export const CALLS_PER_NUMBER_PER_DAY = 3;

/**
 * Demo calls this browser asked for today, per number ("day:count"), so a number that used up its
 * calls is told so before the bot check. Older entries ("day" alone) count as one call.
 */
const CALLED_KEY = 'rv_demo_called';
export const today = () => new Date().toISOString().slice(0, 10);

function readToday(): Record<string, number> {
  const seen = JSON.parse(localStorage.getItem(CALLED_KEY) ?? '{}') as Record<string, unknown>;
  const day = today();
  const counts: Record<string, number> = {};
  for (const [phone, v] of Object.entries(seen)) {
    if (typeof v !== 'string') continue;
    const [d, n] = v.split(':');
    if (d === day) counts[phone] = Math.max(1, Number(n) || 1);
  }
  return counts;
}

function writeToday(counts: Record<string, number>): void {
  const day = today();
  localStorage.setItem(CALLED_KEY, JSON.stringify(Object.fromEntries(Object.entries(counts).map(([p, n]) => [p, `${day}:${n}`]))));
}

export function usedUpToday(phone: string): boolean {
  try {
    return (readToday()[phone] ?? 0) >= CALLS_PER_NUMBER_PER_DAY;
  } catch {
    return false;
  }
}

/** One more call placed to this number today. */
export function rememberCall(phone: string): void {
  try {
    const counts = readToday();
    writeToday({ ...counts, [phone]: (counts[phone] ?? 0) + 1 });
  } catch {
    // Storage blocked: the server still holds the limit.
  }
}

/** The server said this number has had all its calls today. */
export function rememberUsedUp(phone: string): void {
  try {
    writeToday({ ...readToday(), [phone]: CALLS_PER_NUMBER_PER_DAY });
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
