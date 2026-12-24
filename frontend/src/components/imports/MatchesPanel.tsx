import React, { useState } from 'react';
import { ChevronDown, ChevronRight, GitMerge, Users } from 'lucide-react';
import type { CompareField, MatchLead, OverwritableField, PossibleMatch } from '../../utils/fileImportApi';

/** What the person chose for one row: merge a possible duplicate into a lead, and which values win. */
export interface RowPick {
  /** A possible duplicate merged into this lead; null or missing: it stays a new lead. */
  leadId?: string | null;
  use?: Partial<Record<OverwritableField, 'file' | 'lead'>>;
}

export interface MatchRow {
  rowNumber: number;
  /** The name as the file has it. */
  name: string;
  match?: MatchLead | null;
  possibleMatches?: PossibleMatch[];
}

const LABEL: Record<OverwritableField, string> = {
  firstName: 'First name',
  lastName: 'Last name',
  phone: 'Phone',
  email: 'Email',
  location: 'Location',
  minBudget: 'Min budget',
  maxBudget: 'Max budget',
  bedrooms: 'Bedrooms',
  motivation: 'Notes',
  timezone: 'Time zone',
};

const WHY: Record<PossibleMatch['why'], string> = {
  phone: 'has the same phone',
  email: 'has the same email',
  other_code: 'has the same number with another country code',
};

const money = (v: string) => (/^\d+(\.\d+)?$/.test(v) ? `$${Number(v).toLocaleString('en-US')}` : v);
const shown = (f: OverwritableField, v: string | null) => (v === null ? null : f === 'minBudget' || f === 'maxBudget' ? money(v) : v);
const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The lead a row ends up on, if any: the one it already is, or the possible match it was merged into. */
export function targetOf(r: MatchRow, pick: RowPick | undefined): MatchLead | null {
  if (r.match) return r.match;
  return pick?.leadId ? (r.possibleMatches ?? []).find((m) => m.leadId === pick.leadId) ?? null : null;
}

/** In a few words, what importing does to that lead. */
export function changeSummary(compare: CompareField[]): string {
  const fill = compare.filter((c) => c.change === 'fill').length;
  const fixes = compare.some((c) => c.change === 'fixes');
  const differs = compare.filter((c) => c.change === 'differs').length;
  const parts = [
    fill ? `fills ${plural(fill, 'blank', 'blanks')}` : '',
    fixes ? 'fixes the phone' : '',
    differs ? `${plural(differs, 'value differs', 'values differ')}` : '',
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'nothing new';
}

/** Side by side: what the lead says and what the file says, with a choice where they disagree. */
const Compare: React.FC<{
  row: number;
  target: MatchLead;
  rule: 'fill' | 'file';
  pick: RowPick | undefined;
  onUse: (field: OverwritableField, v: 'file' | 'lead') => void;
}> = ({ row, target, rule, pick, onUse }) => {
  if (target.compare.length === 0) return <p className="text-2xs text-slate-500 px-1 py-1.5">The file has nothing this lead does not already say.</p>;
  return (
    <div className="rounded-lg border border-slate-800 overflow-hidden">
      <div className="grid grid-cols-[6.5rem_1fr_1fr] gap-2 px-3 py-1.5 bg-slate-950/60 text-2xs font-bold uppercase text-slate-500">
        <span>Field</span>
        <span>In your leads</span>
        <span>In the file</span>
      </div>
      <div className="divide-y divide-slate-800">
        {target.compare.map((c) => {
          const name = `row-${row}-${target.leadId}-${c.field}`;
          if (c.change !== 'differs') {
            return (
              <div key={c.field} className="grid grid-cols-[6.5rem_1fr_1fr] gap-2 px-3 py-1.5 items-center text-2xs">
                <span className="text-slate-400">{LABEL[c.field]}</span>
                <span className="text-slate-500">{shown(c.field, c.lead) ?? 'Blank'}</span>
                <span className="text-slate-200">
                  {shown(c.field, c.file)} <span className="text-emerald-300">· {c.change === 'fill' ? 'filled' : 'fixed: the old one had no country code'}</span>
                </span>
              </div>
            );
          }
          const use = pick?.use?.[c.field] ?? (rule === 'file' ? 'file' : 'lead');
          return (
            <div key={c.field} className="grid grid-cols-[6.5rem_1fr_1fr] gap-2 px-3 py-1.5 items-center text-2xs" role="radiogroup" aria-label={LABEL[c.field]}>
              <span className="text-slate-400">{LABEL[c.field]}</span>
              {(['lead', 'file'] as const).map((side) => (
                <label key={side} className={`flex items-center gap-1.5 cursor-pointer min-w-0 ${use === side ? 'text-white font-semibold' : 'text-slate-400'}`}>
                  <input type="radio" name={name} checked={use === side} onChange={() => onUse(c.field, side)} className="accent-emerald-500 shrink-0" />
                  <span className="truncate" title={shown(c.field, side === 'lead' ? c.lead : c.file) ?? ''}>
                    {shown(c.field, side === 'lead' ? c.lead : c.file)}
                  </span>
                </label>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/**
 * "Matches with your leads" on an upload: the rows that are people already in your leads, or may be,
 * with what importing changes on each. One rule for the file (keep the lead's values, or take the
 * file's); a side-by-side Compare per lead to choose field by field; and for a possible duplicate,
 * merge it into one of the leads it may be instead of making a new lead. Nothing chosen = what an
 * upload always did: blanks filled, possible duplicates made new and listed in Duplicates.
 */
export const MatchesPanel: React.FC<{
  rows: MatchRow[];
  rule: 'fill' | 'file';
  onRule: (rule: 'fill' | 'file') => void;
  picks: Record<number, RowPick>;
  onPick: (row: number, pick: RowPick) => void;
}> = ({ rows, rule, onRule, picks, onPick }) => {
  const [open, setOpen] = useState(false);
  const [openRow, setOpenRow] = useState<number | null>(null);
  const existing = rows.filter((r) => r.match);
  const possible = rows.filter((r) => !r.match && (r.possibleMatches?.length ?? 0) > 0);
  if (existing.length === 0 && possible.length === 0) return null;

  const listed = [...existing.filter((r) => r.match!.compare.length > 0), ...possible];
  const differs = rows.some((r) => targetOf(r, picks[r.rowNumber])?.compare.some((c) => c.change === 'differs'));
  const fixes = existing.filter((r) => r.match!.compare.some((c) => c.change === 'fixes')).length;
  const merged = possible.filter((r) => picks[r.rowNumber]?.leadId).length;
  const nothing = existing.length - existing.filter((r) => r.match!.compare.length > 0).length;

  const setUse = (row: number, field: OverwritableField, v: 'file' | 'lead') => {
    const cur = picks[row] ?? {};
    onPick(row, { ...cur, use: { ...cur.use, [field]: v } });
  };

  return (
    <section aria-label="Matches with your leads" className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <Users className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-xs font-bold text-sky-200">Matches with your leads</div>
          <p className="text-2xs text-slate-300 leading-relaxed">
            {existing.length > 0 && `${plural(existing.length, 'row is a person', 'rows are people')} already in your leads: no new lead is made for them. `}
            {possible.length > 0 &&
              `${plural(possible.length, 'row may be', 'rows may be')} a lead you already have: ${possible.length === 1 ? 'it becomes' : 'they become'} a new lead and ${possible.length === 1 ? 'goes' : 'go'} to Duplicates unless you merge ${possible.length === 1 ? 'it' : 'them'} here. `}
            {fixes > 0 && `${plural(fixes, 'phone is', 'phones are')} fixed (the old one had no country code). `}
            {nothing > 0 && `${plural(nothing, 'lead gets', 'leads get')} nothing new.`}
          </p>
        </div>
      </div>

      {differs && (
        <label className="flex flex-wrap items-center gap-2 text-2xs text-slate-300">
          <span className="font-semibold">When the file and the lead disagree:</span>
          <select
            className="bg-slate-950 border border-slate-700 rounded-lg px-2 py-1 text-2xs text-white focus:outline-none focus:border-emerald-600"
            value={rule}
            onChange={(e) => onRule(e.target.value as 'fill' | 'file')}
            aria-label="When the file and the lead disagree"
          >
            <option value="fill">Keep the lead’s values</option>
            <option value="file">Use the file’s values</option>
          </select>
          <span className="text-slate-500">Change one lead with Compare. Blank cells never erase anything; status, agent, consent and outreach never change.</span>
        </label>
      )}

      {listed.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="cursor-pointer inline-flex items-center gap-1 text-2xs font-semibold text-sky-300 hover:text-sky-200"
          aria-expanded={open}
        >
          {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          {open ? 'Hide' : 'Review'} {plural(listed.length, 'match', 'matches')}
          {merged > 0 ? ` · ${merged} to merge` : ''}
        </button>
      )}

      {open && (
        <ul className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
          {listed.map((r) => {
            const pick = picks[r.rowNumber];
            const target = targetOf(r, pick);
            const expanded = openRow === r.rowNumber;
            return (
              <li key={r.rowNumber} className="rounded-lg border border-slate-800 bg-slate-900/60 p-2 space-y-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs">
                  <span className="text-slate-500 font-mono">Row {r.rowNumber}</span>
                  <span className="font-semibold text-slate-100">{r.name}</span>
                  {r.match ? (
                    <span className="text-slate-400">
                      is <span className="text-slate-200">{r.match.name}</span> · {changeSummary(r.match.compare)}
                    </span>
                  ) : (
                    <span className="text-amber-200/90">
                      {pick?.leadId && target ? (
                        <>
                          merges into <span className="text-slate-100">{target.name}</span> · {changeSummary(target.compare)}
                        </>
                      ) : (
                        `may be ${r.possibleMatches!.length === 1 ? r.possibleMatches![0].name : `one of ${r.possibleMatches!.length} leads`}`
                      )}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpenRow(expanded ? null : r.rowNumber)}
                    className="ml-auto cursor-pointer rounded-md border border-slate-700 px-2 py-0.5 font-semibold text-slate-200 hover:border-slate-500"
                    aria-expanded={expanded}
                  >
                    {expanded ? 'Close' : r.match ? 'Compare' : 'Choose'}
                  </button>
                </div>
                {expanded && !r.match && (
                  <div className="space-y-1" role="radiogroup" aria-label={`What happens to row ${r.rowNumber}`}>
                    <label className="flex items-start gap-2 text-2xs cursor-pointer text-slate-300">
                      <input
                        type="radio"
                        name={`merge-${r.rowNumber}`}
                        checked={!pick?.leadId}
                        onChange={() => onPick(r.rowNumber, { use: pick?.use })}
                        className="accent-emerald-500 mt-0.5"
                      />
                      <span>
                        Add as a new lead <span className="text-slate-500">— it waits in Duplicates, where you can merge it later</span>
                      </span>
                    </label>
                    {r.possibleMatches!.map((m) => (
                      <label key={m.leadId} className="flex items-start gap-2 text-2xs cursor-pointer text-slate-300">
                        <input
                          type="radio"
                          name={`merge-${r.rowNumber}`}
                          checked={pick?.leadId === m.leadId}
                          onChange={() => onPick(r.rowNumber, { leadId: m.leadId, use: pick?.use })}
                          className="accent-emerald-500 mt-0.5"
                        />
                        <span>
                          <GitMerge className="inline w-3 h-3 mr-1 text-sky-300" />
                          Merge into <span className="font-semibold text-slate-100">{m.name}</span>{' '}
                          <span className="text-slate-500">
                            ({[m.phone, m.email].filter(Boolean).join(' · ')}) — {WHY[m.why]}
                          </span>
                        </span>
                      </label>
                    ))}
                  </div>
                )}
                {expanded && target && <Compare row={r.rowNumber} target={target} rule={rule} pick={pick} onUse={(f, v) => setUse(r.rowNumber, f, v)} />}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
