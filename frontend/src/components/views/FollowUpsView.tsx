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
import { EnrollmentDrawer } from '../followups/EnrollmentDrawer';
import { StatusPill, StepProgress } from '../followups/EnrollmentParts';
import { AddToSequence } from '../followups/AddToSequence';
import { startTodayLabel } from '../followups/LaunchDialog';
import {
  archiveSequence,
  getSenderReadiness,
  listEnrollments,
  listNotRunning,
  listSequences,
  matchingLeads,
  readinessNotice,
  sequencePhase,
  startMatchingLeads,
  stopEnrollment,
  stopReasonLabel,
  TRIGGER_LABELS,
  updateSequence,
  type Enrollment,
  type NotRunningLead,
  type SenderReadiness,
  type Sequence,
  type SequenceOption,
} from '../../utils/sequencesApi';
import { Link, useSearchParams } from 'react-router-dom';
import { pathForView } from '../../context/AppContext';
import { canOpenView } from '../../lib/access';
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
 * situation the sequence has ticked (no response, warm, cold…), the runner
 * fires the steps, and a lead leaves because of something that happened to
 * them — a reply, a booking, an opt-out, a takeover, or running out of steps.
 * An owner can still take a lead out of a sequence from the table.
 *
 * Delete is the server's archive: the sequence leaves this page and every lead
 * in it stops, but its rows stay, so the table keeps its history.
 *
 * A sequence is a Draft until it is launched (in the builder), then Live. The
 * card's switch pauses a live one: no new leads join and the leads in it wait,
 * carrying on when it is switched back to Live. A draft has no switch: it goes
 * live through the builder's Launch, which asks who starts.
 *
 * Authoring is owner-only server-side. The buttons are hidden from an agent as
 * a courtesy; the 403 is the actual boundary.
 */

/** What a sequence's phase reads as; an enrolment's words come from enrollmentList. */
const PHASE_LABEL = { live: 'Live', paused: 'Paused', draft: 'Draft' } as const;
const PHASE_PILL = { live: 'active', paused: 'paused', draft: 'inactive' } as const;

/** The three things to know before building a sequence, in the order they happen. */
const HOW_IT_WORKS = [
  { title: 'A lead joins', text: 'When a lead matches a situation you ticked (no response, warm, cold…), they join that sequence by themselves.' },
  { title: 'Steps go out', text: 'Texts and AI calls go out one by one, on the days you set.' },
  { title: 'It stops when they talk, book or say STOP', text: 'Talking on an AI call, booking a meeting or replying STOP ends it. If they text back, the AI answers and the next step waits.' },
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

/** What the table says when a tab (or a search) has nothing in it. */
const EMPTY_FILTER: Record<EnrollmentFilter, string> = {
  open: 'No leads are in a sequence right now.',
  finished: 'No lead has finished a sequence yet.',
  stopped: 'No lead has stopped early.',
  all: 'No leads in a sequence yet.',
};

/** What a lead in Follow-up with nothing running last had, in a few words. */
function lastSequenceText(l: NotRunningLead): string {
  if (!l.last) return 'Never in a sequence';
  const name = l.last.sequenceName ?? 'A deleted sequence';
  if (l.last.status === 'completed') return `${name}: finished`;
  return `${name}: ${stopReasonLabel(l.last.reason ?? 'stopped').toLowerCase()}`;
}

/** Name or phone, as the main table searches. */
const idleMatches = (l: NotRunningLead, query: string) => matchesSearch({ leadName: l.leadName, leadPhone: l.leadPhone, sequenceName: l.last?.sequenceName ?? null }, query);

/**
 * Follow-ups → Not in a sequence: leads in Follow-up with nothing running (their sequence was deleted
 * or they were removed, none fits what they said, or it ended and the office keeps them in
 * Follow-up). Each can be added to a live sequence from here; a click on the row opens the lead.
 */
const NotInSequenceList: React.FC<{
  rows: NotRunningLead[];
  total: number;
  loading: boolean;
  /** The first load failed: says so with a Retry, instead of "Loading…" until the next poll. */
  error: string | null;
  onRetry: () => void;
  query: string;
  onClearSearch: () => void;
  options: SequenceOption[];
  canAdd: boolean;
  onOpenLead: (leadId: string) => void;
  onAdded: () => void;
}> = ({ rows, total, loading, error, onRetry, query, onClearSearch, options, canAdd, onOpenLead, onAdded }) => {
  if (loading && error) {
    return (
      <div className="text-center py-10 space-y-2">
        <p className="text-xs text-rose-300">Couldn’t load this list: {error}</p>
        <Button variant="link" onClick={onRetry}>
          Try again
        </Button>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="text-center py-10 space-y-2">
        <p className="text-xs text-slate-500">
          {loading ? 'Loading…' : query.trim() && total > 0 ? `No lead matches “${query.trim()}”.` : 'Every lead in Follow-up is in a sequence or has a callback set.'}
        </p>
        {query.trim() && (
          <Button variant="link" onClick={onClearSearch} icon={<X />}>
            Clear search
          </Button>
        )}
      </div>
    );
  }
  return (
    <div>
      <p className="text-2xs text-slate-400 px-4 sm:px-5 py-2.5 border-b border-slate-800 leading-relaxed">
        In Follow-up, but nothing is running for them: no sequence and no callback set.{' '}
        {canAdd ? 'Add them to a sequence, or open the lead to reach out yourself.' : 'Open a lead to reach out, or ask an owner to add them to a sequence.'}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-2xs text-slate-400 bg-slate-950/60">
            <tr>
              <th className="text-left font-semibold pl-4 sm:pl-5 pr-3 py-2.5">Lead</th>
              <th className="text-left font-semibold px-3 py-2.5 hidden sm:table-cell">Situation</th>
              <th className="text-left font-semibold px-3 py-2.5 hidden md:table-cell">Last sequence</th>
              <th className="pl-1 pr-3 sm:pr-5 py-2.5">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((l) => {
              const phone = phoneDisplay(l.leadPhone);
              const situation = l.situation ? (TRIGGER_LABELS[l.situation] ?? l.situation) : '—';
              return (
                <tr key={l.leadId} onClick={() => onOpenLead(l.leadId)} className="group border-t border-slate-800 hover:bg-slate-800/40 cursor-pointer transition-colors align-top">
                  <td className="pl-4 sm:pl-5 pr-3 py-3 min-w-[8.5rem]">
                    <button
                      type="button"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onOpenLead(l.leadId);
                      }}
                      aria-label={`Open ${l.leadName}`}
                      className="font-semibold text-slate-100 text-left cursor-pointer hover:text-emerald-300 focus:outline-none focus-visible:underline"
                    >
                      {l.leadName}
                    </button>
                    {l.paused && (
                      <span className="ml-1.5 inline-block text-2xs text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded px-1.5 py-px align-middle">Paused</span>
                    )}
                    {l.needsReview && (
                      <span className="ml-1.5 inline-block text-2xs text-sky-300 bg-sky-500/10 border border-sky-500/25 rounded px-1.5 py-px align-middle">In Needs review</span>
                    )}
                    {phone && <div className="text-2xs text-slate-500 tabular-nums mt-0.5">{phone}</div>}
                    {/* Small screens: the situation and last sequence fold in here. */}
                    <div className="md:hidden text-2xs text-slate-400 mt-1">
                      <span className="sm:hidden">{situation} · </span>
                      {lastSequenceText(l)}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-slate-300 hidden sm:table-cell">{situation}</td>
                  <td className="px-3 py-3 text-slate-400 hidden md:table-cell">{lastSequenceText(l)}</td>
                  <td className="pl-1 pr-3 sm:pr-5 py-3 text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      {/* Waiting for review: Approve on its page decides (it may put the lead back by itself), so the
                          choice is made in one place. */}
                      {l.needsReview ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onOpenLead(l.leadId);
                          }}
                          title="Waiting in Needs review: approve it on its page"
                        >
                          Review
                        </Button>
                      ) : (
                        canAdd && <AddToSequence leadId={l.leadId} leadName={l.leadName} options={options} suggestedId={l.suggestedId} paused={l.paused} onAdded={onAdded} />
                      )}
                      <ChevronRight aria-hidden className="hidden sm:block w-4 h-4 text-slate-600 group-hover:text-slate-300 transition-colors" />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {total > rows.length && !query.trim() && (
          <p className="text-2xs text-slate-500 px-5 py-2.5 border-t border-slate-800">
            Showing {rows.length} of {total} leads, most recently changed first.
          </p>
        )}
      </div>
    </div>
  );
};

/** How often the "Next action" countdown recomputes. */
const COUNTDOWN_TICK_MS = 15_000;

export const FollowUpsView: React.FC = () => {
  // Reads the lead by id: an enrolled lead is often not in the list loaded at startup.
  const openLead = useOpenLead();
  const { can, access } = useAuth();
  // Editing controls follow the permission the server checks, not the Owner role: a custom
  // role can reach this screen too, and an Owner holds every permission anyway.
  // Each action behind its own Follow-ups permission; the server checks the same.
  const canCreate = can('followup.create');
  const canEdit = can('followup.edit');
  const canDelete = can('followup.delete');

  /** The builder: an existing sequence, or a new one (which opens on the start page). */
  const [editing, setEditing] = useState<{ sequence: Sequence | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** Null until someone picks a tab: then the table opens on "In progress" when there is any. */
  const [filter, setFilter] = useState<EnrollmentFilter | null>(null);
  /** The "Not in a sequence" tab: leads in Follow-up with nothing running, instead of enrolments. */
  const [idleView, setIdleView] = useState(false);
  // The lead whose steps are open in the side panel, kept in the address: a refresh keeps it open and Back closes it.
  const [params, setParams] = useSearchParams();
  // Not `lead`: AppContext opens a lead's details for ?lead= on any page.
  const stepsOf = params.get('steps');
  const openSteps = (id: string) =>
    setParams((p) => {
      const next = new URLSearchParams(p);
      next.set('steps', id);
      return next;
    });
  const closeSteps = useCallback(
    () =>
      setParams(
        (p) => {
          const next = new URLSearchParams(p);
          next.delete('steps');
          return next;
        },
        { replace: true },
      ),
    [setParams],
  );
  const [query, setQuery] = useState('');
  // Drives the "Next action" countdown. See relative().
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(t);
  }, []);

  const fetchSequences = useCallback(() => listSequences(), []);
  const fetchEnrollments = useCallback(() => listEnrollments(), []);

  const fetchReadiness = useCallback(() => getSenderReadiness(), []);
  const fetchIdle = useCallback(() => listNotRunning(100), []);

  const sequencesQuery = useLiveQuery<Sequence[]>(fetchSequences, { baseIntervalMs: 15_000 });
  const enrollmentsQuery = useLiveQuery<Enrollment[]>(fetchEnrollments, { baseIntervalMs: 15_000 });
  // Whether texts and AI calls can go out at all: the banner says why leads wait, and where to fix it.
  const readinessQuery = useLiveQuery<SenderReadiness>(fetchReadiness, { baseIntervalMs: 60_000 });
  // Leads in Follow-up with nothing running: none of them may wait unseen.
  const idleQuery = useLiveQuery<{ total: number; leads: NotRunningLead[] }>(fetchIdle, { baseIntervalMs: 30_000 });
  const notice = readinessNotice(readinessQuery.data);

  const sequences = sequencesQuery.data ?? [];
  const enrollments = enrollmentsQuery.data ?? [];

  const refreshAll = () => {
    sequencesQuery.refresh();
    enrollmentsQuery.refresh();
    readinessQuery.refresh();
    idleQuery.refresh();
  };

  const create = () => setEditing({ sequence: null });
  const edit = (sequence: Sequence) => setEditing({ sequence });

  const onDelete = async (seq: Sequence) => {
    // Deleting stops every lead still in it, so the count is stated before the confirm rather than discovered afterwards.
    const running = seq.activeCount + seq.pausedCount;
    const warning = running
      ? `Delete "${seq.name}"? ${running} lead${running === 1 ? ' in it stops' : 's in it stop'} getting it and ${running === 1 ? 'moves' : 'move'} to Needs review, so an agent decides what's next.`
      : `Delete "${seq.name}"?`;
    if (!(await confirmToast(warning, 'Delete'))) return;
    setBusyId(seq.id);
    try {
      const { stoppedEnrollments: stopped } = await archiveSequence(seq.id);
      toast.success(
        stopped
          ? `Deleted "${seq.name}". ${stopped} lead${stopped === 1 ? '' : 's'} moved to Needs review.`
          : `Deleted "${seq.name}".`,
      );
      refreshAll();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusyId(null);
    }
  };

  /**
   * Pause or resume a sequence that was launched, from the card. Going live again is refused by
   * the server when another live sequence holds one of its categories; that message is shown as
   * it comes.
   */
  const onToggle = async (seq: Sequence) => {
    const next = seq.status === 'active' ? 'inactive' : 'active';
    setBusyId(seq.id);
    try {
      await updateSequence(seq.id, { status: next });
      toast.success(
        next === 'active'
          ? `“${seq.name}” is live again. New leads join it, and leads in it carry on.`
          : `“${seq.name}” is paused. No new leads join, and leads in it wait until it is live again.`,
      );
      refreshAll();
      if (next === 'active') void offerWaitingLeads(seq);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusyId(null);
    }
  };

  // Leads that landed in its categories while it was off never join by themselves (they join when they
  // land, S1): back on, it offers to start them, as Launch does.
  const offerWaitingLeads = async (seq: Sequence) => {
    try {
      const matching = await matchingLeads(seq.enrollTriggers, seq.id);
      const offer = startTodayLabel(matching);
      if (!offer.available) return;
      if (!(await confirmToast(`${offer.text.replace(/^Also start/, 'Start')}? They are in Follow-up with no sequence running for them. They begin at its first step, in their contact hours.`, 'Start them')))
        return;
      const r = await startMatchingLeads(seq.id);
      toast.success(r.enrolled > 0 ? `Started ${r.enrolled} ${r.enrolled === 1 ? 'lead' : 'leads'} on “${seq.name}”.` : 'No lead could start: they are already in a sequence or cannot be contacted.');
      refreshAll();
    } catch (e) {
      toast.error(messageFor(e));
    }
  };

  const onRemove = async (e: Enrollment) => {
    if (
      !(await confirmToast(
        `Remove ${e.leadName} from ${e.sequenceName ?? 'this sequence'}? Nothing more from it goes out. The lead stays in Follow-up, listed under "Not in a sequence", where you can add them to another.`,
        'Remove',
      ))
    )
      return;
    setBusyId(e.id);
    try {
      await stopEnrollment(e.id);
      toast.success(`Removed ${e.leadName} from ${e.sequenceName ?? 'the sequence'}.`);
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
  const idle = idleQuery.data;
  const idleTotal = idle?.total ?? 0;
  const idleRows = (idle?.leads ?? []).filter((l) => idleMatches(l, query));
  // The tab is offered while there is someone in it, and stays while it is open (so adding the last one does not snap away).
  const showIdleTab = idleTotal > 0 || idleView;
  const options: SequenceOption[] = sequences
    .filter((q) => q.status === 'active' && q.steps.length > 0)
    .map((q) => ({ id: q.id, name: q.name, triggers: q.enrollTriggers }));

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Follow-ups</h2>
          <p className="text-xs text-slate-400">Texts and AI calls that keep reaching out on a schedule, for leads who didn’t book the first time.</p>
        </div>
        {canCreate && live.length > 0 && (
          <Button onClick={() => create()} icon={<Plus />}>
            New sequence
          </Button>
        )}
      </div>

      {/* The office cannot send at all: every lead in a sequence waits, so it is said once, here, with where to fix it. */}
      {notice && (live.length > 0 || enrollments.length > 0) && (
        <div role="status" className="flex items-start gap-2.5 text-xs text-amber-100 bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3">
          <AlertTriangle aria-hidden className="w-4 h-4 text-amber-400 shrink-0 mt-px" />
          <p className="leading-relaxed">
            {notice.text}{' '}
            {notice.fix &&
              // Only a link to a page this person may open; anyone else is told who can fix it.
              (canOpenView(notice.fix, access) ? (
                <Link to={pathForView(notice.fix)} className="font-semibold text-amber-200 underline underline-offset-2 hover:text-white">
                  {notice.fix === 'ai_settings' ? 'Open Call Assistant' : 'Open Plans & Billing'}
                </Link>
              ) : (
                <span className="text-amber-200">Ask an admin of your office to fix it.</span>
              ))}
          </p>
        </div>
      )}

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
              A sequence sends texts and AI calls over days or weeks to leads who need a follow-up. Start from scratch or pick a playbook.
            </p>
          </div>
          {canCreate ? (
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
            const phase = sequencePhase(seq);
            const inProgress = seq.activeCount + seq.pausedCount;
            return (
              <div
                key={seq.id}
                className="bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl flex flex-col hover:border-slate-700 transition-colors"
              >
                <div className="p-4 space-y-3 flex-1">
                  <div className="flex items-start justify-between gap-3">
                    <h3 className="text-sm font-bold text-white truncate min-w-0 pt-0.5">{seq.name}</h3>
                    {canEdit && phase !== 'draft' ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={`${seq.name}: ${on ? 'live' : 'paused'}`}
                        disabled={busyId === seq.id}
                        onClick={() => void onToggle(seq)}
                        title={on ? 'Live: leads join it and get its steps. Click to pause.' : 'Paused: nothing is sent; leads in it wait. Click to make it live again.'}
                        className="flex items-center gap-2 text-2xs font-semibold cursor-pointer rounded-lg px-1 py-0.5 shrink-0 disabled:opacity-50 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                      >
                        <span className={on ? 'text-emerald-300' : 'text-slate-400'}>{PHASE_LABEL[phase]}</span>
                        <span className={`w-9 h-5 rounded-full relative shrink-0 transition-colors ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                          <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent shadow transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                        </span>
                      </button>
                    ) : (
                      <StatusPill status={PHASE_PILL[phase]} label={PHASE_LABEL[phase]} />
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
                      <span className="text-2xs text-amber-300">No one joins yet. Pick who gets it in {phase === 'draft' ? 'the builder' : 'Edit'}.</span>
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
                  {canEdit && (
                    <Button variant="secondary" size="sm" onClick={() => edit(seq)} icon={<Pencil />}>
                      {phase === 'draft' ? 'Continue' : 'Edit'}
                    </Button>
                  )}
                  {canDelete && (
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
                <p className="text-2xs text-slate-400 mt-0.5">Leads join by themselves. Click a lead to see its steps.</p>
              </div>
              {(enrollments.length > 0 || showIdleTab) && (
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
            {(enrollments.length > 0 || showIdleTab) && (
              <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
                {ENROLLMENT_FILTERS.map((f) => {
                  const on = !idleView && shownFilter === f.id;
                  return (
                    <button
                      key={f.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => {
                        setIdleView(false);
                        setFilter(f.id);
                      }}
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold rounded-full border px-3 py-1 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                        on ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-300' : 'border-slate-800 text-slate-400 hover:text-slate-200 hover:border-slate-700'
                      }`}
                    >
                      {f.label}
                      <span className={`text-2xs tabular-nums ${on ? 'text-emerald-300/80' : 'text-slate-500'}`}>{counts[f.id]}</span>
                    </button>
                  );
                })}
                {showIdleTab && (
                  <button
                    type="button"
                    aria-pressed={idleView}
                    onClick={() => setIdleView(true)}
                    title="Leads in Follow-up with nothing running: no sequence and no callback ahead"
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold rounded-full border px-3 py-1 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                      idleView ? 'bg-amber-500/10 border-amber-500/40 text-amber-300' : 'border-amber-500/30 text-amber-300/90 hover:text-amber-200 hover:border-amber-500/50'
                    }`}
                  >
                    Not in a sequence
                    <span className={`text-2xs tabular-nums ${idleView ? 'text-amber-300/80' : 'text-amber-400/70'}`}>{idleTotal}</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {idleView ? (
            <NotInSequenceList
              rows={idleRows}
              total={idleTotal}
              loading={idle === null}
              error={idleQuery.error}
              onRetry={idleQuery.refresh}
              query={query}
              onClearSearch={() => setQuery('')}
              options={options}
              canAdd={canEdit}
              onOpenLead={(leadId) => void openLead(leadId)}
              onAdded={refreshAll}
            />
          ) : rows.length === 0 ? (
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
                        onClick={() => openSteps(e.id)}
                        className="group border-t border-slate-800 hover:bg-slate-800/40 cursor-pointer transition-colors align-top"
                      >
                        <td className="pl-4 sm:pl-5 pr-3 py-3 min-w-[8.5rem]">
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.stopPropagation();
                              openSteps(e.id);
                            }}
                            aria-label={`See ${e.leadName}'s steps in ${seqName}`}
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
                            {canEdit && (e.status === 'active' || e.status === 'paused') && (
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

      {stepsOf && (
        <EnrollmentDrawer
          key={stepsOf}
          id={stepsOf}
          row={enrollments.find((x) => x.id === stepsOf) ?? null}
          now={now}
          isOff={(code) => (code ? byCode.get(code)?.status === 'inactive' : false)}
          onRemove={canEdit ? onRemove : undefined}
          onOpenLead={(leadId) => {
            closeSteps();
            void openLead(leadId);
          }}
          onClose={closeSteps}
        />
      )}

      {editing && <SequenceBuilder sequence={editing.sequence} sequences={sequences} onClose={() => setEditing(null)} onSaved={refreshAll} />}
    </div>
  );
};
