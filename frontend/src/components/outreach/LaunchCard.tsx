import React, { useState } from 'react';
import { CalendarCheck, CalendarClock, ChevronDown, ChevronUp, ClipboardCheck, FileSpreadsheet, PhoneCall, Plug, Rocket, Users } from 'lucide-react';
import { toast } from 'react-toastify';
import {
  cancelOutreachBatch,
  rescheduleOutreachBatch,
  startLabel,
  upcoming,
  wallClockNow,
  type LaunchLeadFilter,
  type OutreachBatch,
  type OutreachBatchStatus,
} from '../../utils/outreachApi';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { errorText } from '../common/SheetModal';
import { Button } from '../common/Button';
import { LaunchLeads } from './LaunchLeads';

const BADGE: Record<OutreachBatchStatus, [string, string]> = {
  pending: ['Scheduled', 'bg-sky-500/15 text-sky-300 border-sky-500/30'],
  running: ['Running', 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'],
  completed: ['Finished', 'bg-slate-700/40 text-slate-300 border-slate-600'],
  cancelled: ['Canceled', 'bg-rose-500/10 text-rose-300 border-rose-500/30'],
};

const field = 'bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-2xs text-white focus:outline-none focus:border-emerald-600';

/** The launch's name: where its leads came from. */
export function sourceOf(source: OutreachBatch['source']): { title: string; via: string; icon: React.ElementType } {
  switch (source.kind) {
    case 'file':
      return { title: source.name ?? 'Uploaded file', via: 'File upload', icon: FileSpreadsheet };
    case 'import_review':
      return { title: source.name ?? 'Import Review', via: 'Approved in Import Review', icon: ClipboardCheck };
    case 'app':
      return { title: source.name ?? 'Connected app', via: 'Connected app', icon: Plug };
    case 'needs_review':
      return { title: 'Leads → Needs review', via: 'Approved in Needs review', icon: ClipboardCheck };
    case 'saved':
      return { title: 'Leads → Saved only', via: 'Started from Saved only', icon: Users };
    default:
      return { title: 'Bulk outreach', via: 'Launched before launches were named', icon: Rocket };
  }
}

/**
 * What came of the launch's leads, in the order a person reads them: the good news first. The bar's
 * segments add up to the whole launch; each count below wears its segment's colour and opens that list.
 */
const parts = (p: OutreachBatch['progress']) =>
  [
    { key: 'talked', label: 'Talked', n: p.talked, color: 'bg-emerald-500', hint: 'The AI had a conversation with the lead' },
    { key: 'voicemail', label: 'Voicemail', n: p.voicemail, color: 'bg-sky-500', hint: 'The call went to voicemail' },
    { key: 'no_answer', label: 'No answer', n: p.noAnswer, color: 'bg-amber-400', hint: 'Nobody picked up, the line was busy, or the call was declined' },
    { key: 'failed', label: 'Failed', n: p.failed, color: 'bg-rose-500', hint: 'The call could not be made: a wrong or dead number, or a phone network error' },
    { key: 'texted', label: 'Texted', n: p.texted, color: 'bg-violet-500', hint: 'Texted first, the call has not happened yet' },
    { key: 'waiting', label: 'Waiting', n: p.waiting, color: 'bg-slate-400', hint: 'Waiting for the start time, the lead’s contact hours or a free call line, or on a call right now' },
    { key: 'skipped', label: 'Skipped', n: p.skipped + p.held, color: 'bg-slate-500', hint: 'Not contacted: do not contact, no phone to call, already being worked, or moved on before their turn' },
    { key: 'cancelled', label: 'Canceled', n: p.cancelled, color: 'bg-slate-600', hint: 'Not called because the launch was canceled' },
    { key: 'removed', label: 'Deleted', n: p.removed, color: 'bg-slate-700', hint: 'Leads deleted since the launch' },
  ] as const;

/** Counts a person always sees, even at zero; the rest show up only when they happen. */
const ALWAYS = new Set(['talked', 'voicemail', 'no_answer', 'failed', 'waiting']);

/** One launch on the Outreach page: where it came from, when it starts, what came of its leads, and moving or cancelling it. */
/**
 * The badge. A launch counts as "completed" once every lead is handed to the caller, not once the calls are
 * made: while any lead still waits it says Calling, or, with no phone line to call from, what it waits for;
 * while a lead that was already texted or called still has steps to come it says In progress.
 */
export function launchBadge(b: Pick<OutreachBatch, 'status' | 'progress'>, noLine: boolean): [string, string] {
  const waiting = b.progress.waiting > 0;
  if ((b.status === 'completed' || b.status === 'running') && waiting && noLine)
    return ['Waiting for a phone number', 'bg-amber-500/15 text-amber-300 border-amber-500/30'];
  if (b.status === 'completed' && waiting) return ['Calling', BADGE.running[1]];
  // Nobody waits for a first contact, but some leads still have steps to come (a call after the first text, a retry).
  if (b.status === 'completed' && (b.progress.inProgress ?? 0) > 0) return ['In progress', BADGE.running[1]];
  return BADGE[b.status];
}

export const LaunchCard: React.FC<{ batch: OutreachBatch; canChange: boolean; onChanged: () => void; noLine?: boolean }> = ({
  batch: b,
  canChange,
  onChanged,
  noLine = false,
}) => {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState<null | 'cancel' | 'reschedule'>(null);
  const [editing, setEditing] = useState(false);
  const [when, setWhen] = useState({ date: '', time: '', timeZone: b.timeZone });
  const [open, setOpen] = useState<LaunchLeadFilter | null>(null);

  const [label, cls] = launchBadge(b, noLine);
  const src = sourceOf(b.source);
  const Icon = src.icon;
  const p = b.progress;
  const list = parts(p);
  const whole = Math.max(1, list.reduce((sum, x) => sum + x.n, 0));
  const due = b.status === 'pending' && Date.parse(b.startAt) <= Date.now();
  const now = wallClockNow(when.timeZone);
  const today = now.slice(0, 10);
  const past = `${when.date} ${when.time}` <= now;
  /** Same rule as the launch picker: a zone or today picked moves a past time up to now; a typed time is flagged instead. */
  const move = (patch: Partial<typeof when>) => setWhen(upcoming({ ...when, ...patch }));

  /** The editor opens on the launch's own start, or the earliest start once that has passed. */
  const startEditing = () => {
    const [date, time] = wallClockNow(b.timeZone, new Date(b.startAt)).split(' ');
    setWhen(upcoming({ date, time, timeZone: b.timeZone }));
    setEditing(true);
  };

  const cancel = async () => {
    if (!armed) return setArmed(true);
    setArmed(false);
    setBusy('cancel');
    try {
      const r = await cancelOutreachBatch(b.id);
      const n = r.notStarted + r.repaused;
      toast.success(`Launch canceled. ${n} lead${n === 1 ? '' : 's'} will not be called and ${n === 1 ? 'is' : 'are'} back in Leads → Saved only.`);
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const reschedule = async () => {
    setBusy('reschedule');
    try {
      const r = await rescheduleOutreachBatch(b.id, when);
      toast.success(`Launch moved to ${startLabel(r.startAt, r.timeZone)}.`);
      setEditing(false);
      onChanged();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const timing = b.startedAt
    ? `started ${startLabel(b.startedAt, b.timeZone)}`
    : `${b.status === 'pending' ? 'starts' : 'was set for'} ${startLabel(b.startAt, b.timeZone)}`;

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3">
      <div className="flex flex-wrap items-start gap-3">
        <span className="w-9 h-9 rounded-xl bg-slate-800 flex items-center justify-center shrink-0">
          <Icon className="w-4 h-4 text-slate-300" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-white truncate max-w-full" title={src.title}>
              {src.title}
            </h3>
            <span className={`text-2xs font-bold uppercase px-2 py-0.5 rounded-full border ${cls}`}>{label}</span>
            {p.booked > 0 && (
              <span className="inline-flex items-center gap-1 text-2xs font-bold px-2 py-0.5 rounded-full border bg-emerald-500/15 text-emerald-300 border-emerald-500/30">
                <CalendarCheck className="w-3 h-3" aria-hidden="true" />
                {p.booked} booked
              </span>
            )}
          </div>
          <p className="text-2xs text-slate-500 mt-0.5">
            {b.mode === 'now' ? (
              <PhoneCall className="inline w-3 h-3 mr-1 -mt-0.5 text-emerald-400" aria-hidden="true" />
            ) : (
              <CalendarClock className="inline w-3 h-3 mr-1 -mt-0.5 text-sky-400" aria-hidden="true" />
            )}
            {b.total} lead{b.total === 1 ? '' : 's'} · {src.via} · {b.mode === 'now' ? 'Start now' : 'Scheduled'}, {timing}
            {due && ' · waiting for contact hours or a free call line'}
          </p>
        </div>
        {canChange && (b.status === 'pending' || b.status === 'running') && (
          <div className="flex items-center gap-2">
            {b.status === 'pending' && !editing && (
              <Button variant="secondary" size="sm" onClick={startEditing} disabled={busy !== null}>
                Reschedule
              </Button>
            )}
            <Button
              variant={armed ? 'danger' : 'danger-soft'}
              size="sm"
              onClick={() => void cancel()}
              onBlur={() => setArmed(false)}
              disabled={busy !== null && busy !== 'cancel'}
              loading={busy === 'cancel'}
              title="Leads not called yet are not called, and go back to Leads → Saved only"
            >
              {armed ? 'Click again to cancel' : 'Cancel'}
            </Button>
          </div>
        )}
      </div>

      {editing && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="date"
            value={when.date}
            min={today}
            onChange={(e) => (e.target.value === today ? move({ date: e.target.value }) : setWhen({ ...when, date: e.target.value }))}
            className={field}
            aria-label="New date"
          />
          <input
            type="time"
            value={when.time}
            min={when.date === today ? now.slice(11) : undefined}
            onChange={(e) => setWhen({ ...when, time: e.target.value })}
            className={field}
            aria-label="New time"
          />
          <TimezoneSelect value={when.timeZone} onChange={(timeZone) => move({ timeZone })} size="xs" shape="py-1 rounded-lg" className="w-[14rem] max-w-full" />
          <Button size="sm" onClick={() => void reschedule()} disabled={(busy !== null && busy !== 'reschedule') || past} loading={busy === 'reschedule'}>
            Save
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setEditing(false)} disabled={busy !== null}>
            Keep
          </Button>
          {past && <span className="text-2xs text-rose-300">That time has already passed.</span>}
        </div>
      )}

      <div className="flex h-2 rounded-full overflow-hidden bg-slate-800" role="img" aria-label={list.map((x) => `${x.n} ${x.label.toLowerCase()}`).join(', ')}>
        {list.map((x) => (x.n > 0 ? <div key={x.key} className={x.color} style={{ width: `${(x.n / whole) * 100}%` }} title={`${x.n} ${x.label.toLowerCase()}`} /> : null))}
      </div>
      <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
        {list
          .filter((x) => ALWAYS.has(x.key) || x.n > 0)
          .map((x) => {
            // Deleted leads are gone: nothing to list.
            const filter = x.key === 'removed' ? null : (x.key as LaunchLeadFilter);
            const active = open !== null && open === filter;
            return (
              <button
                key={x.key}
                type="button"
                title={x.hint}
                disabled={!filter || x.n === 0}
                onClick={() => setOpen(active ? null : filter)}
                className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-2xs transition-colors ${
                  active ? 'bg-slate-800 text-white' : 'text-slate-400'
                } ${filter && x.n > 0 ? 'hover:bg-slate-800/70 hover:text-white cursor-pointer' : 'cursor-default'}`}
              >
                <span className={`w-2 h-2 rounded-full ${x.color}`} aria-hidden="true" />
                <span className="text-slate-100 font-semibold tabular-nums">{x.n}</span> {x.label}
              </button>
            );
          })}
        <div className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setOpen(open ? null : 'all')}
          icon={open ? <ChevronUp /> : <ChevronDown />}
          aria-expanded={open !== null}
        >
          {open ? 'Hide leads' : 'View leads'}
        </Button>
      </div>

      {open && <LaunchLeads batch={b} filter={open} onFilter={setOpen} />}
    </div>
  );
};
