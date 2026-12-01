import { canonicalZone } from '@/common/utils/lead-timezone';
import { normalizeEmail, normalizePhone } from '@/lead/duplicates/identity';
import { PHONE_UNPARSED_REASON } from '@/lead/review-reasons';
import { splitName } from '@/integrations/adapters/airtable/airtable.mapping';
import { MAX_CUSTOM_NAME, MAX_PATH_CHARS } from './constants';
import { isValidPath, parsePath, valueAt, type Leaf } from './flatten';

/**
 * The mapping an owner saves for a webhook (JSON path in the payload -> lead
 * field) and the one function that applies it. The live preview, the dry run
 * and the real delivery all go through `mapPayload`, so what the owner sees on
 * screen is exactly what a delivery makes. Pure: no I/O.
 */

export const TARGETS = [
  'full_name',
  'first_name',
  'last_name',
  'phone',
  'email',
  'timezone',
  'location',
  'timeline',
  'budget_range',
  'min_budget',
  'max_budget',
  'bedrooms',
  'motivation',
  'consent',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'custom',
] as const;
export type Target = (typeof TARGETS)[number];

export interface MappingField {
  path: string;
  target: Target;
  /** The extra field's name; only, and always, with target `custom`. */
  customName?: string;
}

/** The lead columns a target fills; a custom field fills none. */
const CLAIMS: Record<Target, string[]> = {
  full_name: ['first_name', 'last_name'],
  first_name: ['first_name'],
  last_name: ['last_name'],
  phone: ['phone'],
  email: ['email'],
  timezone: ['timezone'],
  location: ['location'],
  timeline: ['timeline'],
  budget_range: ['min_budget', 'max_budget'],
  min_budget: ['min_budget'],
  max_budget: ['max_budget'],
  bedrooms: ['bedrooms'],
  motivation: ['motivation'],
  consent: ['consent'],
  utm_source: ['utm_source'],
  utm_medium: ['utm_medium'],
  utm_campaign: ['utm_campaign'],
  custom: [],
};

const COLUMN_LABEL: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  phone: 'Phone',
  email: 'Email',
  timezone: 'Time zone',
  location: 'Location',
  timeline: 'Timeline',
  min_budget: 'Budget minimum',
  max_budget: 'Budget maximum',
  bedrooms: 'Bedrooms',
  motivation: 'Notes',
  consent: 'Consent',
  utm_source: 'UTM source',
  utm_medium: 'UTM medium',
  utm_campaign: 'UTM campaign',
};

export interface FieldError {
  path: string;
  message: string;
}

/** Every rule a mapping must pass before it is saved or tried. Field errors, so the UI can point at the row. */
export function validateFields(fields: MappingField[]): FieldError[] {
  const errors: FieldError[] = [];
  const claimed = new Set<string>();
  const customNames = new Set<string>();
  const paths = new Set<string>();

  fields.forEach((f, i) => {
    const at = `fields.${i}`;
    if (f.path.length > MAX_PATH_CHARS) errors.push({ path: `${at}.path`, message: `Path is longer than ${MAX_PATH_CHARS} characters` });
    else if (!isValidPath(f.path)) errors.push({ path: `${at}.path`, message: `"${f.path}" is not a path we can read (use a.b, a[0].b or ["a key"])` });
    if (paths.has(f.path)) errors.push({ path: `${at}.path`, message: `"${f.path}" is mapped twice` });
    paths.add(f.path);

    if (f.target === 'custom') {
      const name = (f.customName ?? '').trim();
      if (!name) errors.push({ path: `${at}.customName`, message: 'Give the extra field a name' });
      else if (name.length > MAX_CUSTOM_NAME) errors.push({ path: `${at}.customName`, message: `Keep the name under ${MAX_CUSTOM_NAME} characters` });
      else if (customNames.has(name.toLowerCase())) errors.push({ path: `${at}.customName`, message: `Two fields are both named "${name}"` });
      else customNames.add(name.toLowerCase());
      return;
    }
    if (f.customName) errors.push({ path: `${at}.customName`, message: 'Only an extra field takes a name' });

    for (const column of CLAIMS[f.target]) {
      if (claimed.has(column)) errors.push({ path: `${at}.target`, message: `${COLUMN_LABEL[column] ?? column} is already filled from another field` });
      claimed.add(column);
    }
  });

  if (!claimed.has('phone') && !claimed.has('email')) errors.push({ path: 'fields', message: 'Map at least one contact field: phone or email' });
  return errors;
}

// --- Reading values -----------------------------------------------------------

const MAX_TEXT = 255;
const MAX_NOTES = 5_000;
const MAX_CUSTOM_FIELDS = 50;
const MAX_CUSTOM_VALUE = 1_000;

const cap = (v: string, max: number): string => (v.length > max ? v.slice(0, max) : v);

/** "₹45,00,000", "$450k", "1.2M", "45 lakh", "1.5 Cr" -> a number; anything else -> null. */
export function parseMoney(text: string): number | null {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|mn|million|l|lac|lakh|lakhs|cr|crore|crores)?\b/i.exec(text.replace(/\s+/g, ' '));
  if (!m) return null;
  const base = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(base)) return null;
  const unit = (m[2] ?? '').toLowerCase();
  const factor =
    unit === 'k' || unit === 'thousand'
      ? 1e3
      : unit === 'm' || unit === 'mn' || unit === 'million'
        ? 1e6
        : unit.startsWith('l')
          ? 1e5
          : unit.startsWith('cr')
            ? 1e7
            : 1;
  const value = base * factor;
  // numeric(14,2) on the lead.
  return value >= 0 && value < 1e12 ? Math.round(value * 100) / 100 : null;
}

/**
 * A budget as min and max. "300k - 500k" and "300k to 500k" are a range; "under
 * 500k" / "up to 500k" a maximum; "500k+" / "over 500k" a minimum; a single
 * amount is read as the maximum the person can spend.
 */
export function parseBudgetRange(text: string): { min: number | null; max: number | null } {
  const parts = text.split(/\s*(?:-|–|—|\bto\b)\s*/i).filter((p) => /\d/.test(p));
  if (parts.length >= 2) {
    // "3-5 lakh": the unit is written once, on the upper end, and applies to both.
    const unit = /\d\s*([a-z]+)/i.exec(parts[1])?.[1] ?? '';
    const lower = unit && !/\d\s*[a-z]/i.test(parts[0]) ? `${parts[0]} ${unit}` : parts[0];
    const a = parseMoney(lower);
    const b = parseMoney(parts[1]);
    if (a !== null && b !== null) return a <= b ? { min: a, max: b } : { min: b, max: a };
  }
  const one = parseMoney(text);
  if (one === null) return { min: null, max: null };
  if (/\b(over|above|from|min(imum)?|at least)\b|\+\s*$/i.test(text)) return { min: one, max: null };
  return { min: null, max: one };
}

const TRUTHY = new Set(['true', 'yes', 'y', '1', 'on', 'checked', 'agree', 'agreed', 'accepted', 'granted', 'opt-in', 'optin', 'opted in']);

function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The lead a payload maps to, before anything is written. */
export interface MappedLead {
  values: {
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    phone: string | null;
    timezone: string | null;
    location: string | null;
    timeline: string | null;
    minBudget: number | null;
    maxBudget: number | null;
    bedrooms: number | null;
    motivation: string | null;
    utmSource: string | null;
    utmMedium: string | null;
    utmCampaign: string | null;
  };
  /** True when a mapped consent field says yes; false when it says anything else; null when none is mapped or it is empty. */
  consent: boolean | null;
  customFields: Record<string, string>;
  normalizedPhone: string | null;
  normalizedEmail: string | null;
  /** A lead is made only with a phone or a valid email. */
  wouldCreate: boolean;
  /** Put on the lead's review list. */
  reviewReasons: string[];
  /** Shown to the owner on the preview; not stored. */
  warnings: string[];
}

/** Applies `fields` to one payload. */
export function mapPayload(payload: unknown, fields: MappingField[]): MappedLead {
  const values: MappedLead['values'] = {
    firstName: null,
    lastName: null,
    email: null,
    phone: null,
    timezone: null,
    location: null,
    timeline: null,
    minBudget: null,
    maxBudget: null,
    bedrooms: null,
    motivation: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
  };
  const customFields: Record<string, string> = {};
  const warnings: string[] = [];
  let consent: boolean | null = null;
  let fullName: string | null = null;

  const keep = (name: string, value: string) => {
    if (Object.keys(customFields).length < MAX_CUSTOM_FIELDS) customFields[cap(name, MAX_CUSTOM_NAME)] = cap(value, MAX_CUSTOM_VALUE);
  };

  for (const f of fields) {
    let text: string;
    try {
      text = valueAt(payload, f.path).value.trim();
    } catch {
      text = '';
    }
    if (!text) continue;

    switch (f.target) {
      case 'full_name':
        fullName = cap(text, 201);
        break;
      case 'first_name':
        values.firstName = cap(text, 100);
        break;
      case 'last_name':
        values.lastName = cap(text, 100);
        break;
      case 'phone':
        values.phone = cap(text, 50);
        break;
      case 'email':
        values.email = cap(text, 255);
        break;
      case 'timezone':
        if (isTimeZone(text)) values.timezone = cap(canonicalZone(text), 100);
        else {
          warnings.push(`"${text}" is not a time zone we know (use a name like America/Chicago); kept as an extra field`);
          keep('Time zone (as sent)', text);
        }
        break;
      case 'location':
        values.location = cap(text, MAX_TEXT);
        break;
      case 'timeline':
        values.timeline = cap(text, 100);
        break;
      case 'motivation':
        values.motivation = cap(text, MAX_NOTES);
        break;
      case 'utm_source':
        values.utmSource = cap(text, MAX_TEXT);
        break;
      case 'utm_medium':
        values.utmMedium = cap(text, MAX_TEXT);
        break;
      case 'utm_campaign':
        values.utmCampaign = cap(text, MAX_TEXT);
        break;
      case 'min_budget':
      case 'max_budget': {
        const n = parseMoney(text);
        if (n === null) {
          warnings.push(`${COLUMN_LABEL[f.target]}: "${text}" is not an amount; kept as an extra field`);
          keep(COLUMN_LABEL[f.target], text);
        } else if (f.target === 'min_budget') values.minBudget = n;
        else values.maxBudget = n;
        break;
      }
      case 'budget_range': {
        const { min, max } = parseBudgetRange(text);
        if (min === null && max === null) {
          warnings.push(`Budget: "${text}" is not an amount or a range; kept as an extra field`);
          keep('Budget', text);
        } else {
          values.minBudget = min;
          values.maxBudget = max;
        }
        break;
      }
      case 'bedrooms': {
        const m = /\d+/.exec(text);
        const n = m ? Number(m[0]) : NaN;
        if (Number.isInteger(n) && n >= 0 && n <= 50) values.bedrooms = n;
        else {
          warnings.push(`Bedrooms: "${text}" is not a number of bedrooms; kept as an extra field`);
          keep('Bedrooms', text);
        }
        break;
      }
      case 'consent':
        consent = TRUTHY.has(text.toLowerCase());
        break;
      case 'custom':
        keep((f.customName ?? f.path).trim() || f.path, text);
        break;
    }
  }

  if (fullName && !values.firstName) {
    const split = splitName(fullName);
    values.firstName = cap(split.firstName, 100);
    values.lastName = values.lastName ?? (split.lastName ? cap(split.lastName, 100) : null);
  }

  const normalizedPhone = normalizePhone(values.phone);
  const normalizedEmail = normalizeEmail(values.email);
  const reviewReasons: string[] = [];
  if (values.phone && !normalizedPhone) {
    reviewReasons.push(PHONE_UNPARSED_REASON);
    warnings.push(`Phone "${values.phone}" could not be read as a dialable number; include the country code (+1 512 555 0101)`);
  }
  if (values.email && !normalizedEmail) warnings.push(`"${values.email}" is not a valid email address`);
  if (values.minBudget !== null && values.maxBudget !== null && values.minBudget > values.maxBudget) {
    warnings.push('Budget minimum is more than the maximum; both kept as sent');
  }

  return {
    values,
    consent,
    customFields,
    normalizedPhone,
    normalizedEmail,
    wouldCreate: Boolean(values.phone || normalizedEmail),
    reviewReasons,
    warnings,
  };
}

// --- Suggestions --------------------------------------------------------------

/** Hints on the last named segment of a path, lowercased with punctuation removed. */
const HINTS: [Exclude<Target, 'custom'>, RegExp][] = [
  ['email', /^(e?mail|emailaddress|youremail|contactemail|workemail)$/],
  ['phone', /phone|mobile|cell|whatsapp|contactnumber|contactno|telephone|^tel$/],
  ['first_name', /^(first|given)name$|^fname$|^first$/],
  ['last_name', /^(last|family|sur)name$|^lname$|^surname$|^last$/],
  ['full_name', /^(your)?(full)?name$|^(contact|lead|client|customer|buyer)name$/],
  ['utm_source', /^utmsource$/],
  ['utm_medium', /^utmmedium$/],
  ['utm_campaign', /^utmcampaign$/],
  ['timezone', /^(time)?zone$|^tz$|^timezone$/],
  ['consent', /consent|optin|agreetocontact|smsconsent|tcpa/],
  ['budget_range', /^budget(range)?$|^pricerange$/],
  ['min_budget', /^(min|minimum)(budget|price)$|^budgetmin$/],
  ['max_budget', /^(max|maximum)(budget|price)$|^budgetmax$/],
  ['bedrooms', /^bed(room)?s?$|^bhk$|^beds$/],
  ['location', /^(preferred)?(location|city|area|address|neighbou?rhood|region|locality)$/],
  ['timeline', /timeline|timeframe|movein|whentobuy|purchasetime|howsoon/],
  ['motivation', /^(notes?|message|comments?|motivation|requirements?|remarks?|details)$/],
];

const EMAIL_VALUE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function lastName(path: string): string {
  try {
    const named = parsePath(path).filter((t): t is string => typeof t === 'string');
    return (named[named.length - 1] ?? path).toLowerCase().replace(/[^a-z0-9]/g, '');
  } catch {
    return '';
  }
}

/** A first guess from a payload's leaves. Only a prefill: the owner confirms it. */
export function suggestFields(leaves: Leaf[]): MappingField[] {
  const readable = leaves.filter((l) => l.type !== 'object' && l.type !== 'empty' && l.type !== 'null');
  const out: MappingField[] = [];
  const usedPaths = new Set<string>();
  const usedColumns = new Set<string>();

  const take = (target: Exclude<Target, 'custom'>, leaf: Leaf) => {
    if (CLAIMS[target].some((c) => usedColumns.has(c))) return;
    out.push({ path: leaf.path, target });
    usedPaths.add(leaf.path);
    CLAIMS[target].forEach((c) => usedColumns.add(c));
  };

  for (const [target, hint] of HINTS) {
    const hit = readable.find((l) => !usedPaths.has(l.path) && hint.test(lastName(l.path)));
    if (hit) take(target, hit);
  }
  // A name split into first and last makes a full name redundant.
  if (usedColumns.has('first_name') && out.some((f) => f.target === 'full_name') && out.some((f) => f.target === 'first_name')) {
    out.splice(out.findIndex((f) => f.target === 'full_name'), 1);
  }
  // No field called "email": the first value that is one.
  if (!usedColumns.has('email')) {
    const byValue = readable.find((l) => !usedPaths.has(l.path) && EMAIL_VALUE.test(l.value.trim()));
    if (byValue) take('email', byValue);
  }
  return out;
}
