import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import type { MatchLead, PossibleMatch, PreviewLead } from '../../utils/fileImportApi';
import { changeSummary } from './MatchesPanel';
import { ISSUE_TEXT } from '../../utils/importMapping';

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
  /** Chosen in "Matches with your leads": merged into this lead (its name) instead of made new. */
  mergeInto?: string | null;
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
    : r.alreadyLead || r.mergeInto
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
 * The server's warning on a preview row, in plain words. The known ones are matched by their start
 * (backend: DUPLICATE_REASON, DNC_REASON, PHONE_UNPARSED_REASON); anything else (a value we could not
 * read, like "Budget: …") is already written for the owner and shown as it is.
 */
function plainReason(reason: string, row: PreviewRow): string {
  if (reason === 'Possible duplicate: another lead has the same phone or email') return 'Another lead has the same phone or email';
  // "Possible duplicate: same email inbox as row 8 (…)" -> "Same email inbox as row 8 (…)"
  if (reason.startsWith('Possible duplicate: ')) {
    const rest = reason.slice('Possible duplicate: '.length);
    return `Maybe the same person: ${rest}`;
  }
  if (reason.startsWith('This contact previously opted out')) return 'Opted out before: saved as do-not-contact, never called or texted';
  if (reason.startsWith('Phone number could not be parsed')) {
    return row.lead?.phone && !row.lead.phone.trim().startsWith('+')
      ? 'Phone has no country code, so it will not be called or texted'
      : 'Phone number cannot be read, so it will not be called or texted';
  }
  return reason;
}

const Verdict: React.FC<{ row: PreviewRow }> = ({ row }) => {
  const kind = rowKind(row);
  if (kind === 'skipped') {
    return (
      <div>
        <span className="text-rose-300 font-semibold flex items-center gap-1">
          <X className="w-3 h-3 shrink-0" /> Skipped
        </span>
        <span className="text-slate-500">{ISSUE_TEXT[row.issue!] ?? row.issue}</span>
      </div>
    );
  }
  if (kind === 'existing' && row.mergeInto) {
    return (
      <div title="You chose to merge this row into a lead you already have: no new lead is made.">
        <span className="text-sky-300 font-semibold cursor-help">Merges into {row.mergeInto}</span>
      </div>
    );
  }
  if (kind === 'existing') {
    return (
      <div title="This person is already in your leads. No new lead is made. What changes on that lead is in Matches with your leads above.">
        <span className="text-sky-300 font-semibold cursor-help">Already a lead</span>
        {row.match && <span className="block text-slate-500">{changeSummary(row.match.compare)}</span>}
      </div>
    );
  }
  if (kind === 'repeat') {
    return (
      <div title={`Same phone or email as row ${row.sameAsRow}, so it is the same person: this row is added to that lead instead of making a second one.`}>
        <span className="text-sky-300 font-semibold cursor-help">Same as row {row.sameAsRow}</span>
      </div>
    );
  }
  if (kind === 'check') {
    return (
      <div title={row.reviewReasons.map((x) => plainReason(x, row)).join('\n')}>
        <span className="text-amber-200 font-semibold flex items-center gap-1">
          <AlertTriangle className="w-3 h-3 shrink-0" /> New lead, check first
        </span>
        <span className="block text-slate-500 line-clamp-2">
          {plainReason(row.reviewReasons[0], row)}
          {row.reviewReasons.length > 1 ? ` (+${row.reviewReasons.length - 1} more)` : ''}
        </span>
      </div>
    );
  }
  return <span className="text-emerald-300 font-semibold">New lead</span>;
};

/**
 * Every row of an uploaded file, with what importing will do with it.
 * With `selected`, each new lead has a tick (ticked rows are approved as they
 * land); null shows the rows without ticks.
 */
export const PreviewRowsTable: React.FC<{
  rows: PreviewRow[];
  selected: Set<number> | null;
  onChange: (selected: Set<number>) => void;
  /** The line above the table. */
  note: React.ReactNode;
}> = ({ rows, selected, onChange, note }) => {
  const [onlyProblems, setOnlyProblems] = useState(false);
  const readyRows = rows.filter((r) => rowKind(r) === 'ready');
  const problem = (r: PreviewRow) => {
    const k = rowKind(r);
    return k === 'check' || k === 'skipped';
  };
  const problemCount = rows.filter(problem).length;
  // A phone we could not read: its country code was the only thing that could have said where it is
  // from. Counted on new leads only, so the owner sees it before approving, not after a call never lands.
  // (A row whose ONLY contact was such a number is skipped, and the skipped list above covers it.)
  const missingCode = rows.filter(noCountryCode).length;
  const shownRows = onlyProblems ? rows.filter(problem) : rows;
  const allReadySelected = selected !== null && readyRows.length > 0 && readyRows.every((r) => selected.has(r.rowNumber));
  const anyTicked = (selected?.size ?? 0) > 0;
  // Some ticked but not every ready row: the header shows a dash, and a click clears every tick.
  const header = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (header.current) header.current.indeterminate = anyTicked && !allReadySelected;
  }, [anyTicked, allReadySelected]);
  const toggleRow = (n: number) => {
    const next = new Set(selected);
    if (next.has(n)) next.delete(n);
    else next.add(n);
    onChange(next);
  };
  /**
   * The header box: with anything ticked, it unticks everything (rows to check included, so "untick
   * all" really leaves nothing to approve); with nothing ticked, it ticks every ready row.
   */
  const toggleAll = () => {
    onChange(anyTicked ? new Set() : new Set(readyRows.map((r) => r.rowNumber)));
  };

  return (
    <div className="rounded-xl border border-slate-800 overflow-hidden">
      <div className="px-3 py-2 bg-slate-950/60 text-2xs text-slate-500 flex flex-wrap items-center gap-x-3 gap-y-1">
        {note}
        <span className="flex-1" />
        {problemCount > 0 && (
          <label className="flex items-center gap-1 cursor-pointer text-slate-400">
            <input type="checkbox" checked={onlyProblems} onChange={(e) => setOnlyProblems(e.target.checked)} />
            Show only rows to check or skipped ({problemCount.toLocaleString('en-US')})
          </label>
        )}
      </div>
      {missingCode > 0 && (
        <div className="px-3 py-2 bg-amber-500/5 border-t border-amber-500/20 text-2xs text-amber-200/80 leading-relaxed flex items-start gap-1.5">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0 text-amber-400" />
          <span>
            <span className="font-semibold text-amber-100">
              {plural(missingCode, 'new lead has a phone', 'new leads have phones')} with no country code, so we will not call or text{' '}
              {missingCode === 1 ? 'it' : 'them'}.
            </span>{' '}
            Best fix: add the code in your file now (like +1 512 555 0100) and choose the file again. Imported as they are, they wait in
            Import Review; upload the file again with the code added and their numbers are fixed there.
          </span>
        </div>
      )}
      <div className="max-h-64 overflow-y-auto">
        <table className="w-full text-2xs">
          <thead className="text-slate-500 text-left">
            <tr>
              {selected && (
                <th className="px-3 py-1.5 w-8">
                  <input
                    ref={header}
                    type="checkbox"
                    checked={allReadySelected}
                    disabled={readyRows.length === 0 && !anyTicked}
                    onChange={toggleAll}
                    aria-label={anyTicked ? 'Untick every row' : 'Tick every new lead with nothing to check'}
                    title={anyTicked ? 'Untick every row' : 'Tick every new lead with nothing to check'}
                  />
                </th>
              )}
              <th className="px-3 py-1.5 font-semibold">Row</th>
              <th className="px-3 py-1.5 font-semibold">Name</th>
              <th className="px-3 py-1.5 font-semibold">Phone</th>
              <th className="px-3 py-1.5 font-semibold">Email</th>
              <th className="px-3 py-1.5 font-semibold">What happens</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800">
            {shownRows.map((r) => {
              const kind = rowKind(r);
              return (
                <tr
                  key={r.rowNumber}
                  className={kind === 'skipped' ? 'bg-rose-500/5' : selected?.has(r.rowNumber) ? 'bg-green-500/5' : ''}
                >
                  {selected && (
                    <td className="px-3 py-1.5">
                      {isNewLead(r) && (
                        <input
                          type="checkbox"
                          checked={selected.has(r.rowNumber)}
                          onChange={() => toggleRow(r.rowNumber)}
                          aria-label={`Approve row ${r.rowNumber} on import`}
                        />
                      )}
                    </td>
                  )}
                  <td className="px-3 py-1.5 text-slate-500 font-mono">{r.rowNumber}</td>
                  <td className="px-3 py-1.5 text-slate-200">{[r.lead?.first_name, r.lead?.last_name].filter(Boolean).join(' ') || '—'}</td>
                  <td className="px-3 py-1.5 text-slate-300">{r.lead?.normalized_phone ?? r.lead?.phone ?? '—'}</td>
                  <td className="px-3 py-1.5 text-slate-300">{r.lead?.email ?? '—'}</td>
                  <td className="px-3 py-1.5 max-w-64">
                    <Verdict row={r} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
