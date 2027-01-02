import type { ApproveResult, ColumnMapping, RejectResult } from './fileImportApi';
import { startLabel } from './outreachApi';

/**
 * The mapping screen offers ONE choice per column; the API takes a list of
 * (column, field) pairs, where a single column can fill two fields (a full name
 * split into first + last, a budget range into min + max). These helpers are
 * the translation, plus the owner-facing wording for codes the API returns.
 * Used by CSV / Excel import and Import Review.
 */

export type ColumnChoice =
  | ''
  | 'full_name'
  | 'first_name'
  | 'last_name'
  | 'phone'
  | 'email'
  | 'timezone'
  | 'location'
  | 'budget_range'
  | 'min_budget'
  | 'max_budget'
  | 'bedrooms'
  | 'motivation'
  | '__custom__';

export const CHOICES: { value: ColumnChoice; label: string }[] = [
  { value: '', label: 'Don’t import' },
  { value: 'full_name', label: 'Full name (split into first + last)' },
  { value: 'first_name', label: 'First name' },
  { value: 'last_name', label: 'Last name' },
  { value: 'phone', label: 'Phone' },
  { value: 'email', label: 'Email' },
  { value: 'timezone', label: 'Time zone (e.g. America/Vancouver or “Pacific”)' },
  { value: 'location', label: 'Location' },
  { value: 'budget_range', label: 'Budget (range → min + max)' },
  { value: 'min_budget', label: 'Budget minimum' },
  { value: 'max_budget', label: 'Budget maximum' },
  { value: 'bedrooms', label: 'Bedrooms' },
  { value: 'motivation', label: 'Notes / motivation' },
  { value: '__custom__', label: 'Keep as an extra field' },
];

/** API pairs -> one choice per column. */
export function choicesFromColumns(columns: ColumnMapping[]): Record<string, ColumnChoice> {
  const byKey = new Map<string, Set<string>>();
  for (const c of columns) byKey.set(c.fieldKey, (byKey.get(c.fieldKey) ?? new Set()).add(c.target));
  const out: Record<string, ColumnChoice> = {};
  for (const [key, targets] of byKey) {
    if (targets.has('min_budget') && targets.has('max_budget')) out[key] = 'budget_range';
    else out[key] = [...targets][0] as ColumnChoice;
  }
  return out;
}

/** One choice per column -> API pairs. */
export function columnsFromChoices(choices: Record<string, ColumnChoice>): ColumnMapping[] {
  const out: ColumnMapping[] = [];
  for (const [fieldKey, choice] of Object.entries(choices)) {
    if (!choice) continue;
    if (choice === 'budget_range') {
      out.push({ fieldKey, target: 'min_budget' }, { fieldKey, target: 'max_budget' });
    } else {
      out.push({ fieldKey, target: choice });
    }
  }
  return out;
}

export const FIELD_LABEL: Record<string, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  phone: 'Phone',
  email: 'Email',
  location: 'Location',
  min_budget: 'Budget min',
  max_budget: 'Budget max',
  bedrooms: 'Bedrooms',
  motivation: 'Notes',
  custom_fields: 'Extra fields',
};

/** Why one row is skipped, as a short label for that row. */
export const ISSUE_TEXT: Record<string, string> = {
  NO_NAME: 'No name',
  NO_CONTACT: 'No phone or email we can use',
  PHONE_NO_COUNTRY_CODE: 'Phone has no country code, and no email',
  DUPLICATE_IN_FILE: 'Same as an earlier row in this file',
};

/** Why rows are skipped, as a count: "2 have no name". */
const SKIP_TEXT: Record<string, [one: string, many: string]> = {
  NO_NAME: ['has no name', 'have no name'],
  NO_CONTACT: ['has no phone or email we can use', 'have no phone or email we can use'],
  PHONE_NO_COUNTRY_CODE: [
    'has a phone with no country code and no email (add the code, like +1, and upload again)',
    'have a phone with no country code and no email (add the code, like +1, and upload again)',
  ],
  DUPLICATE_IN_FILE: ['is the same as an earlier row in this file', 'are the same as an earlier row in this file'],
};

/** A run's skipped-row counts, one line each: ["2 have no name", "1 has no phone or email we can use"]. */
export function skipLines(skipped: Partial<Record<string, number>> | undefined): string[] {
  return Object.entries(skipped ?? {})
    .filter((e): e is [string, number] => (e[1] ?? 0) > 0)
    .map(([code, n]) => {
      const text = SKIP_TEXT[code];
      return text ? `${n} ${n === 1 ? text[0] : text[1]}` : `${n}: ${(ISSUE_TEXT[code] ?? code).toLowerCase()}`;
    });
}

const HOLD_TEXT: Record<string, string> = {
  DO_NOT_CONTACT: 'do-not-contact',
  NO_DIALABLE_PHONE: 'no phone that can be dialed',
  STATUS_CHANGED: 'status changed meanwhile',
  HUMAN_TAKEOVER: 'handled by a person',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The answers of one approval sent in several requests (the API takes 500 rows at a time), as one. */
export function mergeApprovals(rs: ApproveResult[]): ApproveResult {
  const sum = (f: (r: ApproveResult) => number | undefined) => rs.reduce((n, r) => n + (f(r) ?? 0), 0);
  // A request whose leads were all held has no launch: the first one that has it stands for all.
  const launch = rs.find((r) => r.outreach)?.outreach;
  return {
    approved: sum((r) => r.approved),
    released: sum((r) => r.released),
    held: rs.flatMap((r) => r.held),
    skipped: rs.flatMap((r) => r.skipped),
    ...(rs.some((r) => r.saved !== undefined) ? { saved: sum((r) => r.saved) } : {}),
    ...(launch ? { outreach: { ...launch, queued: sum((r) => r.outreach?.queued) } } : {}),
  };
}

export function approveMessage(r: ApproveResult): string {
  if (r.approved === 0) return 'Nothing approved — those rows were already decided.';
  const parts = [`Approved ${plural(r.approved, 'lead')}.`];
  if (r.saved !== undefined) {
    if (r.saved > 0) parts.push(`${plural(r.saved, 'lead is', 'leads are')} in Leads → Saved only. Nobody is called or texted until you start them.`);
    if (r.skipped.length > 0) parts.push(`${plural(r.skipped.length, 'row was', 'rows were')} already decided.`);
    return parts.join(' ');
  }
  if (r.released > 0) parts.push(`${plural(r.released, 'lead is', 'leads are')} now eligible for your outreach strategy.`);
  if (r.outreach && r.outreach.queued > 0) {
    parts.push(
      r.outreach.mode === 'now'
        ? `${plural(r.outreach.queued, 'lead is', 'leads are')} queued to call now, paced by your call limits.`
        : `${plural(r.outreach.queued, 'lead is', 'leads are')} scheduled for ${startLabel(r.outreach.startAt, r.outreach.timeZone)}.`,
    );
  }
  if (r.held.length > 0) {
    const counts = new Map<string, number>();
    for (const h of r.held) counts.set(h.reason, (counts.get(h.reason) ?? 0) + 1);
    const why = [...counts].map(([reason, n]) => `${n} ${HOLD_TEXT[reason] ?? reason.toLowerCase()}`).join(', ');
    parts.push(`${plural(r.held.length, 'stays', 'stay')} paused (${why}).`);
  }
  if (r.skipped.length > 0) parts.push(`${plural(r.skipped.length, 'row was', 'rows were')} already decided.`);
  return parts.join(' ');
}

export function rejectMessage(r: RejectResult): string {
  if (r.rejected === 0) return 'Nothing rejected — those rows were already decided.';
  return `Rejected ${plural(r.rejected, 'lead')}: closed, and never contacted.${
    r.skipped.length ? ` ${plural(r.skipped.length, 'row was', 'rows were')} already decided.` : ''
  }`;
}

/** A run's skipped-row counts as one line. */
export function skippedLine(skipped: Record<string, number> | undefined): string {
  return skipLines(skipped).join('; ');
}
