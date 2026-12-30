import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MatchingLead, MatchingLeads } from '../../utils/sequencesApi';
import { Button } from '../common/Button';

/** "Also start the 14 leads that match today", with the count, or why it can't. */
export function startTodayLabel(matching: MatchingLeads | null): { text: string; available: boolean } {
  if (!matching) return { text: 'Also start the leads that match today', available: false };
  const n = matching.total;
  if (n === 0) return { text: 'Also start the leads that match today (none right now)', available: false };
  if (n > matching.cap) return { text: `Also start the first ${matching.cap} of the ${n} leads that match today`, available: true };
  return { text: `Also start the ${n} ${n === 1 ? 'lead that matches' : 'leads that match'} today`, available: true };
}

/**
 * The one question before a sequence goes live: who it goes to and what they get, said back in a
 * sentence, and whether leads already in those categories start too (new leads only, by default).
 */
export const LaunchDialog: React.FC<{
  name: string;
  /** "Warm lead + No response". */
  audience: string;
  /** "2 AI calls and 1 text, Day 1 to Day 3". */
  plan: string;
  matching: MatchingLeads | null;
  /** Categories that move here from another live sequence, said before launching. */
  moves: string[];
  /** The office cannot send yet (no phone number, no AI assistant...): leads will wait, said before launching. */
  notice?: string | null;
  launching: boolean;
  /** Names the leads behind "the leads that match today", so they can be checked and unticked. */
  loadLeads?: () => Promise<MatchingLead[]>;
  onCancel: () => void;
  /** `onlyLeadIds`: the leads left ticked on the list; undefined when the list was not shown (every matching lead starts). */
  onLaunch: (includeToday: boolean, onlyLeadIds?: string[]) => void;
}> = (p) => {
  const [includeToday, setIncludeToday] = useState(false);
  // null: still loading. The list is asked for once, when "Also start…" is first picked.
  const [leads, setLeads] = useState<MatchingLead[] | null>(null);
  const [leadsError, setLeadsError] = useState(false);
  const [off, setOff] = useState<Set<string>>(new Set());
  const asked = useRef(false);
  const { loadLeads } = p;
  useEffect(() => {
    if (!includeToday || asked.current || !loadLeads) return;
    asked.current = true;
    loadLeads()
      .then(setLeads)
      .catch(() => setLeadsError(true));
  }, [includeToday, loadLeads]);
  const toggle = (id: string) =>
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const picked = leads ? leads.length - off.size : null;
  const launchRef = useRef<HTMLButtonElement>(null);
  const today = startTodayLabel(p.matching);

  useEffect(() => launchRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || p.launching) return;
      e.stopPropagation();
      p.onCancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [p]);

  return createPortal(
    <div
      className="fixed inset-0 z-[60] bg-scrim backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
      onClick={(e) => e.target === e.currentTarget && !p.launching && p.onCancel()}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="launch-title" className="w-full max-w-[35rem] rounded-2xl bg-slate-900 border border-slate-800 shadow-2xl p-6">
        <h3 id="launch-title" className="text-xl font-bold text-white">
          Launch “{p.name}”?
        </h3>
        <p className="text-sm text-slate-400 mt-2.5 leading-relaxed">
          Leads in <strong className="text-white font-semibold">{p.audience}</strong> get <strong className="text-white font-semibold">{p.plan}</strong>. It stops as soon
          as they talk on a call, book a meeting, say no or ask for an agent.
        </p>
        {p.notice && <p className="mt-2.5 text-xs text-amber-300 leading-relaxed">{p.notice}</p>}
        {p.moves.length > 0 && (
          <ul className="mt-2.5 space-y-1">
            {p.moves.map((m) => (
              <li key={m} className="text-xs text-amber-300">
                {m}
              </li>
            ))}
          </ul>
        )}

        <fieldset className="mt-4 space-y-2.5" disabled={p.launching}>
          <legend className="sr-only">Who starts</legend>
          <label className="flex items-center gap-2.5 text-sm text-slate-200 cursor-pointer w-fit">
            <input type="radio" name="launch-who" checked={!includeToday} onChange={() => setIncludeToday(false)} className="w-4.5 h-4.5 accent-emerald-500 cursor-pointer" />
            New leads from now on
          </label>
          <label className={`flex items-center gap-2.5 text-sm w-fit ${today.available ? 'text-slate-200 cursor-pointer' : 'text-slate-500 cursor-not-allowed'}`}>
            <input
              type="radio"
              name="launch-who"
              checked={includeToday}
              disabled={!today.available}
              onChange={() => setIncludeToday(true)}
              className="w-4.5 h-4.5 accent-emerald-500 cursor-pointer disabled:cursor-not-allowed"
            />
            {today.text}
          </label>
          {includeToday && today.available && p.loadLeads && (
            <div className="ml-7 rounded-lg border border-slate-800 bg-slate-950/40" data-testid="launch-leads">
              {leadsError ? (
                <p className="p-3 text-xs text-amber-300">The list of leads could not be loaded. You can still launch: every matching lead starts. To check them first, cancel and try again.</p>
              ) : !leads ? (
                <p className="p-3 text-xs text-slate-400">Loading the leads…</p>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-slate-800 text-xs text-slate-400">
                    <span>
                      {picked} of {leads.length} will start. Untick anyone you don’t want contacted.
                    </span>
                    <button type="button" className="text-emerald-400 hover:text-emerald-300 shrink-0" onClick={() => setOff(off.size ? new Set() : new Set(leads.map((l) => l.id)))}>
                      {off.size ? 'Tick all' : 'Untick all'}
                    </button>
                  </div>
                  <ul className="max-h-48 overflow-y-auto py-1">
                    {leads.map((l) => (
                      <li key={l.id}>
                        <label className="flex items-center gap-2.5 px-3 py-1.5 text-sm text-slate-200 cursor-pointer hover:bg-slate-800/50">
                          <input type="checkbox" checked={!off.has(l.id)} onChange={() => toggle(l.id)} className="w-4 h-4 accent-emerald-500 cursor-pointer" />
                          <span className="truncate">{l.name}</span>
                          <span className="ml-auto text-xs text-slate-500 shrink-0">{l.phone || 'No phone number'}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </fieldset>

        <div className="flex justify-end gap-2.5 mt-6">
          <Button variant="secondary" onClick={p.onCancel} disabled={p.launching}>
            Cancel
          </Button>
          <Button
            ref={launchRef}
            // With every lead unticked nobody starts today: the same as "New leads from now on".
            onClick={() => p.onLaunch(includeToday && today.available && picked !== 0, leads ? leads.filter((l) => !off.has(l.id)).map((l) => l.id) : undefined)}
            loading={p.launching}
            disabled={includeToday && today.available && !!p.loadLeads && !leads && !leadsError}
          >
            Launch
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
