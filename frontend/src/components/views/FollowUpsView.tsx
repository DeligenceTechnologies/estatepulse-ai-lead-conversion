import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  ChevronRight,
  GitFork,
  HelpCircle,
  MessageSquare,
  Pencil,
  PhoneCall,
  Plus,
  Search,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { confirmToast } from '../../lib/toast';
import { useAuth } from '../../context/AuthContext';
import { useOpenLead } from '../leads/useOpenLead';
import { messageFor } from '../../lib/api';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { SequenceBuilder } from '../followups/SequenceBuilder';
import { NewSequenceDialog, type NewSequenceStart } from '../followups/NewSequenceDialog';
import {
  archiveSequence,
  listEnrollments,
  listSequences,
  stopEnrollment,
  TRIGGER_LABELS,
  updateSequence,
  type Enrollment,
  type Sequence,
} from '../../utils/sequencesApi';
import { planSummary } from '../../utils/sequenceEditor';
import {
  countByFilter,
  defaultFilter,
  ENROLLMENT_FILTERS,
  inFilter,
  matchesSearch,
  phoneDisplay,
  progressOf,
  progressText,
  sequenceOf,
  statusLine,
  type EnrollmentFilter,
  type Progress,
  type StatusTone,
} from '../../utils/enrollmentList';
import { Button, IconButton } from '../common/Button';
import { LoadError } from '../common/LoadError';
import { PageLoader } from '../common/PageLoader';

/**
 * Nurture sequences and the leads inside them.
 *
 * Nothing is seeded: an office starts with no sequences and builds its own. The counts and enrolments come
 * from `sequence_enrollments` — the same table the runner claims from, so what
 * this screen says and what the runner will do cannot drift apart.
 *
 * Nothing here is manual: a lead joins a sequence by itself when it reaches a
 * situation the sequence has ticked (never reached, warm, cold…), the runner
 * fires the steps, and a lead leaves because of something that happened to
 * them — a reply, a booking, an opt-out, a takeover, or running out of steps.
 * An owner can still take a lead out of a sequence from the table.
 *
 * Delete is the server's archive: the sequence leaves this page and every lead
 * in it stops, but its rows stay, so the table keeps its history.
 *
 * Off is not a pause: the server stops new leads joining an off sequence, but
 * leads already in it go on getting their steps. To stop them, remove them from
 * the table or delete the sequence.
 *
 * Authoring is owner-only server-side. The buttons are hidden from an agent as
 * a courtesy; the 403 is the actual boundary.
 */

/** Status pills: a soft tint, a hairline border, readable text and a dot of one hue. */
const STATUS_STYLES: Record<string, { pill: string; dot: string }> = {
  active: { pill: 'bg-green-500/10 text-green-300 border-green-500/25', dot: 'bg-green-400' },
  processing: { pill: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/25', dot: 'bg-cyan-400' },
  waiting: { pill: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/25', dot: 'bg-cyan-400' },
  paused: { pill: 'bg-amber-500/10 text-amber-300 border-amber-500/25', dot: 'bg-amber-400' },
  completed: { pill: 'bg-slate-500/10 text-slate-300 border-slate-500/25', dot: 'bg-slate-400' },
  stopped: { pill: 'bg-rose-500/10 text-rose-300 border-rose-500/25', dot: 'bg-rose-400' },
  inactive: { pill: 'bg-slate-500/10 text-slate-400 border-slate-500/25', dot: 'bg-slate-500' },
  archived: { pill: 'bg-zinc-500/10 text-zinc-400 border-zinc-500/25', dot: 'bg-zinc-400' },
};

/** What a status reads as. A sequence is "On" or "Off"; an enrolment's words come from enrollmentList. */
const SEQUENCE_STATUS_LABEL: Record<string, string> = { active: 'On', inactive: 'Off', archived: 'Archived' };

const StatusPill: React.FC<{ status: string; label?: string }> = ({ status, label }) => {
  const tone = STATUS_STYLES[status] ?? STATUS_STYLES.completed;
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-2xs font-semibold pl-2 pr-2.5 py-0.5 rounded-full border ${tone.pill}`}
    >
      <span aria-hidden className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} />
      {label ?? status}
    </span>
  );
};

/** The three things to know before building a sequence, in the order they happen. */
const HOW_IT_WORKS = [
  { title: 'A lead joins', text: 'When a lead matches a situation you ticked (never reached, warm, cold…), they join that sequence by themselves.' },
  { title: 'Steps go out', text: 'Texts and AI calls go out one by one, on the days you set.' },
  { title: 'It stops when they respond', text: 'Answering the AI call, booking a meeting or saying STOP ends it. If they text back, the AI replies.' },
];

const HowItWorks: React.FC = () => (
  <ol className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3">
    {HOW_IT_WORKS.map((item, i) => (
      <li key={item.title} className="bg-slate-950/50 border border-slate-800 rounded-xl p-3.5">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
          <span className="w-5 h-5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-2xs flex items-center justify-center">
            {i + 1}
          </span>
          {item.title}
        </div>
        <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">{item.text}</p>
      </li>
    ))}
  </ol>
);

/** How far a lead is through its sequence, as words over one bar segment per step. */
const StepProgress: React.FC<{ progress: Progress; tone: StatusTone }> = ({ progress, tone }) => {
  const { done, total } = progress;
  const fill = tone === 'active' || tone === 'waiting' ? 'bg-emerald-500' : tone === 'paused' ? 'bg-amber-400' : 'bg-slate-500';
  return (
    <div className="min-w-[104px] max-w-[160px]">
      <div className="text-xs text-slate-300 whitespace-nowrap">{progressText(progress)}</div>
      {total !== null && total > 0 && (
        <div aria-hidden className="mt-1.5 flex gap-0.5">
          {total <= 12 ? (
            Array.from({ length: total }, (_, i) => <span key={i} className={`h-1 flex-1 rounded-full ${i < done ? fill : 'bg-slate-800'}`} />)
          ) : (
            <span className="h-1 flex-1 rounded-full bg-slate-800 overflow-hidden">
              <span className={`block h-full ${fill}`} style={{ width: `${Math.round((done / total) * 100)}%` }} />
            </span>
          )}
        </div>
      )}
    </div>
  );
};

/** What the table says when a tab (or a search) has nothing in it. */
const EMPTY_FILTER: Record<EnrollmentFilter, string> = {
  open: 'No leads are in a sequence right now.',
  finished: 'No lead has finished a sequence yet.',
  stopped: 'No lead has stopped early.',
  all: 'No leads in a sequence yet.',
};

/** How often the "Next action" countdown recomputes. */
const COUNTDOWN_TICK_MS = 15_000;

export const FollowUpsView: React.FC = () => {
  // Reads the lead by id: an enrolled lead is often not in the list loaded at startup.
  const openLead = useOpenLead();
  const { can } = useAuth();
  // Editing controls follow the permission the server checks, not the Owner role: a custom
  // role can reach this screen too, and an Owner holds every permission anyway.
  const isOwner = can('automation.update');

  /** The builder: an existing sequence, or a new one from the template (or scratch) picked in the dialog. */
  const [editing, setEditing] = useState<{ sequence: Sequence | null; start?: NewSequenceStart } | null>(null);
  const [picking, setPicking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Null until someone picks a tab: then the table opens on "In progress" when there is any. */
  const [filter, setFilter] = useState<EnrollmentFilter | null>(null);
  const [query, setQuery] = useState('');
  // Drives the "Next action" countdown. See relative().
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(t);
  }, []);

  const fetchSequences = useCallback(() => listSequences(), []);
  const fetchEnrollments = useCallback(() => listEnrollments(), []);

  const sequencesQuery = useLiveQuery<Sequence[]>(fetchSequences, { baseIntervalMs: 15_000 });
  const enrollmentsQuery = useLiveQuery<Enrollment[]>(fetchEnrollments, { baseIntervalMs: 15_000 });

  const sequences = sequencesQuery.data ?? [];
  const enrollments = enrollmentsQuery.data ?? [];

  const refreshAll = () => {
    sequencesQuery.refresh();
    enrollmentsQuery.refresh();
  };

  const create = () => setPicking(true);
  const edit = (sequence: Sequence) => setEditing({ sequence });

  const onDelete = async (seq: Sequence) => {
    // Deleting stops every lead still in it, so the count is stated before the confirm rather than discovered afterwards.
    const running = seq.activeCount + seq.pausedCount;
    const warning = running
      ? `Delete "${seq.name}"? ${running} lead${running === 1 ? ' in it stops' : 's in it stop'} getting it.`
      : `Delete "${seq.name}"?`;
    if (!(await confirmToast(warning, 'Delete'))) return;
    setBusyId(seq.id);
    try {
      await archiveSequence(seq.id);
      toast.success(`Deleted "${seq.name}".`);
      refreshAll();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * On or off from the card, without opening the editor: the same PATCH the editor's switch
   * saves. Switching on is refused by the server when another sequence that is on holds one of
   * its situations; that message is shown as it comes.
   */
  const onToggle = async (seq: Sequence) => {
    const next = seq.status === 'active' ? 'inactive' : 'active';
    setBusyId(seq.id);
    try {
      await updateSequence(seq.id, { status: next });
      toast.success(
        next === 'active'
          ? `“${seq.name}” is on. New leads join it.`
          : `“${seq.name}” is off. No new leads join; leads already in it still get their steps.`,
      );
      refreshAll();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusyId(null);
    }
  };

  const onRemove = async (e: Enrollment) => {
    if (!(await confirmToast(`Remove ${e.leadName} from ${e.sequenceName}?`, 'Remove'))) return;
    setBusyId(e.id);
    try {
      await stopEnrollment(e.id);
      toast.success(`Removed ${e.leadName} from ${e.sequenceName}.`);
      refreshAll();
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setBusyId(null);
    }
  };

  /** A deleted (archived) sequence is not shown; its leads' history stays in the table. */
  const live = sequences.filter((q) => q.status !== 'archived');
  /** Every sequence, deleted ones too, so a row can say how many steps its sequence has and whether it was deleted. */
  const byCode = new Map(sequences.map((q) => [q.code, q]));
  const counts = countByFilter(enrollments);
  const shownFilter = filter ?? defaultFilter(counts);
  const rows = enrollments.filter((e) => inFilter(e, shownFilter) && matchesSearch(e, query));

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Follow-ups</h2>
          <p className="text-xs text-slate-400">Texts and AI calls that keep reaching out on a schedule, for leads who didn’t book the first time.</p>
        </div>
        {isOwner && live.length > 0 && (
          <Button onClick={() => create()} icon={<Plus />}>
            New sequence
          </Button>
        )}
      </div>

      {(sequencesQuery.stale || enrollmentsQuery.stale) && (
        <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5" />
          Showing the last saved data. The latest update failed.
        </div>
      )}

      {/* How it works: open for an office with no sequences yet, one click away for everyone else. */}
      {sequencesQuery.data !== null && (
        <details open={live.length === 0} className="group bg-slate-900/90 border border-slate-800 rounded-2xl shadow-lg px-5 py-4">
          <summary className="cursor-pointer select-none flex items-center gap-2 text-sm font-bold text-white">
            <HelpCircle className="w-4 h-4 text-sky-400" />
            How follow-ups work
            <ChevronRight aria-hidden className="w-4 h-4 text-slate-500 ml-auto transition-transform group-open:rotate-90" />
          </summary>
          <HowItWorks />
        </details>
      )}

      {live.length === 0 &&
        sequencesQuery.data === null &&
        (sequencesQuery.error ? (
          <LoadError
            title="Couldn't load your follow-ups"
            message={sequencesQuery.error}
            onRetry={sequencesQuery.refresh}
            retrying={sequencesQuery.refreshing}
          />
        ) : (
          <PageLoader label="Loading follow-ups" />
        ))}

      {/* No sequences yet: one button to start. Who it is for is the builder's first step. */}
      {live.length === 0 && sequencesQuery.data !== null && (
        <div className="border border-dashed border-slate-800 rounded-2xl py-14 px-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center mx-auto">
            <GitFork className="w-5 h-5 text-emerald-400" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h3 className="text-sm font-bold text-white">No sequences yet</h3>
            <p className="text-xs text-slate-400 leading-relaxed">
              A sequence sends texts and AI calls over days or weeks to leads who need a follow-up. Start from a ready-made template.
            </p>
          </div>
          {isOwner ? (
            <Button onClick={() => create()} icon={<Plus />}>
              Create a sequence
            </Button>
          ) : (
            <p className="text-xs text-slate-500">Ask an owner to set one up.</p>
          )}
        </div>
      )}

      {/* Sequences: one compact card each. The steps are on the card as a row of icons; Edit opens them. */}
      {live.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {live.map((seq) => {
            const on = seq.status === 'active';
            const inProgress = seq.activeCount + seq.pausedCount;
            return (
              <div
                key={seq.id}
                className="bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl flex flex-col hover:border-slate-700 transition-colors"
              >
                <div className="p-4 space-y-3 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-bold text-white truncate min-w-0 pt-0.5">{seq.name}</h3>
                    {isOwner ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={`${seq.name}: ${on ? 'on' : 'off'}`}
                        disabled={busyId === seq.id}
                        onClick={() => void onToggle(seq)}
                        title={on ? 'On: leads join it and get its steps. Click to switch off.' : 'Off: nothing is sent; leads in it wait. Click to switch on.'}
                        className="flex items-center gap-2 text-2xs font-semibold cursor-pointer rounded-lg px-1 py-0.5 shrink-0 disabled:opacity-50 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                      >
                        <span className={on ? 'text-emerald-300' : 'text-slate-400'}>{SEQUENCE_STATUS_LABEL[seq.status]}</span>
                        <span className={`w-9 h-5 rounded-full relative shrink-0 transition-colors ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                        </span>
                      </button>
                    ) : (
                      <StatusPill status={seq.status} label={SEQUENCE_STATUS_LABEL[seq.status]} />
                    )}
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {seq.enrollTriggers.length ? (
                      seq.enrollTriggers.map((t) => (
                        <span key={t} className="text-2xs font-semibold text-slate-300 bg-slate-950 border border-slate-800 rounded-full px-2 py-0.5">
                          {TRIGGER_LABELS[t] ?? t}
                        </span>
                      ))
                    ) : (
                      <span className="text-2xs text-amber-300">No one joins yet. Pick who gets it in Edit.</span>
                    )}
                  </div>

                  {/* The plan at a glance: one icon per step, in order. */}
                  <div>
                    <div className="flex items-center flex-wrap gap-1" aria-hidden>
                      {seq.steps.map((step, i) => {
                        const sms = step.actionType === 'sms';
                        return (
                          <React.Fragment key={step.stepOrder}>
                            {i > 0 && <span className="w-2.5 h-px bg-slate-700" />}
                            <span
                              className={`w-6 h-6 rounded-full border flex items-center justify-center ${
                                sms ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                              }`}
                            >
                              {sms ? <MessageSquare className="w-3 h-3" /> : <PhoneCall className="w-3 h-3" />}
                            </span>
                          </React.Fragment>
                        );
                      })}
                    </div>
                    <p className="text-2xs text-slate-400 mt-1.5">{planSummary(seq.steps)}</p>
                  </div>
                </div>

                <div className="px-4 py-2.5 border-t border-slate-800 flex items-center gap-2">
                  <p className="text-2xs text-slate-400 min-w-0 flex-1 truncate">
                    <span className="font-semibold text-white">{inProgress}</span> in progress
                    <span className="text-slate-600"> · </span>
                    <span className="font-semibold text-white">{seq.completedCount}</span> finished
                  </p>
                  {isOwner && (
                    <>
                      <Button variant="secondary" size="sm" onClick={() => edit(seq)} icon={<Pencil />}>
                        Edit
                      </Button>
                      <IconButton
                        variant="secondary"
                        size="sm"
                        className="hover:text-rose-300!"
                        onClick={() => void onDelete(seq)}
                        loading={busyId === seq.id}
                        title="Delete sequence"
                        aria-label={`Delete ${seq.name}`}
                        icon={<Trash2 />}
                      />
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Enrolments */}
      {(live.length > 0 || enrollments.length > 0) && (
        <section aria-labelledby="leads-in-sequences" className="bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
          <div className="px-5 pt-4 pb-3 border-b border-slate-800 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 id="leads-in-sequences" className="text-sm font-bold text-white">
                  Leads in sequences
                </h3>
                <p className="text-2xs text-slate-400 mt-0.5">Leads join by themselves. Click a lead to open it.</p>
              </div>
              {enrollments.length > 0 && (
                <label className="relative sm:w-64">
                  <span className="sr-only">Search leads in sequences</span>
                  <Search aria-hidden className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={query}
                    onChange={(ev) => setQuery(ev.target.value)}
                    placeholder="Search leads"
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-600"
                  />
                </label>
              )}
            </div>
            {enrollments.length > 0 && (
              <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
                {ENROLLMENT_FILTERS.map((f) => {
                  const on = shownFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setFilter(f.id)}
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold rounded-full border px-3 py-1 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                        on ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      {f.label}
                      <span className={`text-2xs tabular-nums ${on ? 'text-emerald-300/80' : 'text-slate-500'}`}>{counts[f.id]}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {rows.length === 0 ? (
            <div className="text-center py-10 space-y-2">
              <p className="text-xs text-slate-500">
                {enrollmentsQuery.data === null
                  ? 'Loading…'
                  : query.trim() && enrollments.some((e) => inFilter(e, shownFilter))
                    ? `No lead matches “${query.trim()}”.`
                    : EMPTY_FILTER[shownFilter]}
              </p>
              {query.trim() && (
                <Button variant="link" onClick={() => setQuery('')} icon={<X />}>
                  Clear search
                </Button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-2xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="text-left font-semibold pl-4 sm:pl-5 pr-3 py-2.5">Lead</th>
                    <th className="text-left font-semibold px-3 py-2.5 hidden sm:table-cell">Sequence</th>
                    <th className="text-left font-semibold px-3 py-2.5 hidden md:table-cell">Progress</th>
                    <th className="text-left font-semibold px-3 py-2.5">Status</th>
                    <th className="pl-1 pr-3 sm:pr-5 py-2.5">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const seq = sequenceOf(e, byCode);
                    const progress = progressOf(e, seq.total);
                    const line = statusLine(e, now, seq.off);
                    const phone = phoneDisplay(e.leadPhone);
                    const seqName = e.sequenceName ?? 'A deleted sequence';
                    return (
                      <tr
                        key={e.id}
                        onClick={() => void openLead(e.leadId)}
                        className="group border-t border-slate-800 hover:bg-slate-800/40 cursor-pointer transition-colors align-top"
                      >
                        <td className="pl-4 sm:pl-5 pr-3 py-3 min-w-[8.5rem]">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              void openLead(e.leadId);
                            }}
                            className="font-semibold text-slate-100 text-left cursor-pointer hover:text-emerald-300 focus:outline-none focus-visible:underline"
                          >
                            {e.leadName}
                          </button>
                          {phone && <div className="text-2xs text-slate-500 tabular-nums mt-0.5">{phone}</div>}
                          {/* Small screens: the sequence and progress columns fold in here. */}
                          <div className="sm:hidden text-2xs text-slate-400 mt-1">
                            {seqName} · {progressText(progress)}
                          </div>
                        </td>
                        <td className="px-3 py-3 text-slate-300 hidden sm:table-cell">
                          <span className="block">{seqName}</span>
                          {seq.deleted && e.sequenceName && (
                            <span className="inline-block mt-1 text-2xs text-slate-400 bg-slate-500/10 border border-slate-500/25 rounded px-1.5 py-px">
                              Deleted
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3 hidden md:table-cell">
                          <StepProgress progress={progress} tone={line.tone} />
                        </td>
                        <td className="px-3 py-3">
                          <StatusPill status={line.tone} label={line.label} />
                          <div
                            className={`text-2xs mt-1 inline-flex items-center gap-1 w-full ${line.optedOut ? 'text-rose-300' : 'text-slate-400'}`}
                            title={line.title}
                          >
                            {line.optedOut && <Ban aria-hidden className="w-3 h-3 shrink-0" />}
                            {line.detail}
                          </div>
                        </td>
                        <td className="pl-1 pr-3 sm:pr-5 py-3 text-right whitespace-nowrap">
                          <span className="inline-flex items-center gap-1">
                            {isOwner && (e.status === 'active' || e.status === 'paused') && (
                              <IconButton
                                size="sm"
                                className="hover:text-rose-300!"
                                onClick={(ev) => {
                                  ev.stopPropagation();
                                  void onRemove(e);
                                }}
                                disabled={busyId === e.id}
                                aria-label={`Remove ${e.leadName} from this sequence`}
                                title="Remove from this sequence"
                                icon={<XCircle />}
                              />
                            )}
                            <ChevronRight aria-hidden className="hidden sm:block w-4 h-4 text-slate-600 group-hover:text-slate-300 transition-colors" />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {enrollments.length >= 100 && (
                <p className="text-2xs text-slate-500 px-5 py-2.5 border-t border-slate-800">Showing the first {enrollments.length} leads.</p>
              )}
            </div>
          )}
        </section>
      )}

      {picking && (
        <NewSequenceDialog
          sequences={live}
          onClose={() => setPicking(false)}
          onStart={(start) => {
            setPicking(false);
            setEditing({ sequence: null, start });
          }}
        />
      )}

      {editing && (
        <SequenceBuilder
          sequence={editing.sequence}
          start={editing.start}
          sequences={sequences}
          onClose={() => setEditing(null)}
          onSaved={refreshAll}
        />
      )}
    </div>
  );
};
