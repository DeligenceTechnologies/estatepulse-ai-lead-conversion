import type { ImportedRecord } from '../adapter.interface';
import { splitName } from '../airtable/airtable.mapping';
import { textNumber } from '../typeform/typeform.mapping';

/**
 * Pure Jotform logic: which lead field a question can fill, how an answer
 * reads as text, and how one submission becomes an ImportedRecord. No HTTP here.
 *
 * Jotform API shapes (api.jotform.com/docs):
 *  - GET /form/{id}/questions -> `content` is an object keyed by question id
 *    ("qid", a small integer as a string). Each question has `type`
 *    (`control_textbox`, `control_email`, `control_fullname`…), `text` (the
 *    label, sometimes with HTML), `name` (a slug) and `order`.
 *  - GET /form/{id}/submissions -> each submission's `answers` is keyed by the
 *    same qid. `answer` is a string, an array (checkboxes, uploads) or an
 *    object (full name {first,last}, address {city,…}, phone {full} or
 *    {area,phone}); `prettyFormat` is Jotform's own text of it, with <br> in
 *    addresses. Layout blocks (headings, page breaks, buttons) never answer.
 *
 * The qid is stable: renaming a question keeps its id, so a mapping survives it.
 */

export interface JotformQuestionDef {
  qid?: string | number;
  type?: string;
  text?: string | null;
  name?: string | null;
  order?: string | number;
  hidden?: string | null;
}

export interface JotformAnswer {
  name?: string;
  type?: string;
  text?: string;
  answer?: unknown;
  prettyFormat?: unknown;
}

export interface JotformSubmission {
  id?: string;
  form_id?: string;
  created_at?: string | null;
  updated_at?: string | null;
  status?: string | null;
  answers?: Record<string, JotformAnswer> | null;
}

export interface JotformQuestion {
  /** The Jotform question id ("qid"). */
  id: string;
  type: string;
  title: string;
}

export const MAPPABLE = [
  'fullName',
  'firstName',
  'lastName',
  'email',
  'phone',
  'location',
  'timeline',
  'motivation',
  'minBudget',
  'maxBudget',
  'bedrooms',
] as const;
export type MappableField = (typeof MAPPABLE)[number];
/** Lead field -> Jotform qid. */
export type FieldMap = Partial<Record<MappableField, string>>;

const NUMERIC: ReadonlySet<MappableField> = new Set(['minBudget', 'maxBudget', 'bedrooms']);

/** Layout and controls that never carry an answer a person gave. */
const NO_ANSWER = new Set([
  'control_head',
  'control_text',
  'control_button',
  'control_pagebreak',
  'control_collapse',
  'control_divider',
  'control_separator',
  'control_image',
  'control_captcha',
  'control_clear',
]);
/** Answers that are not useful on a lead: file links, signatures, payment receipts. */
const NOT_KEPT_EXACT = new Set(['control_fileupload', 'control_signature', 'control_payment', 'control_paymentmethods']);
const PAYMENT = /^control_(stripe|paypal|square|authnet|braintree|mollie|payu|sofort|worldpay|bluepay|cardconnect|chargify|clickbank|echeck|eway|firstdata|gocardless|moneris|onebip|pagseguro|payjunction|paysafe|paystack|payfast|skrill|2co|wepay|iyzico|sensepass|bluesnap|purchaseorder)/;
const notKept = (type: string) => NOT_KEPT_EXACT.has(type) || PAYMENT.test(type);

const TEXT = new Set(['control_textbox', 'control_textarea', 'control_autocomp', 'control_inline']);
const CHOICE = new Set(['control_dropdown', 'control_radio', 'control_checkbox', 'control_scale', 'control_rating', 'control_slider', 'control_spinner', 'control_yesno']);
const NUMBERISH = new Set(['control_number', 'control_spinner', 'control_slider', 'control_scale', 'control_textbox', 'control_dropdown', 'control_radio']);

/** Whether a question of this Jotform type may fill this lead field. */
export function compatible(type: string, target: MappableField): boolean {
  if (NO_ANSWER.has(type) || notKept(type)) return false;
  if (target === 'email') return type === 'control_email' || type === 'control_textbox';
  // A number field has already lost the leading "+" and any leading zero.
  if (target === 'phone') return type === 'control_phone' || type === 'control_textbox';
  if (target === 'fullName') return type === 'control_fullname' || type === 'control_textbox';
  if (target === 'firstName' || target === 'lastName') return type === 'control_textbox' || type === 'control_fullname';
  if (NUMERIC.has(target)) return NUMBERISH.has(type);
  if (target === 'timeline') return TEXT.has(type) || CHOICE.has(type) || type === 'control_datetime' || type === 'control_appointment';
  if (target === 'location') return TEXT.has(type) || CHOICE.has(type) || type === 'control_address';
  return TEXT.has(type) || CHOICE.has(type) || type === 'control_matrix' || type === 'control_widget';
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };

/** Jotform labels and pretty answers carry HTML: `<br>` becomes ", ", other tags go, common entities are decoded. */
export function plain(value: string): string {
  return value
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/\s*,\s*(,\s*)+/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,]+|[\s,]+$/g, '')
    .trim();
}

/** The form's answerable questions in form order. */
export function questionsOf(content: Record<string, JotformQuestionDef> | JotformQuestionDef[] | null | undefined): JotformQuestion[] {
  const list = Array.isArray(content) ? content : Object.values(content ?? {});
  return list
    .filter((q): q is JotformQuestionDef & { type: string } => Boolean(q && typeof q.type === 'string' && (typeof q.qid === 'string' || typeof q.qid === 'number')))
    .filter((q) => !NO_ANSWER.has(q.type))
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0))
    .map((q) => {
      const title = plain(String(q.text ?? '')) || plain(String(q.name ?? '')) || q.type.replace(/^control_/, '').replace(/_/g, ' ');
      return { id: String(q.qid), type: q.type, title: q.hidden === 'Yes' ? `${title} (hidden field)` : title };
    });
}

/** Field-title hints, matched on the lowercased title with spaces and punctuation removed. */
const HINTS: Record<MappableField, RegExp> = {
  fullName: /^(your)?(full)?name$|^(contact|lead|client|customer)name$|^whatsyourname$|^whatisyourname$/,
  firstName: /(first|given)name$|^fname$|^first$/,
  lastName: /(last|family|sur)name$|^lname$|^last$/,
  email: /e?mail/,
  phone: /phone|mobile|cell|whatsapp|contactnumber|contactno|telephone/,
  location: /^(preferred)?(location|city|area|address|neighbou?rhood|region|locality)$|wheredoyouwant|whichareas?|preferredlocation/,
  timeline: /timeline|timeframe|movein|whendoyou(want|plan)|howsoon|whentobuy|purchasetime/,
  motivation: /^(notes?|message|comments?|motivation|requirements?|anythingelse|additionalinfo(rmation)?)$/,
  minBudget: /^(min|minimum)(budget|price)|budgetmin/,
  maxBudget: /^(max|maximum)(budget|price)|budgetmax|^(your)?budget$|^budget(range)?$|whatsyourbudget|whatisyourbudget/,
  bedrooms: /bed(room)?s?|bhk/,
};

const squash = (title: string) =>
  title
    .replace(/\(hidden field\)$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** A first guess at the field map from question types and titles; the owner can change it. */
export function suggestFieldMap(questions: readonly JotformQuestion[]): FieldMap {
  const map: FieldMap = {};
  const used = new Set<string>();
  const take = (target: MappableField, q: JotformQuestion | undefined) => {
    if (!q) return;
    map[target] = q.id;
    used.add(q.id);
  };

  // Dedicated blocks are certain matches; take them before guessing from titles.
  take('email', questions.find((q) => q.type === 'control_email'));
  take('phone', questions.find((q) => q.type === 'control_phone'));
  take('fullName', questions.find((q) => q.type === 'control_fullname'));
  take('location', questions.find((q) => q.type === 'control_address'));

  const order: MappableField[] = ['email', 'phone', 'firstName', 'lastName', 'fullName', 'minBudget', 'maxBudget', 'bedrooms', 'location', 'timeline', 'motivation'];
  for (const target of order) {
    if (map[target]) continue;
    take(target, questions.find((q) => !used.has(q.id) && compatible(q.type, target) && HINTS[target].test(squash(q.title))));
  }
  if (map.firstName && map.fullName) delete map.fullName;
  return map;
}

/** Any raw answer as text: arrays and objects joined, empty parts dropped. */
function rawText(value: unknown, depth = 0): string | null {
  if (value === null || value === undefined || depth > 3) return null;
  if (typeof value === 'string') return plain(value) || null;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value)) {
    const parts = value.map((v) => rawText(v, depth + 1)).filter((v): v is string => Boolean(v));
    return parts.length ? parts.join(', ') : null;
  }
  if (typeof value === 'object') {
    const parts = Object.values(value as Record<string, unknown>)
      .map((v) => rawText(v, depth + 1))
      .filter((v): v is string => Boolean(v));
    return parts.length ? parts.join(' ') : null;
  }
  return null;
}

/** One answer as text: Jotform's own pretty text when it has one, else the raw answer. */
export function answerText(answer: JotformAnswer | undefined): string | null {
  if (!answer) return null;
  if (answer.type === 'control_phone' && answer.answer && typeof answer.answer === 'object') {
    // `full` keeps the country code ("+91 98765 43210"); prettyFormat may not.
    const full = (answer.answer as { full?: unknown }).full;
    if (typeof full === 'string' && full.trim()) return full.trim();
  }
  if (answer.type === 'control_address' && answer.answer && typeof answer.answer === 'object' && !Array.isArray(answer.answer)) {
    // prettyFormat labels every line ("City: Noida"); the parts read better as "12 MG Rd, Noida, UP".
    const a = answer.answer as Record<string, unknown>;
    const parts = ['addr_line1', 'addr_line2', 'city', 'state', 'postal', 'country']
      .map((k) => (typeof a[k] === 'string' ? plain(a[k] as string) : ''))
      .filter(Boolean);
    if (parts.length) return parts.join(', ');
  }
  if (typeof answer.prettyFormat === 'string') {
    const pretty = plain(answer.prettyFormat);
    if (pretty) return pretty;
  }
  return rawText(answer.answer);
}

/** A full-name block's parts, when the answer is one. */
function nameParts(answer: JotformAnswer | undefined): { first: string | null; last: string | null } | null {
  const a = answer?.answer;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const o = a as { first?: unknown; middle?: unknown; last?: unknown };
  const first = typeof o.first === 'string' ? o.first.trim() : '';
  const middle = typeof o.middle === 'string' ? o.middle.trim() : '';
  const last = typeof o.last === 'string' ? o.last.trim() : '';
  if (!first && !last) return null;
  return { first: [first, middle].filter(Boolean).join(' ') || null, last: last || null };
}

/**
 * Jotform statuses that are real, submitted entries: ACTIVE, and OVERQUOTA (over the plan's
 * submission limit, still a real person). DELETED (trash) and anything unknown are skipped.
 */
const IMPORTABLE_STATUS = new Set(['ACTIVE', 'OVERQUOTA']);
export const isImportable = (s: JotformSubmission | null | undefined): s is JotformSubmission & { id: string } =>
  Boolean(s && typeof s.id === 'string' && s.id && (!s.status || IMPORTABLE_STATUS.has(String(s.status).toUpperCase())));

const MAX_CUSTOM_FIELDS = 30;
const MAX_CUSTOM_VALUE = 1_000;

/**
 * One Jotform submission as lead fields. Answers to unmapped questions are
 * kept on the lead as custom fields, labelled with the question's title.
 */
export function toImportedRecord(submission: JotformSubmission & { id: string }, formId: string, questions: readonly JotformQuestion[], map: FieldMap): ImportedRecord {
  const answers = submission.answers && typeof submission.answers === 'object' ? submission.answers : {};
  const typeOf = new Map(questions.map((q) => [q.id, q.type]));
  const text = (target: MappableField) => (map[target] ? answerText(answers[map[target]!]) : null);
  const number = (target: MappableField) => (map[target] ? textNumber(answerText(answers[map[target]!])) : null);

  // A full-name block can fill first and last directly; mapped to firstName/lastName it gives just that part.
  const partsFor = (target: MappableField) => (map[target] && typeOf.get(map[target]!) === 'control_fullname' ? nameParts(answers[map[target]!]) : null);
  const firstParts = partsFor('firstName');
  const lastParts = partsFor('lastName');
  let firstName = firstParts ? firstParts.first : text('firstName');
  let lastName = lastParts ? lastParts.last : text('lastName');

  if (!firstName && map.fullName) {
    const parts = partsFor('fullName');
    if (parts) {
      firstName = parts.first;
      lastName = lastName ?? parts.last;
    } else {
      const full = text('fullName');
      if (full) {
        const split = splitName(full);
        firstName = split.firstName;
        lastName = lastName ?? split.lastName;
      }
    }
  }

  const mapped = new Set(Object.values(map));
  const customFields: Record<string, string> = {};
  for (const q of questions) {
    if (mapped.has(q.id) || notKept(q.type) || Object.keys(customFields).length >= MAX_CUSTOM_FIELDS) continue;
    const value = answerText(answers[q.id]);
    if (!value) continue;
    let key = q.title.slice(0, 100);
    for (let n = 2; key in customFields; n++) key = `${q.title.slice(0, 95)} (${n})`;
    customFields[key] = value.slice(0, MAX_CUSTOM_VALUE);
  }
  if (submission.created_at) customFields['Jotform submitted at'] = submission.created_at;

  const bedrooms = number('bedrooms');
  return {
    objectType: `jotform:${formId}`,
    externalId: submission.id,
    firstName,
    lastName,
    email: text('email'),
    phone: text('phone'),
    location: text('location'),
    timeline: text('timeline'),
    motivation: text('motivation'),
    minBudget: number('minBudget'),
    maxBudget: number('maxBudget'),
    bedrooms: bedrooms === null ? null : Math.round(bedrooms),
    customFields,
  };
}
