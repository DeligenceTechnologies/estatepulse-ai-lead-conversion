import type { ImportedRecord } from '../adapter.interface';
import { splitName } from '../airtable/airtable.mapping';

/**
 * Pure Gmail logic: decoding a message (MIME tree, base64url, encoded-word
 * headers, HTML), reading the "Name: … / Phone: …" lines that lead-portal and
 * website-form notifications carry, and choosing who the lead is. No HTTP here.
 *
 * Gmail API v1 shapes (users.messages.get, format=full):
 *  - `payload` is a MIME tree. Body bytes are base64url in `body.data`; a part
 *    with `filename` (or only `body.attachmentId`) is an attachment and is never read.
 *  - Header values are as sent: a non-ASCII name may be an RFC 2047 encoded
 *    word (=?UTF-8?B?…?=), decoded here.
 *  - `internalDate` is milliseconds since epoch, as a string: when Gmail received it.
 *
 * Who the lead is, in order:
 *  1. an email/phone written in the body ("Email: jane@x.com"), which is how
 *     Zillow, Realtor.com and website forms hand over the enquirer;
 *  2. else the Reply-To address (portals reply-route to the enquirer);
 *  3. else the From address.
 * An address that is the connected mailbox itself, an automated sender
 * (no-reply, notifications…) or a lead portal's own address is never a lead.
 */

export interface GmailHeader {
  name?: string | null;
  value?: string | null;
}

export interface GmailPart {
  partId?: string | null;
  mimeType?: string | null;
  filename?: string | null;
  headers?: GmailHeader[] | null;
  body?: { size?: number | null; data?: string | null; attachmentId?: string | null } | null;
  parts?: GmailPart[] | null;
}

export interface GmailMessage {
  id?: string | null;
  threadId?: string | null;
  labelIds?: string[] | null;
  snippet?: string | null;
  internalDate?: string | null;
  payload?: GmailPart | null;
}

export interface GmailLabel {
  id?: string | null;
  name?: string | null;
  type?: string | null;
  labelListVisibility?: string | null;
}

/** A message as text, after MIME decoding. */
export interface DecodedMessage {
  id: string;
  threadId: string | null;
  subject: string;
  from: Address | null;
  replyTo: Address | null;
  receivedAt: Date | null;
  /** Plain text: the text/plain part, else the HTML part as text. Quoted replies removed. */
  text: string;
}

export interface Address {
  name: string | null;
  email: string;
}

export const OBJECT_TYPE = 'gmail:message';

/** Caps, so one huge newsletter cannot hold a worker or bloat a lead. */
const MAX_BODY_CHARS = 60_000;
const MAX_MOTIVATION = 2_000;
const MAX_CUSTOM_FIELDS = 25;
const MAX_CUSTOM_VALUE = 1_000;
const MAX_MIME_DEPTH = 12;

// ─── Decoding ────────────────────────────────────────────────────────────────

export function decodeBase64Url(data: string | null | undefined): string {
  if (!data) return '';
  try {
    return Buffer.from(data, 'base64url').toString('utf8');
  } catch {
    return '';
  }
}

/** RFC 2047 encoded words (=?charset?B|Q?text?=) in a header value. UTF-8 and Latin-1; anything else is left as is. */
export function decodeEncodedWords(value: string): string {
  const decoded = value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (whole, charset: string, enc: string, text: string) => {
    const cs = charset.toLowerCase().split('*')[0];
    const encoding: BufferEncoding | null = cs === 'utf-8' || cs === 'utf8' || cs === 'us-ascii' ? 'utf8' : cs === 'iso-8859-1' || cs === 'latin1' ? 'latin1' : null;
    if (!encoding) return whole;
    try {
      if (enc.toUpperCase() === 'B') return Buffer.from(text, 'base64').toString(encoding);
      const bytes = text.replace(/_/g, ' ').replace(/=([0-9A-Fa-f]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      return Buffer.from(bytes, 'latin1').toString(encoding);
    } catch {
      return whole;
    }
  });
  // Whitespace between two adjacent encoded words is not part of the text.
  return decoded.replace(/\s+/g, ' ').trim();
}

const header = (part: GmailPart | null | undefined, name: string): string | null => {
  const h = (part?.headers ?? []).find((x) => (x?.name ?? '').toLowerCase() === name.toLowerCase());
  return typeof h?.value === 'string' ? decodeEncodedWords(h.value) : null;
};

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const EMAIL_IN_TEXT = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/;

export const isEmail = (s: string): boolean => s.length <= 254 && EMAIL.test(s);

/** The first address of a From / Reply-To value: `"Jane Doe" <jane@x.com>`, `jane@x.com` or `Jane <jane@x.com>, other@y.com`. */
export function parseAddress(value: string | null | undefined): Address | null {
  if (!value) return null;
  const angle = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>/.exec(value);
  if (angle) {
    const email = angle[2].trim().toLowerCase();
    if (!isEmail(email)) return null;
    const name = cleanName(angle[1] ?? '');
    return { name, email };
  }
  const bare = EMAIL_IN_TEXT.exec(value)?.[0]?.toLowerCase();
  return bare && isEmail(bare) ? { name: null, email: bare } : null;
}

function cleanName(raw: string): string | null {
  const name = raw.replace(/^["'\s]+|["'\s]+$/g, '').replace(/\s+/g, ' ').trim();
  if (!name || name.includes('@') || name.length > 120) return null;
  return name;
}

/** The text/plain and text/html bodies of a MIME tree. Attachments are never read. */
function bodies(root: GmailPart | null | undefined): { plain: string | null; html: string | null } {
  let plain: string | null = null;
  let html: string | null = null;
  const walk = (part: GmailPart | null | undefined, depth: number) => {
    if (!part || depth > MAX_MIME_DEPTH || (plain !== null && html !== null)) return;
    const mime = (part.mimeType ?? '').toLowerCase();
    const isAttachment = Boolean(part.filename) || Boolean(part.body?.attachmentId) || /attachment/i.test(header(part, 'Content-Disposition') ?? '');
    if (!isAttachment && part.body?.data) {
      if (mime === 'text/plain' && plain === null) plain = decodeBase64Url(part.body.data);
      else if (mime === 'text/html' && html === null) html = decodeBase64Url(part.body.data);
    }
    for (const child of part.parts ?? []) walk(child, depth + 1);
  };
  walk(root, 0);
  return { plain, html };
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

/** HTML as readable text: block elements become line breaks, table cells a separator, tags and entities removed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head|title)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section|article|blockquote)>/gi, '\n')
    .replace(/<\/t[dh]>/gi, '\t')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => safeChar(parseInt(dec, 10)))
    .replace(/&([a-z0-9#]+);/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m);
}

const safeChar = (code: number): string => (Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '');

/** Drops quoted replies ("> …", "On … wrote:") and the signature delimiter onwards, so a lead is the enquiry, not the thread. */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^On .{4,200}wrote:$/i.test(t) || /^-{2,}\s*Original Message\s*-{2,}$/i.test(t) || t === '-- ') break;
    if (t.startsWith('>')) continue;
    out.push(line.replace(/[ \t ]+$/g, ''));
  }
  return out
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function decodeMessage(m: GmailMessage): DecodedMessage | null {
  const id = typeof m.id === 'string' && m.id ? m.id : null;
  if (!id) return null;
  const { plain, html } = bodies(m.payload);
  const raw = plain?.trim() ? plain : html ? htmlToText(html) : (m.snippet ?? '');
  const ms = Number(m.internalDate);
  return {
    id,
    threadId: typeof m.threadId === 'string' ? m.threadId : null,
    subject: (header(m.payload, 'Subject') ?? '').slice(0, 500),
    from: parseAddress(header(m.payload, 'From')),
    replyTo: parseAddress(header(m.payload, 'Reply-To')),
    receivedAt: Number.isFinite(ms) && ms > 0 ? new Date(ms) : null,
    text: stripQuoted(raw.slice(0, MAX_BODY_CHARS)),
  };
}

// ─── Reading labelled lines ──────────────────────────────────────────────────

export type LeadKey =
  | 'fullName'
  | 'firstName'
  | 'lastName'
  | 'email'
  | 'phone'
  | 'location'
  | 'timeline'
  | 'motivation'
  | 'minBudget'
  | 'maxBudget'
  | 'budget'
  | 'bedrooms';

/** Label hints, matched on the lowercased label with everything but letters removed. Exact matches only: a sentence is never a label. */
const LABELS: [LeadKey, RegExp][] = [
  ['firstName', /^(first|given)name$|^fname$/],
  ['lastName', /^(last|family|sur)name$|^lname$|^surname$/],
  ['fullName', /^(your|full|contact|lead|client|customer|buyer|seller|sender|from|enquirer|inquirer)?name$|^nameandsurname$/],
  ['email', /^(your)?(e?mail|emailaddress|emailid|contactemail|buyeremail|leademail)$/],
  ['phone', /^(your)?(phone|phonenumber|phoneno|mobile|mobilenumber|mobileno|cell|cellphone|cellnumber|telephone|tel|contactnumber|contactno|whatsapp|buyerphone|leadphone)$/],
  ['location', /^(location|city|area|address|propertyaddress|property|listing|listingaddress|neighbou?rhood|region|locality|zip|zipcode|postcode|preferredlocation|desiredlocation)$/],
  ['timeline', /^(timeline|timeframe|movein|moveindate|movedate|whentobuy|purchasetimeline|buyingtimeline|howsoon)$/],
  ['motivation', /^(message|comments?|notes?|inquiry|enquiry|question|questions|details|requirements?|additionalinfo(rmation)?|leadmessage|buyermessage)$/],
  ['minBudget', /^(min|minimum)(budget|price)$|^budgetmin$|^pricemin$/],
  ['maxBudget', /^(max|maximum)(budget|price)$|^budgetmax$|^pricemax$/],
  ['budget', /^(budget|pricerange|budgetrange|price|listprice|listingprice)$/],
  ['bedrooms', /^(bedrooms?|beds?|bhk|noofbedrooms|numberofbedrooms)$/],
];

const labelKey = (label: string) => label.toLowerCase().replace(/[^a-z]/g, '');

export function leadKeyOf(label: string): LeadKey | null {
  const k = labelKey(label);
  if (!k || k.length > 40) return null;
  for (const [key, re] of LABELS) if (re.test(k)) return key;
  return null;
}

/**
 * `Label: value` lines (also `Label - value` and `Label<TAB>value`, the shape a
 * two-column HTML table becomes). A label is 1–5 words; the first value of a
 * label wins. Lines that read as prose are ignored.
 */
export function labelledLines(text: string): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length && out.length < 80; i++) {
    const line = lines[i].trim();
    if (!line || line.length > 1_200) continue;
    const m = /^([A-Za-z][A-Za-z0-9 ./&()'#-]{0,48}?)\s*(?::|\t+|\s+-\s+)\s*(.*)$/.exec(line);
    if (!m) continue;
    const label = m[1].trim();
    if (label.split(/\s+/).length > 5 || /^(https?|mailto|tel)$/i.test(label)) continue;
    let value = m[2].replace(/\t+/g, ' ').trim();
    // "Name:" on one line and the value on the next (common in HTML tables turned to text).
    if (!value && i + 1 < lines.length) {
      const next = lines[i + 1].trim();
      if (next && next.length <= 300 && !/:\s*$/.test(next)) {
        value = next;
        i++;
      }
    }
    if (!value) continue;
    const key = labelKey(label);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ label, value: value.slice(0, MAX_CUSTOM_VALUE) });
  }
  return out;
}

// ─── Values ──────────────────────────────────────────────────────────────────

/** An amount and its unit multiplier: "450k" → { n: 450, mult: 1000 }. */
function amount(s: string): { n: number; mult: number } | null {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|m|mm|mil|million|lakh|lac|l|cr|crore)?\b/i.exec(s);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const unit = (m[2] ?? '').toLowerCase();
  const mult =
    unit === 'k' || unit === 'thousand'
      ? 1e3
      : unit === 'm' || unit === 'mm' || unit === 'mil' || unit === 'million'
        ? 1e6
        : unit === 'lakh' || unit === 'lac' || unit === 'l'
          ? 1e5
          : unit === 'cr' || unit === 'crore'
            ? 1e7
            : 1;
  return { n, mult };
}

const money = (n: number): number | null => {
  const v = Math.round(n);
  return v > 0 && v < 1e12 ? v : null;
};

/** "$450,000" → 450000, "500k" → 500000, "1.2M" → 1200000, "₹85 lakh" → 8500000. Null when it is not an amount. */
export function parseMoney(s: string): number | null {
  const a = amount(s);
  return a ? money(a.n * a.mult) : null;
}

/** "$300k - $450k", "300 - 450k", "300,000 to 450,000", "under $500k", "$400k+" → min / max. */
export function parseBudgetRange(s: string): { min: number | null; max: number | null } {
  const parts = s.split(/\s*(?:\s-\s|-|–|—|\bto\b)\s*/i).filter((p) => /\d/.test(p));
  if (parts.length >= 2) {
    const a = amount(parts[0]);
    const b = amount(parts[1]);
    if (a && b) {
      // "300 - 450k": the second's unit applies to a bare first number.
      const lo = money(a.n * (a.mult === 1 && b.mult > 1 ? b.mult : a.mult));
      const hi = money(b.n * b.mult);
      if (lo !== null && hi !== null) return { min: Math.min(lo, hi), max: Math.max(lo, hi) };
    }
  }
  const one = parseMoney(s);
  if (one === null) return { min: null, max: null };
  if (/\b(under|below|max|maximum|up to|upto|less than)\b/i.test(s)) return { min: null, max: one };
  if (/\b(over|above|min|minimum|at least|from)\b|\+/i.test(s)) return { min: one, max: null };
  return { min: null, max: one };
}

export function parseBedrooms(s: string): number | null {
  const m = /\d{1,2}/.exec(s);
  if (!m) return null;
  const n = Number(m[0]);
  return n >= 0 && n <= 20 ? n : null;
}

/** A phone-looking value: 7–15 digits, optionally with +, spaces, dots, dashes and brackets. */
export function cleanPhone(s: string): string | null {
  const m = /\+?[\d(][\d\s().-]{5,22}\d/.exec(s);
  if (!m) return null;
  const digits = m[0].replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 ? m[0].trim() : null;
}

function cleanEmail(s: string): string | null {
  const m = EMAIL_IN_TEXT.exec(s.replace(/^mailto:/i, ''))?.[0]?.toLowerCase();
  return m && isEmail(m) ? m : null;
}

// ─── Who is not a lead ───────────────────────────────────────────────────────

const AUTOMATED_LOCAL =
  /^(no-?reply|do-?not-?reply|donotreply|noreply[-.+\w]*|notifications?|notify|mailer-daemon|postmaster|bounces?|alerts?|automated|auto-?confirm|system|daemon|news(letter)?|updates?|calendar-notification|drive-shares-noreply)$/i;

/** Lead portals and form services: their own address is the messenger, never the enquirer. */
const PORTAL_DOMAINS = [
  'zillow.com',
  'trulia.com',
  'realtor.com',
  'move.com',
  'homes.com',
  'redfin.com',
  'apartments.com',
  'rent.com',
  'opcity.com',
  'boston.com',
  'facebookmail.com',
  'google.com',
  'googlemail.com',
  'docs.google.com',
  'typeform.com',
  'jotform.com',
  'tally.so',
  'wufoo.com',
  'formstack.com',
  'squarespace.info',
  'wix.com',
  'wixforms.com',
  'hubspot.com',
  'mailchimp.com',
  'sendgrid.net',
  'amazonses.com',
  'magicbricks.com',
  '99acres.com',
  'housing.com',
  'nobroker.in',
  'squareyards.com',
  'commonfloor.com',
  'makaan.com',
];

export function isAutomated(email: string): boolean {
  const [local, domain = ''] = email.toLowerCase().split('@');
  if (AUTOMATED_LOCAL.test(local)) return true;
  return PORTAL_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// ─── One message → one record ────────────────────────────────────────────────

export interface ParsedLead {
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  location: string | null;
  timeline: string | null;
  motivation: string | null;
  minBudget: number | null;
  maxBudget: number | null;
  bedrooms: number | null;
  /** Where the email came from, for the setup preview. */
  emailFrom: 'body' | 'reply-to' | 'from' | null;
  extra: Record<string, string>;
}

/** The lead in one message. `mailbox` is the connected address: never a lead. */
export function parseLead(msg: DecodedMessage, mailbox: string | null): ParsedLead {
  const own = (mailbox ?? '').toLowerCase();
  const usable = (a: Address | null): a is Address => Boolean(a && a.email !== own && !isAutomated(a.email));

  const lead: ParsedLead = {
    firstName: null,
    lastName: null,
    email: null,
    phone: null,
    location: null,
    timeline: null,
    motivation: null,
    minBudget: null,
    maxBudget: null,
    bedrooms: null,
    emailFrom: null,
    extra: {},
  };
  let fullName: string | null = null;

  for (const { label, value } of labelledLines(msg.text)) {
    const key = leadKeyOf(label);
    switch (key) {
      case 'fullName':
        fullName ??= cleanName(value);
        continue;
      case 'firstName':
        lead.firstName ??= cleanName(value);
        continue;
      case 'lastName':
        lead.lastName ??= cleanName(value);
        continue;
      case 'email': {
        const e = cleanEmail(value);
        if (e && e !== own && !lead.email) {
          lead.email = e;
          lead.emailFrom = 'body';
          continue;
        }
        break;
      }
      case 'phone':
        if (!lead.phone) {
          const p = cleanPhone(value);
          if (p) {
            lead.phone = p;
            continue;
          }
        }
        break;
      case 'location':
        lead.location ??= value.slice(0, 255);
        continue;
      case 'timeline':
        lead.timeline ??= value.slice(0, 100);
        continue;
      case 'motivation':
        lead.motivation ??= value.slice(0, MAX_MOTIVATION);
        continue;
      case 'minBudget':
        lead.minBudget ??= parseMoney(value);
        continue;
      case 'maxBudget':
        lead.maxBudget ??= parseMoney(value);
        continue;
      case 'budget': {
        const r = parseBudgetRange(value);
        lead.minBudget ??= r.min;
        lead.maxBudget ??= r.max;
        continue;
      }
      case 'bedrooms':
        lead.bedrooms ??= parseBedrooms(value);
        continue;
      default:
        break;
    }
    if (Object.keys(lead.extra).length < MAX_CUSTOM_FIELDS) lead.extra[label.slice(0, 60)] = value;
  }

  // No email written in the body: the person who wrote (or the address replies go to).
  let header: Address | null = null;
  if (!lead.email) {
    header = usable(msg.replyTo) ? msg.replyTo : usable(msg.from) ? msg.from : null;
    if (header) {
      lead.email = header.email;
      lead.emailFrom = header === msg.replyTo ? 'reply-to' : 'from';
    }
  }
  // The name, when the body has none: from the address the lead was taken from, never a portal's display name.
  if (!fullName && !lead.firstName && !lead.lastName) {
    const named = header ?? [msg.replyTo, msg.from].find((a) => usable(a) && a.email === lead.email) ?? null;
    fullName = named?.name ?? null;
  }
  if (fullName && !lead.firstName && !lead.lastName) {
    const { firstName, lastName } = splitName(fullName);
    lead.firstName = firstName.slice(0, 100);
    lead.lastName = lastName?.slice(0, 100) ?? null;
  }

  // A personal email with no "Message:" line: the email itself is the enquiry.
  if (!lead.motivation) {
    const body = msg.text.replace(/\s+/g, ' ').trim();
    lead.motivation = [msg.subject, body].filter(Boolean).join(' — ').slice(0, MAX_MOTIVATION) || null;
  }
  return lead;
}

export function toImportedRecord(msg: DecodedMessage, mailbox: string | null): ImportedRecord {
  const lead = parseLead(msg, mailbox);
  const customFields: Record<string, string> = {};
  if (msg.subject) customFields['Email subject'] = msg.subject.slice(0, MAX_CUSTOM_VALUE);
  if (msg.from) customFields['Email from'] = (msg.from.name ? `${msg.from.name} <${msg.from.email}>` : msg.from.email).slice(0, MAX_CUSTOM_VALUE);
  if (msg.receivedAt) customFields['Email received'] = msg.receivedAt.toISOString();
  if (msg.threadId) {
    const who = mailbox ? `?authuser=${encodeURIComponent(mailbox)}` : '';
    customFields['Gmail link'] = `https://mail.google.com/mail/${who}#all/${encodeURIComponent(msg.threadId)}`;
  }
  for (const [k, v] of Object.entries(lead.extra)) if (!(k in customFields)) customFields[k] = v;

  return {
    objectType: OBJECT_TYPE,
    externalId: msg.id,
    firstName: lead.firstName,
    lastName: lead.lastName,
    email: lead.email,
    phone: lead.phone,
    location: lead.location,
    timeline: lead.timeline,
    motivation: lead.motivation,
    minBudget: lead.minBudget,
    maxBudget: lead.maxBudget,
    bedrooms: lead.bedrooms,
    customFields,
  };
}

// ─── Labels ──────────────────────────────────────────────────────────────────

/** System labels that make sense as a lead inbox; the rest (SPAM, TRASH, SENT, DRAFT, CHAT, UNREAD) never do. */
const SYSTEM_LABELS: Record<string, string> = {
  INBOX: 'Inbox',
  STARRED: 'Starred',
  IMPORTANT: 'Important',
  CATEGORY_PERSONAL: 'Primary',
  CATEGORY_UPDATES: 'Updates',
};

export interface UsableLabel {
  id: string;
  name: string;
  system: boolean;
}

/** Labels the owner can pick: Inbox and a few system ones first, then their own labels A–Z. */
export function usableLabels(labels: GmailLabel[]): UsableLabel[] {
  const system: UsableLabel[] = [];
  const user: UsableLabel[] = [];
  for (const l of labels) {
    const id = typeof l?.id === 'string' ? l.id : '';
    if (!id) continue;
    if ((l.type ?? '').toLowerCase() === 'system') {
      if (SYSTEM_LABELS[id]) system.push({ id, name: SYSTEM_LABELS[id], system: true });
      continue;
    }
    const name = typeof l.name === 'string' && l.name.trim() ? l.name.trim() : id;
    user.push({ id, name, system: false });
  }
  const order = Object.keys(SYSTEM_LABELS);
  system.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  user.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return [...system, ...user];
}
