import parsePhoneNumberFromString from 'libphonenumber-js';
import { canonicalZone } from '@/common/utils/lead-timezone';
import { normalizePhone } from '@/lead/duplicates/identity';
import { isValidEmail } from '@/common/utils/email';
import { isTimeZone } from '@/common/utils/zoned-time';

export { isValidEmail };

export type Transform =
  | { kind: 'passthrough' }
  | { kind: 'text'; maxLen?: number }
  | { kind: 'name_split'; part: 'first' | 'last' }
  | { kind: 'phone_e164' }
  | { kind: 'timezone' }
  | { kind: 'email' }
  | { kind: 'number' }
  | { kind: 'currency_range'; part: 'min' | 'max' }
  | { kind: 'enum_map'; byOptionText: Record<string, string>; fallback?: string | null }
  | { kind: 'boolean'; truthy?: string[] }
  | { kind: 'constant'; value: string };

/**
 * Whether a stored phone can actually be rung. A leading "+" is not enough: "+91 123" looks
 * international and is nothing anyone can dial, and a number we keep but cannot dial is a lead
 * nobody reaches. Only a number libphonenumber reads end to end counts.
 */
export const isDialable = (phone: string | null | undefined): boolean =>
  Boolean(phone && parsePhoneNumberFromString(phone)?.isValid());

export interface TransformResult {
  value: string | number | boolean | null;
  warning?: string;
}

const DEFAULT_TRUTHY = ['yes', 'true', '1', 'on', 'agree', 'i agree', 'ok', 'okay', 'sure', 'consent'];

/**
 * What a form's "time zone" dropdown usually offers, as the IANA zone that keeps the right clock.
 * ponytail: North American labels only; add a row when a source sends something else.
 */
const ZONE_LABELS: [RegExp, string][] = [
  [/^(eastern|et|est|edt)(\s+(time|standard time|daylight time))?$/i, 'America/New_York'],
  [/^(central|ct|cst|cdt)(\s+(time|standard time|daylight time))?$/i, 'America/Chicago'],
  [/^(mountain|mt|mst|mdt)(\s+(time|standard time|daylight time))?$/i, 'America/Denver'],
  [/^(pacific|pt|pst|pdt)(\s+(time|standard time|daylight time))?$/i, 'America/Los_Angeles'],
  [/^(atlantic|ast|adt)(\s+(time|standard time|daylight time))?$/i, 'America/Halifax'],
  [/^(newfoundland|nst|ndt)(\s+(time|standard time|daylight time))?$/i, 'America/St_Johns'],
  [/^(alaska|akst|akdt)(\s+(time|standard time|daylight time))?$/i, 'America/Anchorage'],
  [/^(hawaii|hst|hawaii-aleutian)(\s+(time|standard time))?$/i, 'Pacific/Honolulu'],
  [/^arizona(\s+time)?$/i, 'America/Phoenix'],
  [/^(utc|gmt)$/i, 'UTC'],
];

/** An IANA zone from what a source sent: the name itself, an old alias, or a common label; null when it is none of those. */
export function parseTimeZone(raw: string): string | null {
  const text = raw.trim().replace(/\s+/g, ' ');
  if (!text) return null;
  const label = ZONE_LABELS.find(([re]) => re.test(text));
  if (label) return label[1];
  // "Pacific Time (US & Canada)" and the like: the first word decides.
  const first = ZONE_LABELS.find(([re]) => re.test(text.split(/[\s(/]/)[0] ?? ''));
  if (first && /time/i.test(text)) return first[1];
  const zone = canonicalZone(text.replace(/ /g, '_'));
  return /^[A-Za-z]+(\/[A-Za-z0-9_+-]+){1,2}$/.test(zone) && isTimeZone(zone) ? zone : null;
}


function splitName(input: string, part: 'first' | 'last'): string | null {
  const tokens = input.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;
  if (part === 'first') return tokens[0];
  return tokens.length > 1 ? tokens.slice(1).join(' ') : null;
}

/**
 * One amount as people type it: "1,000,000", "1000000.50", "45,00,000", "1.5", with an optional
 * "k" or "m"/"million". Every comma group is part of the number: reading only the first one made
 * "$1,000,000" a thousand dollars. A letter right after a k or m ("MXN") means it is not a suffix.
 */
const AMOUNT = /(\d+(?:,\d+)*(?:\.\d+)?)\s*(k|thousand|mm|m|mil|million)?(?![a-z])/gi;

function amountOf(digits: string, suffix: string | undefined): number | null {
  const n = Number(digits.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const s = suffix?.toLowerCase();
  if (s === 'k' || s === 'thousand') return Math.round(n * 1_000);
  if (s === 'm' || s === 'mm' || s === 'mil' || s === 'million') return Math.round(n * 1_000_000);
  return Math.round(n);
}

function parseMoney(raw: string): number | null {
  const m = new RegExp(AMOUNT.source, 'i').exec(raw);
  return m ? amountOf(m[1], m[2]) : null;
}

/** Dollars are what the app shows. Any other currency is kept as typed, never converted, and said so. */
const OTHER_CURRENCY = /[£€¥₹₩₽₱₦]|\b(GBP|EUR|INR|AUD|NZD|JPY|CNY|RMB|MXN|CHF|SGD|HKD|AED|ZAR|BRL|Rs\.?)\b/i;
/** "-50000", "– $50,000", "(50,000)": a negative amount, which no budget is. */
const NEGATIVE = /^\s*(?:[-−–]\s*[$£€]?\s*\d|\(\s*[$£€]?\s*\d[\d,.]*\s*\)\s*$)/;

function parseRange(raw: string, part: 'min' | 'max'): TransformResult {
  const text = raw.trim();
  if (!text) return { value: null };

  if (/not sure|unsure|don'?t know|flexible|n\/?a/i.test(text)) return { value: null };

  if (NEGATIVE.test(text)) return { value: null, warning: `"${text}" is a negative amount, so the budget was left empty` };

  const openLow = /^(under|below|less than|up to|<)/i.test(text);
  const openHigh = /(\+|and (up|above)|or more|plus)\s*$/i.test(text) || /^(over|above|more than|>)/i.test(text);

  const found = Array.from(text.matchAll(AMOUNT)).map((m) => ({ digits: m[1], suffix: m[2] }));
  // "300-450k", "1-1.5M": the suffix is written once, on the upper end, and belongs to both.
  if (found.length === 2 && !found[0].suffix && found[1].suffix && Number(found[0].digits.replace(/,/g, '')) < Number(found[1].digits.replace(/,/g, ''))) {
    found[0].suffix = found[1].suffix;
  }
  const numbers = found.map((f) => amountOf(f.digits, f.suffix)).filter((n): n is number => n !== null);

  if (numbers.length === 0) return { value: null, warning: `Could not read an amount from "${text}"` };

  const currency = OTHER_CURRENCY.exec(text)?.[0];
  const foreign = currency ? `"${text}" is not in dollars (${currency}); saved as the same number without converting` : undefined;

  if (numbers.length === 1) {
    const n = numbers[0];
    if (openLow) return { value: part === 'min' ? 0 : n, warning: foreign };
    if (openHigh) {
      return part === 'min'
        ? { value: n, warning: foreign }
        : { value: Math.round(n * 1.5), warning: foreign ?? `"${text}" has no upper limit, so the max was set to 1.5 times ${n.toLocaleString('en-US')}` };
    }
    return { value: n, warning: foreign };
  }

  const sorted = [...numbers].sort((a, b) => a - b);
  return { value: part === 'min' ? sorted[0] : sorted[sorted.length - 1], warning: foreign };
}

/** A budget cell read as a min and a max (a single amount is both), with what the owner should check. */
export function parseBudget(raw: string): { min: number | null; max: number | null; range: boolean; warnings: string[] } {
  const min = parseRange(raw, 'min');
  const max = parseRange(raw, 'max');
  const warnings = [...new Set([min.warning, max.warning].filter((w): w is string => Boolean(w)))];
  const asNumber = (v: TransformResult['value']) => (typeof v === 'number' ? v : null);
  return { min: asNumber(min.value), max: asNumber(max.value), range: asNumber(min.value) !== asNumber(max.value), warnings };
}

export function applyTransform(
  transform: Transform,
  textValues: string[],
  scalarText: string,
): TransformResult {
  switch (transform.kind) {
    case 'constant':
      return { value: transform.value };

    case 'passthrough':
    case 'text': {
      if (!scalarText) return { value: null };
      const max = transform.kind === 'text' ? (transform.maxLen ?? 2000) : 2000;
      return { value: scalarText.slice(0, max) };
    }

    case 'name_split':
      return { value: scalarText ? splitName(scalarText, transform.part) : null };

    case 'email': {
      const e = scalarText.trim().toLowerCase();
      if (!e) return { value: null };
      return { value: e };
    }

    case 'phone_e164': {
      if (!scalarText) return { value: null };
      // No country is ever assumed. A bare national number says nothing about where it is
      // from — the same ten digits are valid in dozens of countries — so guessing one turns
      // a reachable lead into an unreachable number that still looks right. Leaving it
      // unparsed is what flags the row for review and keeps it out of the dialler.
      const number = normalizePhone(scalarText);
      if (!number) {
        return {
          value: scalarText,
          warning: scalarText.trim().startsWith('+')
            ? `"${scalarText}" is not a phone number we can read`
            : `"${scalarText}" has no country code, so we cannot tell which country it is from — add one, e.g. +1 512 555 0100`,
        };
      }
      return { value: number };
    }

    case 'timezone': {
      if (!scalarText.trim()) return { value: null };
      const zone = parseTimeZone(scalarText);
      return zone ? { value: zone } : { value: null, warning: `Unrecognized time zone "${scalarText}" — the lead's phone number decides instead` };
    }

    case 'number': {
      const n = parseMoney(scalarText);
      return n === null ? { value: null, warning: `Could not read a number from "${scalarText}"` } : { value: n };
    }

    case 'currency_range':
      return parseRange(scalarText, transform.part);

    case 'enum_map': {
      if (textValues.length === 0) return { value: null };
      const key = textValues[0].trim().toLowerCase();
      const hit = transform.byOptionText[key];
      if (hit) return { value: hit };
      return {
        value: transform.fallback ?? null,
        warning: `Unrecognized option "${textValues[0]}"`,
      };
    }

    case 'boolean': {
      if (!scalarText) return { value: false };
      const truthy = transform.truthy ?? DEFAULT_TRUTHY;
      return { value: truthy.includes(scalarText.trim().toLowerCase()) };
    }
  }
}
