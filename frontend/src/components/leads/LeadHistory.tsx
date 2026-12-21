import React, { useEffect, useState } from 'react';
import { Activity, History, MessageSquare, Phone } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { getLeadEvents } from '../../utils/assistantApi';
import { OUTCOME_LABELS, leadHistory, type HistoryItem, type HistoryOutcome } from '../../utils/leadHistory';

/**
 * The lead window's History tab: every call, text, skip, hold and sequence move
 * the outreach made for the lead, newest first, each with how it went and why.
 * Loaded when the tab is opened, so it is current each time it is looked at.
 */

/** A soft tint, a hairline border and readable text of one hue, like the call outcome pills. */
const OUTCOME_STYLES: Record<HistoryOutcome, string> = {
  done: 'bg-green-500/10 text-green-300 border-green-500/25',
  scheduled: 'bg-blue-500/10 text-blue-300 border-blue-500/25',
  skipped: 'bg-slate-500/10 text-slate-300 border-slate-500/25',
  waiting: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  failed: 'bg-red-500/10 text-red-300 border-red-500/25',
  cancelled: 'bg-orange-500/10 text-orange-300 border-orange-500/25',
  blocked: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  info: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
};

const ICON_STYLES = {
  sms: 'bg-cyan-500/15 text-cyan-400',
  voice: 'bg-emerald-500/15 text-emerald-400',
  none: 'bg-slate-800/70 text-slate-400',
} as const;

/** The rows, once loaded; split from the loading so it can be rendered on its own. */
export const LeadHistoryList: React.FC<{ items: HistoryItem[] }> = ({ items }) => {
  if (items.length === 0) {
    return (
      <div className="py-12 text-center space-y-2">
        <div className="w-12 h-12 mx-auto rounded-xl bg-slate-800/70 text-slate-500 flex items-center justify-center">
          <History className="w-6 h-6" />
        </div>
        <p className="text-sm text-slate-400">Nothing has happened with this lead yet.</p>
      </div>
    );
  }
  return (
    <ol className="space-y-2" aria-label="Lead history">
      {items.map((i) => {
        const icon = i.channel === 'sms' ? <MessageSquare className="w-4 h-4" /> : i.channel === 'voice' ? <Phone className="w-4 h-4" /> : <Activity className="w-4 h-4" />;
        return (
          <li key={i.id} className="bg-slate-950/60 border border-slate-800 rounded-xl px-3 sm:px-4 py-3 flex items-start gap-3">
            <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${ICON_STYLES[i.channel ?? 'none']}`}>{icon}</div>
            <div className="flex-1 min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-sm font-semibold text-slate-100 break-words">{i.title}</span>
                <span className={`text-2xs font-semibold px-2 py-0.5 rounded-full border ${OUTCOME_STYLES[i.outcome]}`}>{OUTCOME_LABELS[i.outcome]}</span>
              </div>
              <div className="text-xs text-slate-400 mt-0.5">{formatDateTime(i.at, { dateStyle: 'medium', timeStyle: 'short' })}</div>
              {i.detail && <p className="text-xs text-slate-300 mt-1.5 leading-relaxed break-words">{i.detail}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
};

export const LeadHistory: React.FC<{ leadId: string }> = ({ leadId }) => {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setItems(null);
    setError(null);
    let alive = true;
    getLeadEvents(leadId)
      .then(({ events }) => { if (alive) setItems(leadHistory(events ?? [])); })
      .catch((e) => { if (alive) setError(messageFor(e)); });
    return () => { alive = false; };
  }, [leadId]);

  if (error) return <div className="p-10 text-center text-xs text-slate-500">Could not load the history: {error}</div>;
  if (!items) return <div className="p-10 text-center text-xs text-slate-500">Loading history…</div>;
  return <LeadHistoryList items={items} />;
};
