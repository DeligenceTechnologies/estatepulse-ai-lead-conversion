import type { ImportedRecord } from '../adapter.interface';
import { splitName } from '../airtable/airtable.mapping';
import { textNumber } from '../typeform/typeform.mapping';

/**
 * Pure Google Forms logic: which lead field a question can fill, how an answer
 * reads as text, and how one response becomes an ImportedRecord. No HTTP here.
 *
 * Forms API v1 shapes (forms.get, forms.responses.list):
 *  - A form is a flat list of items. Only `questionItem` (one question) and
 *    `questionGroupItem` (a grid: one question per row) carry answers; page
 *    breaks, text, images and videos never do.
 *  - A response's `answers` is keyed by the Forms API `questionId`, which is
 *    stable: renaming a question keeps its id, so a mapping survives a rename.
 *  - Every answer is text (`textAnswers.answers[].value`), whatever the type:
 *    a date is "2026-12-01", a time "13:30:00", a scale "4", a checkbox one
 *    value per ticked option. File uploads answer with Drive file ids instead.
 *  - When the form collects emails (Settings → Responses → Collect email
 *    addresses), Google puts it on `response.respondentEmail`, not in the
 *    answers. It is offered here as the pseudo-question `respondent:email`.
 */

export interface GoogleFormOption {
  value?: string | null;
  isOther?: boolean | null;
}

export interface GoogleFormQuestion {
  questionId?: string | null;
  required?: boolean | null;
  textQuestion?: { paragraph?: boolean | null } | null;
  choiceQuestion?: { type?: string | null; options?: GoogleFormOption[] | null } | null;
  scaleQuestion?: Record<string, unknown> | null;
  ratingQuestion?: Record<string, unknown> | null;
  dateQuestion?: Record<string, unknown> | null;
  timeQuestion?: Record<string, unknown> | null;
  fileUploadQuestion?: Record<string, unknown> | null;
  rowQuestion?: { title?: string | null } | null;
}

export interface GoogleFormItem {
  itemId?: string | null;
  title?: string | null;
  questionItem?: { question?: GoogleFormQuestion | null } | null;
  questionGroupItem?: { questions?: GoogleFormQuestion[] | null } | null;
}

export interface GoogleFormDefinition {
  formId?: string | null;
  info?: { title?: string | null; documentTitle?: string | null } | null;
  settings?: { emailCollectionType?: string | null; quizSettings?: { isQuiz?: boolean | null } | null } | null;
  items?: GoogleFormItem[] | null;
  revisionId?: string | null;
  responderUri?: string | null;
}

export interface GoogleFormAnswer {
  questionId?: string | null;
  textAnswers?: { answers?: { value?: string | null }[] | null } | null;
  fileUploadAnswers?: { answers?: { fileId?: string | null; fileName?: string | null }[] | null } | null;
}

export interface GoogleFormResponse {
  responseId?: string | null;
  createTime?: string | null;
  lastSubmittedTime?: string | null;
  respondentEmail?: string | null;
  totalScore?: number | null;
  answers?: Record<string, GoogleFormAnswer> | null;
}

/** One answerable thing on the form, as the setup screen and the mapping see it. */
export interface FormsQuestion {
  /** The Forms API `questionId`, or `respondent:email` for the email Google collects. */
  id: string;
  type: QuestionType;
  title: string;
}

export type QuestionType =
  | 'TEXT'
  | 'PARAGRAPH'
  | 'MULTIPLE_CHOICE'
  | 'CHECKBOX'
  | 'DROP_DOWN'
  | 'SCALE'
  | 'RATING'
  | 'DATE'
  | 'TIME'
  | 'FILE_UPLOAD'
  | 'GRID_ROW'
  | 'RESPONDENT_EMAIL';

/** Lead fields a Google Forms question may fill. `fullName` is split into first and last. */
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
/** Lead field -> Forms API questionId (or `respondent:email`). Ids survive a question being renamed. */
export type FieldMap = Partial<Record<MappableField, string>>;

export const RESPONDENT_EMAIL = 'respondent:email';

const NUMERIC: ReadonlySet<MappableField> = new Set(['minBudget', 'maxBudget', 'bedrooms']);
const CHOICE: ReadonlySet<QuestionType> = new Set(['MULTIPLE_CHOICE', 'DROP_DOWN', 'CHECKBOX', 'SCALE', 'RATING']);
/** Answers that are not useful on a lead: Drive file ids. */
const NOT_KEPT: ReadonlySet<QuestionType> = new Set(['FILE_UPLOAD']);

/** Whether a question of this type may fill this lead field. */
export function compatible(type: QuestionType, target: MappableField): boolean {
  if (NOT_KEPT.has(type)) return false;
  if (type === 'RESPONDENT_EMAIL') return target === 'email';
  if (target === 'email' || target === 'phone' || target === 'fullName' || target === 'firstName' || target === 'lastName') return type === 'TEXT';
  if (NUMERIC.has(target)) return type === 'TEXT' || type === 'MULTIPLE_CHOICE' || type === 'DROP_DOWN' || type === 'SCALE' || type === 'RATING';
  if (target === 'timeline') return type === 'TEXT' || type === 'PARAGRAPH' || type === 'DATE' || CHOICE.has(type);
  if (target === 'motivation') return type === 'TEXT' || type === 'PARAGRAPH' || CHOICE.has(type) || type === 'GRID_ROW';
  // location
  return type === 'TEXT' || type === 'PARAGRAPH' || CHOICE.has(type);
}

function questionType(q: GoogleFormQuestion): QuestionType {
  if (q.choiceQuestion) {
    const t = (q.choiceQuestion.type ?? '').toUpperCase();
    if (t === 'CHECKBOX') return 'CHECKBOX';
    if (t === 'DROP_DOWN') return 'DROP_DOWN';
    return 'MULTIPLE_CHOICE';
  }
  if (q.fileUploadQuestion) return 'FILE_UPLOAD';
  if (q.scaleQuestion) return 'SCALE';
  if (q.ratingQuestion) return 'RATING';
  if (q.dateQuestion) return 'DATE';
  if (q.timeQuestion) return 'TIME';
  if (q.textQuestion?.paragraph) return 'PARAGRAPH';
  return 'TEXT';
}

const clean = (s: unknown): string => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');

/** Whether the form asks Google to collect the respondent's email. */
export function collectsEmail(form: GoogleFormDefinition): boolean {
  const t = (form.settings?.emailCollectionType ?? '').toUpperCase();
  return t === 'VERIFIED' || t === 'RESPONDER_INPUT';
}

export const formTitle = (form: GoogleFormDefinition): string => clean(form.info?.title) || clean(form.info?.documentTitle) || 'Untitled form';

/**
 * The form's answerable questions in form order. A grid's rows become one
 * question each, titled "Grid · Row". The collected respondent email comes
 * first when the form collects it.
 */
export function flattenForm(form: GoogleFormDefinition): FormsQuestion[] {
  const out: FormsQuestion[] = [];
  const seen = new Set<string>();
  if (collectsEmail(form)) out.push({ id: RESPONDENT_EMAIL, type: 'RESPONDENT_EMAIL', title: 'Email address (collected by Google Forms)' });

  for (const item of Array.isArray(form.items) ? form.items : []) {
    if (!item) continue;
    const title = clean(item.title);
    const single = item.questionItem?.question;
    if (single) {
      const id = clean(single.questionId);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const type = questionType(single);
      out.push({ id, type, title: title || type.toLowerCase().replace(/_/g, ' ') });
      continue;
    }
    for (const row of item.questionGroupItem?.questions ?? []) {
      const id = clean(row?.questionId);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, type: 'GRID_ROW', title: [title || 'Grid', clean(row?.rowQuestion?.title) || 'Row'].join(' · ') });
    }
  }
  return out;
}

/** Field-title hints, matched on the lowercased title with spaces and punctuation removed. */
const HINTS: Record<MappableField, RegExp> = {
  fullName: /^(your)?(full)?name$|^(contact|lead|client|customer)name$|^whatsyourname$|^whatisyourname$|^name(andsurname)?$/,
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
  (title.split(' · ').pop() ?? title)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/** A first guess at the field map from question titles and types; the owner can change it. */
export function suggestFieldMap(questions: readonly FormsQuestion[]): FieldMap {
  const map: FieldMap = {};
  const used = new Set<string>();
  const take = (target: MappableField, q: FormsQuestion | undefined) => {
    if (!q) return;
    map[target] = q.id;
    used.add(q.id);
  };

  // A typed-in email question wins; the email Google collects is the fallback.
  const order: MappableField[] = ['email', 'phone', 'firstName', 'lastName', 'fullName', 'minBudget', 'maxBudget', 'bedrooms', 'location', 'timeline', 'motivation'];
  for (const target of order) {
    take(target, questions.find((q) => !used.has(q.id) && q.type !== 'RESPONDENT_EMAIL' && compatible(q.type, target) && HINTS[target].test(squash(q.title))));
  }
  if (!map.email) take('email', questions.find((q) => q.type === 'RESPONDENT_EMAIL'));
  if (map.firstName && map.fullName) delete map.fullName;
  return map;
}

/** One answer as text: values joined (a checkbox ticks several), or a file count. Null when unanswered. */
export function answerText(answer: GoogleFormAnswer | undefined): string | null {
  if (!answer) return null;
  const values = (answer.textAnswers?.answers ?? [])
    .map((a) => clean(a?.value))
    .filter((v) => v.length > 0);
  if (values.length) return values.join(', ');
  const files = (answer.fileUploadAnswers?.answers ?? []).filter((a) => a && (a.fileId || a.fileName)).length;
  return files ? `${files} file${files === 1 ? '' : 's'} uploaded` : null;
}

/**
 * Whether a response has the text Google says it has. A respondent that only
 * left optional questions blank still sent the form, so an empty answers map
 * is not filtered here: the importer skips a record without email or phone.
 */
export const isUsableResponse = (r: GoogleFormResponse | null | undefined): r is GoogleFormResponse =>
  Boolean(r && typeof r.responseId === 'string' && r.responseId.trim());

const MAX_CUSTOM_FIELDS = 30;
const MAX_CUSTOM_VALUE = 1_000;

/**
 * One Google Forms response as lead fields. Answers to unmapped questions are
 * kept on the lead as custom fields, labelled with the question's title.
 */
export function toImportedRecord(response: GoogleFormResponse, formId: string, questions: readonly FormsQuestion[], map: FieldMap): ImportedRecord {
  const answers = response.answers && typeof response.answers === 'object' ? response.answers : {};

  const textFor = (id: string): string | null => {
    if (id === RESPONDENT_EMAIL) return clean(response.respondentEmail) || null;
    return answerText(answers[id]);
  };
  const text = (target: MappableField) => (map[target] ? textFor(map[target]!) : null);
  const number = (target: MappableField) => (map[target] ? textNumber(textFor(map[target]!)) : null);

  let firstName = text('firstName');
  let lastName = text('lastName');
  const full = text('fullName');
  if (!firstName && full) {
    const split = splitName(full);
    firstName = split.firstName;
    lastName = lastName ?? split.lastName;
  }

  const mapped = new Set(Object.values(map));
  const customFields: Record<string, string> = {};
  for (const q of questions) {
    if (mapped.has(q.id) || NOT_KEPT.has(q.type) || Object.keys(customFields).length >= MAX_CUSTOM_FIELDS) continue;
    const value = textFor(q.id);
    if (!value) continue;
    let key = q.title.slice(0, 100);
    // Two questions with the same title must not overwrite each other.
    for (let n = 2; key in customFields; n++) key = `${q.title.slice(0, 95)} (${n})`;
    customFields[key] = value.slice(0, MAX_CUSTOM_VALUE);
  }
  if (typeof response.totalScore === 'number' && Number.isFinite(response.totalScore)) customFields['Google Forms score'] = String(response.totalScore);
  // The original submission time: it is what "submitted at" means; an edit only moves lastSubmittedTime.
  const submittedAt = response.createTime ?? response.lastSubmittedTime;
  if (submittedAt) customFields['Google Forms submitted at'] = submittedAt;

  const bedrooms = number('bedrooms');
  return {
    objectType: `google-forms:${formId}`,
    externalId: String(response.responseId),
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
