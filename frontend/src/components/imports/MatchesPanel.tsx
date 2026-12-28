import React from 'react';
import { Users } from 'lucide-react';
import type { MatchLead, MatchRule, PossibleMatch } from '../../utils/fileImportApi';
import type { PreviewRow } from './previewRows';

/** The warning a row gets when it is added as a new lead although it is a lead already (backend: DUPLICATE_REASON). */
const SAME_AS_A_LEAD = 'Possible duplicate: another lead has the same phone or email';

const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The rows as importing will treat them under the choice made. With "add as new leads", a row that
 * is already a lead becomes a new lead to check first; one repeating an earlier such row joins it.
 */
export function applyRule<T extends PreviewRow>(rows: T[], rule: MatchRule): T[] {
  if (rule !== 'new') return rows;
  const firstRow = new Map<string, number>();
  return rows.map((r) => {
    if (!r.match || r.issue !== null) return r;
    const keys = [r.lead?.normalized_phone && `p:${r.lead.normalized_phone}`, r.lead?.email && `e:${r.lead.email.trim().toLowerCase()}`].filter(
      (k): k is string => Boolean(k),
    );
    const earlier = keys.map((k) => firstRow.get(k)).find((n) => n !== undefined);
    if (earlier !== undefined) return { ...r, alreadyLead: false, match: null, sameAsRow: earlier };
    keys.forEach((k) => firstRow.set(k, r.rowNumber));
    return { ...r, alreadyLead: false, match: null, reviewReasons: [SAME_AS_A_LEAD, ...r.reviewReasons] };
  });
}

const OPTIONS: { value: MatchRule; label: string; hint: string }[] = [
  { value: 'fill', label: 'Keep my leads as they are', hint: 'Nothing they have is changed. Only their blank details are filled from the file.' },
  { value: 'file', label: 'Update my leads from the file', hint: 'The file’s details replace the lead’s. An empty cell in the file changes nothing.' },
  {
    value: 'new',
    label: 'Add them as new leads',
    hint: 'Each one becomes a second lead for the same person. They wait in Import Review until you approve them, and they show in Duplicates.',
  },
];

/**
 * "Already in your leads" on an upload: one question for the whole file. Rows that are people already
 * in your leads keep the lead's details, take the file's, or are added as new leads. Rows we are not
 * sure about (phone one lead's and email another's, or another country code) are always added as new
 * leads and listed in Duplicates, where they can be merged.
 */
export const MatchesPanel: React.FC<{
  rows: { match?: MatchLead | null; possibleMatches?: PossibleMatch[]; issue: string | null }[];
  rule: MatchRule;
  onRule: (rule: MatchRule) => void;
  disabled?: boolean;
}> = ({ rows, rule, onRule, disabled }) => {
  const live = rows.filter((r) => r.issue === null);
  const existing = live.filter((r) => r.match).length;
  const unsure = live.filter((r) => !r.match && (r.possibleMatches?.length ?? 0) > 0).length;
  if (existing === 0 && unsure === 0) return null;

  return (
    <section aria-label="Already in your leads" className="rounded-xl border border-sky-500/30 bg-sky-500/5 p-3 space-y-2.5">
      <div className="flex items-start gap-2">
        <Users className="w-4 h-4 text-sky-300 shrink-0 mt-0.5" />
        <div className="min-w-0">
          <div className="text-xs font-bold text-sky-200">Already in your leads</div>
          {existing > 0 && (
            <p className="text-2xs text-slate-300 leading-relaxed">
              {plural(existing, 'person', 'people')} in this file {existing === 1 ? 'is' : 'are'} already in your leads (same phone or email). What
              should we do with {existing === 1 ? 'that row' : 'those rows'}?
            </p>
          )}
        </div>
      </div>

      {existing > 0 && (
        <div className="space-y-1.5" role="radiogroup" aria-label="What to do with people already in your leads">
          {OPTIONS.map((o) => (
            <label
              key={o.value}
              className={`flex items-start gap-2 rounded-lg border px-2.5 py-2 cursor-pointer ${
                rule === o.value ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-800 hover:border-slate-600'
              } ${disabled ? 'opacity-60 pointer-events-none' : ''}`}
            >
              <input
                type="radio"
                name="match-rule"
                className="accent-emerald-500 mt-0.5 shrink-0"
                checked={rule === o.value}
                disabled={disabled}
                onChange={() => onRule(o.value)}
              />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">{o.label}</span>
                <span className="block text-2xs text-slate-400">{o.hint}</span>
              </span>
            </label>
          ))}
          {rule !== 'new' && <p className="text-2xs text-slate-500">A lead’s status, agent, consent and outreach never change from a file.</p>}
        </div>
      )}

      {unsure > 0 && (
        <p className="text-2xs text-slate-300 leading-relaxed">
          {plural(unsure, 'row looks', 'rows look')} like a lead you have, but we are not sure (for example the phone is one lead’s and the email
          another’s). {unsure === 1 ? 'It is' : 'They are'} added as {unsure === 1 ? 'a new lead' : 'new leads'} and listed in Duplicates, where you
          can merge {unsure === 1 ? 'it' : 'them'}.
        </p>
      )}
    </section>
  );
};
