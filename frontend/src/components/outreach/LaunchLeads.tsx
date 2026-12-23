import React, { useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { friendly } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { statusLabel } from '../../lib/leadStatus';
import { listLaunchLeads, type LaunchLead, type LaunchLeadFilter, type LeadResult, type OutreachBatch } from '../../utils/outreachApi';
import { Button } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { useOpenLead } from '../leads/useOpenLead';

const RESULT: Record<LeadResult, [string, string]> = {
  talked: ['Talked', 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
  voicemail: ['Voicemail', 'bg-sky-500/15 text-sky-300 border-sky-500/30'],
  no_answer: ['No answer', 'bg-amber-500/15 text-amber-300 border-amber-500/30'],
  failed: ['Failed', 'bg-rose-500/15 text-rose-300 border-rose-500/30'],
  calling: ['On a call', 'bg-emerald-500/10 text-emerald-200 border-emerald-500/20'],
  texted: ['Texted', 'bg-violet-500/15 text-violet-300 border-violet-500/30'],
  waiting: ['Waiting', 'bg-slate-700/40 text-slate-300 border-slate-600'],
  skipped: ['Skipped', 'bg-slate-700/40 text-slate-400 border-slate-700'],
  cancelled: ['Canceled', 'bg-slate-700/40 text-slate-400 border-slate-700'],
};

/** Why the runner left a lead out when its turn came. */
const SKIP: Record<string, string> = {
  DO_NOT_CONTACT: 'Do not contact',
  STATUS_CHANGED: 'Moved on before their turn',
  NO_DIALABLE_PHONE: 'No phone to call',
  AGENT_TAKEOVER: 'An agent took over',
  ALREADY_RELEASED: 'Already being contacted',
};

const FILTERS: { id: LaunchLeadFilter; label: string; count: (p: OutreachBatch['progress'], total: number) => number }[] = [
  { id: 'all', label: 'All', count: (_, total) => total },
  { id: 'talked', label: 'Talked', count: (p) => p.talked },
  { id: 'booked', label: 'Booked', count: (p) => p.booked },
  { id: 'voicemail', label: 'Voicemail', count: (p) => p.voicemail },
  { id: 'no_answer', label: 'No answer', count: (p) => p.noAnswer },
  { id: 'failed', label: 'Failed', count: (p) => p.failed },
  { id: 'texted', label: 'Texted', count: (p) => p.texted },
  { id: 'waiting', label: 'Waiting', count: (p) => p.waiting },
  { id: 'skipped', label: 'Skipped', count: (p) => p.skipped + p.held },
  { id: 'cancelled', label: 'Canceled', count: (p) => p.cancelled },
];

const EMPTY: Record<LaunchLeadFilter, string> = {
  all: 'No leads left in this launch. They were deleted.',
  talked: 'Nobody has talked with the AI yet.',
  booked: 'No appointments booked from this launch yet.',
  voicemail: 'No calls went to voicemail.',
  no_answer: 'No unanswered calls.',
  failed: 'No failed calls.',
  texted: 'Nobody is waiting on a call after a text.',
  waiting: 'Nobody is waiting. Every lead has been contacted or left out.',
  skipped: 'Nobody was skipped when their turn came.',
  cancelled: 'Nobody was canceled.',
};

/**
 * One launch's leads under its card, filtered by what came of them; a row opens the lead. Reloads
 * its first page when the launch's counts change (the page polls), so a call that ends shows here too.
 */
export const LaunchLeads: React.FC<{ batch: OutreachBatch; filter: LaunchLeadFilter; onFilter: (f: LaunchLeadFilter) => void }> = ({ batch, filter, onFilter }) => {
  // These leads are not loaded on this page: the hook reads one, then opens it.
  const openLead = useOpenLead();
  const [items, setItems] = useState<LaunchLead[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const p = batch.progress;
  const onRecord = batch.total - p.removed;
  // A new answer for an older question (a filter clicked while the last one loads) is dropped.
  const asked = useRef(0);
  const signature = JSON.stringify(p);

  useEffect(() => {
    const ask = ++asked.current;
    setLoading(true);
    setError(null);
    friendly(listLaunchLeads(batch.id, filter, 1))
      .then((r) => {
        if (ask !== asked.current) return;
        setItems(r.items);
        setTotal(r.total);
        setPage(1);
      })
      .catch((e: Error) => ask === asked.current && setError(e.message))
      .finally(() => ask === asked.current && setLoading(false));
  }, [batch.id, filter, signature, attempt]);

  const more = () => {
    const ask = ++asked.current;
    setLoading(true);
    friendly(listLaunchLeads(batch.id, filter, page + 1))
      .then((r) => {
        if (ask !== asked.current) return;
        setItems((prev) => [...prev, ...r.items.filter((x) => !prev.some((y) => y.leadId === x.leadId))]);
        setTotal(r.total);
        setPage(page + 1);
      })
      .catch((e: Error) => ask === asked.current && setError(e.message))
      .finally(() => ask === asked.current && setLoading(false));
  };

  return (
    <div className="border-t border-slate-800 pt-3 space-y-3">
      <div role="tablist" aria-label="Show leads by result" className="flex flex-wrap gap-1">
        {FILTERS.filter((f) => f.id === 'all' || f.id === filter || f.count(p, onRecord) > 0).map((f) => (
          <button
            key={f.id}
            type="button"
            role="tab"
            aria-selected={filter === f.id}
            onClick={() => onFilter(f.id)}
            className={`px-2.5 py-1 rounded-lg text-2xs font-semibold border transition-colors cursor-pointer ${
              filter === f.id ? 'bg-slate-800 text-white border-slate-700' : 'text-slate-400 border-transparent hover:text-white hover:bg-slate-800/50'
            }`}
          >
            {f.label} <span className="tabular-nums text-slate-500">{f.count(p, onRecord)}</span>
          </button>
        ))}
      </div>

      {filter === 'skipped' && p.held > 0 && (
        <p className="text-2xs text-slate-500">
          {p.held} more {p.held === 1 ? 'was' : 'were'} approved with this launch but never added to it: marked do not contact, or no phone to call. They are in All Leads: add a phone number to one and start it from there; a do-not-contact lead is never called.
        </p>
      )}

      {error && items.length === 0 ? (
        <LoadError title="Couldn't load these leads" message={error} onRetry={() => setAttempt((n) => n + 1)} retrying={loading} />
      ) : loading && items.length === 0 ? (
        <div className="flex items-center gap-2 text-2xs text-slate-400 py-4 justify-center">
          <Loader2 className="w-4 h-4 animate-spin" /> Loading leads…
        </div>
      ) : items.length === 0 ? (
        <p className="text-2xs text-slate-500 py-4 text-center">{EMPTY[filter]}</p>
      ) : (
        <>
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-xs min-w-[36rem]">
              <thead>
                <tr className="text-left text-2xs uppercase tracking-wide text-slate-500">
                  <th className="font-semibold px-1 py-1.5">Lead</th>
                  <th className="font-semibold px-1 py-1.5">Result</th>
                  <th className="font-semibold px-1 py-1.5">Calls</th>
                  <th className="font-semibold px-1 py-1.5">Last call</th>
                  <th className="font-semibold px-1 py-1.5">Lead status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {items.map((l) => {
                  const [label, cls] = RESULT[l.result];
                  return (
                    <tr key={l.leadId} onClick={() => void openLead(l.leadId)} className="cursor-pointer hover:bg-slate-800/40">
                      <td className="px-1 py-2">
                        <button type="button" className="text-left cursor-pointer group" onClick={(e) => (e.stopPropagation(), void openLead(l.leadId))}>
                          <div className="font-semibold text-slate-100 group-hover:underline">{l.name}</div>
                          <div className="text-2xs text-slate-500">{l.phone ?? 'No phone'}</div>
                        </button>
                      </td>
                      <td className="px-1 py-2">
                        <span className={`inline-block text-2xs font-bold px-2 py-0.5 rounded-full border ${cls}`}>{label}</span>
                        {l.result === 'skipped' && l.skipReason && <div className="text-2xs text-slate-500 mt-0.5">{SKIP[l.skipReason] ?? 'Left out'}</div>}
                      </td>
                      <td className="px-1 py-2 tabular-nums text-slate-300">{l.calls}</td>
                      <td className="px-1 py-2 text-slate-400">{l.lastCallAt ? formatDateTime(l.lastCallAt) : '—'}</td>
                      <td className="px-1 py-2 text-slate-300">{statusLabel(l.leadStatus)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {error && <p className="text-2xs text-rose-300">{error}</p>}
          <div className="flex items-center justify-between text-2xs text-slate-500">
            <span className="tabular-nums">
              {items.length} of {total}
            </span>
            {items.length < total && (
              <Button variant="outline" size="sm" onClick={more} loading={loading}>
                Show more
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
};
