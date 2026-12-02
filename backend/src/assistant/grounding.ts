import type { StoredMessage } from './providers/model-provider';

/**
 * The grounding check: does each name, number, phone number, time, date and lead status in an
 * answer appear in what the model was given for that answer? It reads the same input the model
 * read (the user's turns with their context blocks, and tool results), never the system prompt or
 * the model's own earlier answers, which could themselves be made up.
 *
 * For now it only logs (the message's `grounding`, the server log and a monthly count), so the rate
 * of honest misses can be measured before anything is blocked or rewritten. It errs towards
 * "supported": a fact that appears anywhere in the input counts, and so does a time or date the
 * model converted from UTC into a zone named in the input.
 */

export type ClaimKind = 'name' | 'number' | 'phone' | 'time' | 'date' | 'status';

export interface Claim {
  kind: ClaimKind;
  text: string;
}

export interface Grounding {
  /** Claims found in the answer. */
  checked: number;
  /** The ones nothing in the input supports (at most MAX_FINDINGS). */
  unsupported: Claim[];
}

/** A lead ref the answer used, and the name it stands for in this chat. */
export interface NamedRef {
  ref: string;
  name: string;
}

const MAX_FINDINGS = 10;
/** Dates a few days either side of now are fair: "tomorrow (Dec 3)" is worked out, not read. */
const NEARBY_DAYS = 8;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?';
const MONTH_DAY = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'gi');
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`, 'gi');
const ISO = /\b(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?/g;
const ZONE = /\b(?:America|Europe|Asia|Africa|Australia|Pacific|Atlantic|Indian|Etc)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?\b/g;
const TIME_12 = /\b(\d{1,2})(?::([0-5]\d))?\s?([ap])\.?\s?m\b\.?/gi;
const TIME_24 = /(?<![T\d:.])([01]?\d|2[0-3]):([0-5]\d)(?![:\d])/g;
const PHONE = /(?<![\w])\+?\d[\d\s().-]{8,}\d(?![\w])/g;
const NUMBER = /(?<![\w.])\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s?([kKmM](?![a-z])|%)?/g;
const REF = /\[[A-Z]\d{1,4}\]/g;
const LEAD_REF = /\[L\d{1,4}\]/;
/** "last 7 days", "within 10 minutes", "14 din": a time window offered or searched, not a fact about a record. */
const DURATION = /\b\d+\s*(?:-\s*\d+\s*)?(?:min(?:ute)?s?|hours?|hrs?|days?|weeks?|months?|years?|din|ghante|ghanta|mahine)\b/gi;
const ORDINAL = /\b\d+(?:st|nd|rd|th)\b/gi;

/** Lead statuses as they read in an answer, and their stored value. Common words ("new", "interested") are left out. */
const STATUSES: [RegExp, string][] = [
  [/\bnot interested\b/i, 'not_interested'],
  [/\bappointment requested\b/i, 'appointment_requested'],
  [/\bappointment booked\b/i, 'appointment_booked'],
  [/\bfollow[ -]up\b(?= *(?:status|\)|,|$))/im, 'follow_up'],
  [/\bunresponsive\b/i, 'unresponsive'],
  [/\bcontacting\b/i, 'contacting'],
  [/\bengaged\b/i, 'engaged'],
];

/** What the model was given: all of it as text, and each tool result's body on its own. */
export interface EvidenceSource {
  text: string;
  results: string[];
}

const AS_OF = /^As of \S+: /;

/**
 * What the model was given for this answer: the user's turns (what they typed, the context block,
 * office Knowledge, their memory) and tool results, plus the model's own notes when they stand in
 * for a long chat's older messages. Not its earlier answers.
 */
export function evidenceOf(messages: readonly StoredMessage[]): EvidenceSource {
  const parts: string[] = [];
  const results: string[] = [];
  let notesNext = false;
  for (const m of messages) {
    for (const b of m.content) {
      if (b.type === 'tool_result') {
        const body = String((b as { content: unknown }).content ?? '');
        parts.push(body);
        results.push(body.replace(AS_OF, ''));
      } else if (b.type === 'text' && m.role === 'user') {
        const text = String((b as { text: unknown }).text ?? '');
        parts.push(text);
        if (text.startsWith('<earlier_conversation>')) notesNext = true;
      } else if (b.type === 'text' && notesNext) parts.push(String((b as { text: unknown }).text ?? ''));
    }
    if (m.role === 'assistant') notesNext = false;
  }
  return { text: parts.join('\n'), results };
}

interface Evidence {
  lower: string;
  numbers: Set<string>;
  phones: string[];
  times: Set<string>;
  dates: Set<string>;
}

const timeKey = (hour: number, minute: number, ampm: string): string => `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${ampm.toUpperCase()}`;
const dateKey = (month: number, day: number): string => `${month}-${day}`;
const monthIndex = (name: string): number => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;

/** A number as compared: no commas, no trailing zero decimals, thousands and millions spelled out. */
function numberKey(whole: string, fraction: string | undefined, suffix: string | undefined): string {
  let value = Number(`${whole.replace(/,/g, '')}${fraction ? `.${fraction}` : ''}`);
  if (suffix && /k/i.test(suffix)) value *= 1_000;
  if (suffix && /m/i.test(suffix)) value *= 1_000_000;
  return String(Number(value.toFixed(2)));
}

const zoneOk = (zone: string): boolean => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
};

function addInstant(e: Evidence, at: Date, zones: readonly string[]): void {
  for (const timeZone of zones) {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
        .formatToParts(at)
        .map((p) => [p.type, p.value]),
    );
    e.times.add(timeKey(Number(parts.hour), Number(parts.minute), parts.dayPeriod));
    e.dates.add(dateKey(Number(parts.month), Number(parts.day)));
  }
}

/** Everything in the input an answer may lean on, in the forms an answer writes it. */
export function indexEvidence({ text, results }: EvidenceSource, now: Date): Evidence {
  const e: Evidence = { lower: text.toLowerCase(), numbers: new Set(), phones: [], times: new Set(), dates: new Set() };
  const zones = ['UTC', ...new Set([...text.matchAll(ZONE)].map(([z]) => z).filter(zoneOk))];

  for (const [, y, mo, d, h, mi, offset] of text.matchAll(ISO)) {
    e.numbers.add(String(Number(y)));
    if (h === undefined) {
      e.dates.add(dateKey(Number(mo), Number(d)));
      continue;
    }
    const at = new Date(`${y}-${mo}-${d}T${h}:${mi}:00${offset ? (offset === 'Z' ? 'Z' : offset) : 'Z'}`);
    if (!Number.isNaN(at.getTime())) addInstant(e, at, zones);
  }
  for (let i = -NEARBY_DAYS; i <= NEARBY_DAYS; i++) addInstant(e, new Date(now.getTime() + i * 86_400_000), zones);

  const plain = text.replace(ISO, ' ');
  for (const [, h, mi, ap] of plain.matchAll(TIME_12)) e.times.add(timeKey(Number(h), Number(mi ?? 0), `${ap}m`));
  for (const [, h, mi] of plain.matchAll(TIME_24)) e.times.add(timeKey(Number(h), Number(mi), Number(h) < 12 ? 'am' : 'pm'));
  for (const [, mo, d] of plain.matchAll(MONTH_DAY)) e.dates.add(dateKey(monthIndex(mo), Number(d)));
  for (const [, d, mo] of plain.matchAll(DAY_MONTH)) e.dates.add(dateKey(monthIndex(mo), Number(d)));
  for (const [p] of plain.matchAll(PHONE)) {
    const digits = p.replace(/\D/g, '');
    if (digits.length >= 7) e.phones.push(digits);
  }
  for (const [, whole, fraction, suffix] of plain.matchAll(NUMBER)) e.numbers.add(numberKey(whole, fraction, suffix));
  // How many items a result listed: "you have 3 hot leads" is counted, not read.
  for (const body of results) addLengths(e, body);
  return e;
}

function addLengths(e: Evidence, json: string): void {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return;
  }
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) {
      e.numbers.add(String(v.length));
      v.forEach(walk);
    } else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  walk(value);
}

/** The claims an answer makes, each with whether the input supports it. */
export function checkGrounding(answer: string, evidence: Evidence, refs: readonly NamedRef[] = []): Grounding {
  const claims: (Claim & { ok: boolean })[] = [];

  for (const { ref, name } of refs) {
    const words = name.toLowerCase().split(/\s+/).filter((w) => /\p{L}{2,}/u.test(w));
    if (!words.length) continue;
    let from = 0;
    for (;;) {
      const at = answer.indexOf(`[${ref}]`, from);
      if (at < 0) break;
      from = at + ref.length + 2;
      const line = answer.slice(Math.max(0, answer.lastIndexOf('\n', at - 1) + 1, at - 60), at).toLowerCase();
      claims.push({ kind: 'name', text: `${line.trim().slice(-40)} [${ref}] (is ${name})`, ok: words.some((w) => line.includes(w)) });
    }
  }

  let rest = answer.replace(REF, ' ');
  rest = rest.replace(PHONE, (p) => {
    const digits = p.replace(/\D/g, '');
    if (digits.length < 10) return p;
    const last10 = digits.slice(-10);
    claims.push({ kind: 'phone', text: p.trim(), ok: evidence.phones.some((d) => d.endsWith(last10)) });
    return ' ';
  });
  rest = rest.replace(TIME_12, (t, h: string, mi: string | undefined, ap: string) => {
    claims.push({ kind: 'time', text: t.trim(), ok: evidence.times.has(timeKey(Number(h), Number(mi ?? 0), `${ap}m`)) });
    return ' ';
  });
  rest = rest.replace(MONTH_DAY, (t, mo: string, d: string) => {
    claims.push({ kind: 'date', text: t.trim(), ok: evidence.dates.has(dateKey(monthIndex(mo), Number(d))) });
    return ' ';
  });
  rest = rest.replace(DAY_MONTH, (t, d: string, mo: string) => {
    claims.push({ kind: 'date', text: t.trim(), ok: evidence.dates.has(dateKey(monthIndex(mo), Number(d))) });
    return ' ';
  });
  rest = rest.replace(ORDINAL, ' ').replace(DURATION, ' ').replace(/^\s*\d+[.)]\s/gm, ' ');
  const numbers: (Claim & { ok: boolean; value: number })[] = [];
  for (const [t, whole, fraction, suffix] of rest.matchAll(NUMBER)) {
    const key = numberKey(whole, fraction, suffix);
    numbers.push({ kind: 'number', text: t.trim(), ok: evidence.numbers.has(key), value: Number(key) });
  }
  // A total of the answer's own numbers ("Total: 20" under counts that add up to 20) is worked out, not made up.
  for (const n of numbers) {
    const others = numbers.filter((o) => o !== n);
    if (!n.ok && others.length >= 2 && others.every((o) => o.ok) && others.reduce((sum, o) => sum + o.value, 0) === n.value) n.ok = true;
  }
  claims.push(...numbers.map(({ kind, text, ok }) => ({ kind, text, ok })));
  // A status is a claim when it is said of a lead (a line naming one by ref); elsewhere it is the app's vocabulary.
  for (const line of answer.split('\n').filter((l) => LEAD_REF.test(l))) {
    for (const [pattern, value] of STATUSES) {
      const found = line.match(pattern);
      if (found) claims.push({ kind: 'status', text: found[0], ok: evidence.lower.includes(value) || evidence.lower.includes(found[0].toLowerCase()) });
    }
  }

  return {
    checked: claims.length,
    unsupported: claims.filter((c) => !c.ok).slice(0, MAX_FINDINGS).map(({ kind, text }) => ({ kind, text })),
  };
}
