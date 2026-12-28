import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { MatchLead, PossibleMatch, PreviewLead } from '../../utils/fileImportApi';

export interface PreviewRow {
  rowNumber: number;
  issue: string | null;
  lead: PreviewLead | null;
  reviewReasons: string[];
  /** Its phone or email is already a lead's: importing adds to that lead instead of making a new one. */
  alreadyLead?: boolean;
  /** The earlier row with the same phone or email: this row is added to the lead that row makes. */
  sameAsRow?: number | null;
  /** The lead it is already, with what importing changes on it. */
  match?: MatchLead | null;
  /** Leads it may already be. */
  possibleMatches?: PossibleMatch[];
}

/**
 * What importing does with a row:
 * - ready: a new lead with nothing to check
 * - check: a new lead with a warning (possible duplicate, opted out before, a value we could not read)
 * - existing: already a lead, so no new lead is made; the row only fills in what that lead is missing
 * - repeat: the same person as an earlier row of this file; added to the lead that row makes
 * - skipped: not imported at all
 */
export type RowKind = 'ready' | 'check' | 'existing' | 'repeat' | 'skipped';

export const rowKind = (r: PreviewRow): RowKind =>
  r.issue !== null
    ? 'skipped'
    : r.alreadyLead
      ? 'existing'
      : r.sameAsRow != null
        ? 'repeat'
        : r.reviewReasons.length > 0
          ? 'check'
          : 'ready';

/** A new lead that has a warning: worth a look before approving. */
export const flagged = (r: PreviewRow): boolean => rowKind(r) === 'check';

/** A row that becomes a new lead, so it can be ticked to approve on import. */
export const isNewLead = (r: PreviewRow): boolean => {
  const k = rowKind(r);
  return k === 'ready' || k === 'check';
};

/** A new lead whose phone has no country code: imported, but never called or texted. */
export const noCountryCode = (r: PreviewRow): boolean =>
  isNewLead(r) && Boolean(r.lead?.phone && !r.lead.normalized_phone && !r.lead.phone.trim().startsWith('+'));

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Why the new leads to check need a check, as short counts ("2 possible duplicates", "1 phone we cannot
 * call"). The server's known warnings are matched by their start (backend: DUPLICATE_REASON_PREFIX,
 * DNC_REASON, PHONE_UNPARSED_REASON); anything else is a value we could not read. A lead with two
 * reasons is counted under each.
 */
export function checkReasons(rows: PreviewRow[]): string[] {
  let duplicate = 0;
  let optedOut = 0;
  let phone = 0;
  let other = 0;
  for (const r of rows) {
    if (rowKind(r) !== 'check') continue;
    const has = (start: string) => r.reviewReasons.some((x) => x.startsWith(start));
    if (has('Possible duplicate')) duplicate += 1;
    if (has('This contact previously opted out')) optedOut += 1;
    if (has('Phone number could not be parsed')) phone += 1;
    if (r.reviewReasons.some((x) => !/^(Possible duplicate|This contact previously opted out|Phone number could not be parsed)/.test(x))) other += 1;
  }
  return [
    duplicate ? plural(duplicate, 'possible duplicate', 'possible duplicates') : '',
    optedOut ? `${optedOut.toLocaleString('en-US')} opted out before` : '',
    phone ? plural(phone, 'phone we cannot call', 'phones we cannot call') : '',
    other ? plural(other, 'value we could not read', 'values we could not read') : '',
  ].filter(Boolean);
}

/**
 * New leads whose phone has no country code: said before importing, not after a call never lands.
 * (A row whose ONLY contact was such a number is skipped, and the skipped list covers it.)
 */
export const NoCountryCodeNote: React.FC<{ rows: PreviewRow[] }> = ({ rows }) => {
  const missing = rows.filter(noCountryCode).length;
  if (missing === 0) return null;
  return (
    <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-2xs text-amber-200/80 leading-relaxed flex items-start gap-1.5">
      <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0 text-amber-400" />
      <span>
        <span className="font-semibold text-amber-100">
          {plural(missing, 'new lead has a phone', 'new leads have phones')} with no country code, so we will not call or text {missing === 1 ? 'it' : 'them'}.
        </span>{' '}
        Best fix: add the code in your file now (like +1 512 555 0100) and choose the file again. Imported as they are, they wait in Import Review;
        upload the file again with the code added and their numbers are fixed there.
      </span>
    </div>
  );
};
