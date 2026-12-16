import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Archive, GitFork, MessageSquare, Pencil, PhoneCall, Plus, UserPlus, XCircle } from 'lucide-react';
import { toast } from 'react-toastify';
import { confirmToast } from '../../lib/toast';
import { useAuth } from '../../context/AuthContext';
import { useOpenLead } from '../leads/useOpenLead';
import { messageFor } from '../../lib/api';
import { useLiveQuery } from '../../lib/useLiveQuery';
import { EnrollLeadsModal } from '../modals/EnrollLeadsModal';
import { SequenceEditorModal } from '../modals/SequenceEditorModal';
import {
  archiveSequence,
  getSequenceSending,
  listEnrollments,
  listSequences,
  stopEnrollment,
  TRIGGER_LABELS,
  type EnrollTrigger,
  type Enrollment,
  type Sequence,
} from '../../utils/sequencesApi';
import { Button, IconButton } from '../common/Button';

/**
 * Follow-up sequences and the leads in them.
 *
 * Kept to what an office acts on: which sequences exist and who they catch, who is in one now
 * and what goes out next, and why someone left. Contact hours and limits are edited only on
 * AI Settings; the runner reads the same saved setting, so nothing here needs to repeat them.
 * The counts and enrolments come from `sequence_enrollments`, the table the runner claims from,
 * so what this page says and what the runner does cannot drift apart.
 *
 * Authoring is owner-only server-side. The buttons are hidden from an agent as a courtesy;
 * the 403 is the actual boundary.
 */

const DAY = 1440;

/** Why a lead left a sequence, in the words an office uses. Anything unknown is humanized. */
const STOP_REASONS: Record<string, string> = {
  lead_replied: 'Replied',
  lead_talked: 'Talked on a call',
  appointment_booked: 'Booked a meeting',
  opted_out: 'Opted out',
  consent_revoked: 'Withdrew consent',
  agent_takeover: 'Agent took over',
  callback_requested: 'Asked for a callback',
  removed_by_user: 'Removed by you',
  sequence_archived: 'Sequence archived',
  lead_deleted: 'Lead deleted',
  number_not_allowed: 'Number can’t be contacted',
  failed: 'Couldn’t send',
  lead_interested: 'Became interested',
  lead_not_interested: 'Not interested',
  lead_invalid: 'Wrong number',
  lead_closed: 'Closed',
  lead_unresponsive: 'Unresponsive',
  lead_appointment_booked: 'Booked a meeting',
  lead_appointment_requested: 'Asked for a meeting',
};
const reasonLabel = (reason: string | null, status: string): string => {
  if (status === 'completed') return reason === 'lead_responded' ? 'Responded' : 'All steps sent';
  if (!reason) return '—';
  if (reason.startsWith('replaced_by_')) return 'Moved to another sequence';
  if (STOP_REASONS[reason]) return STOP_REASONS[reason];
  const t = reason.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const relative = (iso: string | null, now: number): string => {
  if (!iso) return '—';
  // Rounded up, so a step 30 seconds away reads "in 1 min", never "due now".
  const mins = Math.ceil((new Date(iso).getTime() - now) / 60_000);
  if (mins < 60) return mins <= 0 ? 'Due now' : `In ${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `In ${hours}h`;
  return `In ${Math.round(hours / 24)} days`;
};

/** How often the "Next" countdown recomputes: the rows do not change while a step waits. */
const COUNTDOWN_TICK_MS = 15_000;

const Pill: React.FC<{ tone: 'green' | 'amber' | 'slate' | 'rose'; children: React.ReactNode }> = ({ tone, children }) => {
  const tones = {
    green: 'bg-green-500/10 text-green-300 border-green-500/25',
    amber: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
    slate: 'bg-slate-500/10 text-slate-300 border-slate-500/25',
    rose: 'bg-rose-500/10 text-rose-300 border-rose-500/25',
  };
  return <span className={`inline-flex items-center whitespace-nowrap text-2xs font-semibold px-2 py-0.5 rounded-full border ${tones[tone]}`}>{children}</span>;
};

/** The steps as a row of "Day 1 · Call" chips: the cadence at a glance. */
const Cadence: React.FC<{ steps: Sequence['steps'] }> = ({ steps }) => {
  let running = 0;
  return (
    <div className="flex flex-wrap gap-1.5">
      {steps.map((step) => {
        running += step.delayMinutes;
        const sms = step.actionType === 'sms';
        return (
          <span
            key={step.stepOrder}
            title={step.messageTemplate ?? step.voicePrompt ?? ''}
            className="inline-flex items-center gap-1 text-2xs font-semibold px-2 py-1 rounded-lg bg-slate-950/60 border border-slate-800 text-slate-300"
          >
            {sms ? <MessageSquare className="w-3 h-3 text-cyan-400" /> : <PhoneCall className="w-3 h-3 text-emerald-400" />}
            Day {Math.floor(running / DAY) + 1}
          </span>
        );
      })}
    </div>
  );
};

type Tab = 'live' | 'done';

export const FollowUpsView: React.FC = () => {
  // Reads the lead by id: an enrolled lead is often not in the list loaded at startup.
  const openLead = useOpenLead();
  const { can } = useAuth();
  // Follows the permission the server checks, not the Owner role: a custom role can reach this screen too.
  const canEdit = can('automation.update');

  const [editing, setEditing] = useState<Sequence | null | undefined>(undefined);
  const [enrolling, setEnrolling] = useState<Sequence | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [tab, setTab] = useState<Tab>('live');
  const [sequenceFilter, setSequenceFilter] = useState('');
  const [sending, setSending] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), COUNTDOWN_TICK_MS);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    getSequenceSending()
      .then((r) => setSending(r.sending))
      .catch(() => undefined);
  }, []);

  const fetchSequences = useCallback(() => listSequences(), []);
  const fetchEnrollments = useCallback(() => listEnrollments(200), []);
  const sequencesQuery = useLiveQuery<Sequence[]>(fetchSequences, { baseIntervalMs: 15_000 });
  const enrollmentsQuery = useLiveQuery<Enrollment[]>(fetchEnrollments, { baseIntervalMs: 15_000 });
  const sequences = sequencesQuery.data ?? [];
  const enrollments = enrollmentsQuery.data ?? [];

  const refreshAll = () => {
    sequencesQuery.refresh();
    enrollmentsQuery.refresh();
  };

  const visible = sequences.filter((s) => showArchived || s.status !== 'archived');
  const archivedCount = sequences.filter((s) => s.status === 'archived').length;

  /** Situations an active sequence holds, for the editor: each can belong to one active sequence. */
  const claimedFor = (except?: string) => {
    const claimed: Partial<Record<EnrollTrigger, string>> = {};
    for (const s of sequences) if (s.status === 'active' && s.id !== except) for (const t of s.enrollTriggers) claimed[t] = s.name;
    return claimed;
  };

  const rows = useMemo(
    () =>
      enrollments.filter((e) => {
        const live = e.status === 'active' || e.status === 'paused';
        if (tab === 'live' ? !live : live) return false;
        return !sequenceFilter || e.sequenceName === sequenceFilter;
      }),
    [enrollments, tab, sequenceFilter],
  );
  const liveCount = enrollments.filter((e) => e.status === 'active' || e.status === 'paused').length;
  const stepCount = new Map(sequences.map((s) => [s.name, s.steps.length]));

  const onArchive = async (seq: Sequence) => {
    const live = seq.activeCount + seq.pausedCount;
    const warning = live ? `Archive "${seq.name}"? ${live} lead${live === 1 ? '' : 's'} will stop getting it.` : `Archive "${seq.name}"?`;
    if (!(await confirmToast(warning, 'Archive'))) return;
    setBusyId(seq.id);
    try {
      await archiveSequence(seq.id);
      toast.success(`Archived "${seq.name}".`);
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

  return (
    <div className="p-6 space-y-6 max-w-7xl mx-auto text-slate-100">
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
        <div className="space-y-1.5">
          <h2 className="text-xl font-bold text-white tracking-tight">Follow-ups</h2>
          <p className="text-xs text-slate-400">
            Texts and AI calls that keep in touch with leads who aren&apos;t ready yet. A sequence stops when the lead replies, books or
            opts out.
          </p>
        </div>
        {canEdit && sequences.length > 0 && (
          <Button onClick={() => setEditing(null)} icon={<Plus />} className="shrink-0">
            New sequence
          </Button>
        )}
      </div>

      {!sending && (
        <div role="status" className="flex items-start gap-2.5 text-xs text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-xl px-4 py-3">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <span>
            Follow-ups are switched off on this server, so nothing is being sent. Leads you add wait here and get their steps once sending is
            turned on.
          </span>
        </div>
      )}

      {(sequencesQuery.stale || enrollmentsQuery.stale) && (
        <div className="flex items-center gap-2 text-xs text-amber-300 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5" />
          Showing the last saved data. The latest update failed.
        </div>
      )}

      {/* Sequences */}
      {sequences.length === 0 ? (
        <div className="border border-dashed border-slate-800 rounded-2xl py-14 px-6 text-center space-y-4">
          {sequencesQuery.data === null ? (
            <p className="text-xs text-slate-500">Loading…</p>
          ) : (
            <>
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-center justify-center mx-auto">
                <GitFork className="w-5 h-5 text-emerald-400" />
              </div>
              <div className="space-y-1.5 max-w-md mx-auto">
                <h3 className="text-sm font-bold text-white">No follow-up sequences yet</h3>
                <p className="text-xs text-slate-400 leading-relaxed">Start from a ready-made template, like &ldquo;Not ready yet&rdquo; or &ldquo;Never reached&rdquo;.</p>
              </div>
              {canEdit ? (
                <Button onClick={() => setEditing(null)} icon={<Plus />}>
                  Create a sequence
                </Button>
              ) : (
                <p className="text-xs text-slate-500">Ask an owner to set one up.</p>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {visible.map((seq) => {
              const archived = seq.status === 'archived';
              const joins = seq.enrollTriggers.filter((t) => t !== 'qualified_hot').map((t) => TRIGGER_LABELS[t] ?? t);
              return (
                <div key={seq.id} className={`bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-lg ${archived ? 'opacity-70' : ''}`}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h3 className="text-sm font-bold text-white truncate">{seq.name}</h3>
                      <p className="text-2xs text-slate-400 mt-0.5">
                        {joins.length ? `Joins: ${joins.join(', ')}` : 'Leads are added by hand'}
                      </p>
                    </div>
                    {archived ? <Pill tone="slate">Archived</Pill> : seq.status === 'active' ? <Pill tone="green">On</Pill> : <Pill tone="amber">Off</Pill>}
                  </div>

                  <Cadence steps={seq.steps} />

                  <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-800">
                    <p className="text-2xs text-slate-400">
                      <span className="text-slate-100 font-semibold">{seq.activeCount + seq.pausedCount}</span> in progress ·{' '}
                      <span className="text-slate-100 font-semibold">{seq.completedCount + seq.stoppedCount}</span> finished
                    </p>
                    {canEdit && !archived && (
                      <div className="flex items-center gap-1.5">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => setEnrolling(seq)}
                          disabled={seq.status !== 'active'}
                          title={seq.status === 'active' ? undefined : 'Turn the sequence on to add leads'}
                          icon={<UserPlus />}
                        >
                          Add leads
                        </Button>
                        <IconButton variant="secondary" size="sm" onClick={() => setEditing(seq)} aria-label="Edit sequence" title="Edit" icon={<Pencil />} />
                        <IconButton
                          variant="secondary"
                          size="sm"
                          className="hover:text-rose-300!"
                          onClick={() => void onArchive(seq)}
                          loading={busyId === seq.id}
                          title="Archive: keeps the history, stops it for every lead"
                          aria-label="Archive sequence"
                          icon={<Archive />}
                        />
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {archivedCount > 0 && (
            <Button variant="link" onClick={() => setShowArchived((v) => !v)}>
              {showArchived ? 'Hide archived' : `Show archived (${archivedCount})`}
            </Button>
          )}
        </div>
      )}

      {/* Leads in sequences */}
      {sequences.length > 0 && (
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-800 flex flex-wrap items-center gap-3">
            <div className="inline-flex rounded-lg border border-slate-800 p-0.5 bg-slate-950" role="tablist">
              {(
                [
                  ['live', `In progress (${liveCount})`],
                  ['done', `Finished (${enrollments.length - liveCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={`px-3 py-1 rounded-md text-xs font-semibold cursor-pointer ${tab === key ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <select
              value={sequenceFilter}
              onChange={(e) => setSequenceFilter(e.target.value)}
              aria-label="Filter by sequence"
              className="ml-auto bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-300 focus:outline-none focus:border-emerald-600"
            >
              <option value="">All sequences</option>
              {sequences.map((s) => (
                <option key={s.id} value={s.name}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          {rows.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-10">
              {enrollmentsQuery.data === null ? 'Loading…' : tab === 'live' ? 'No leads are in a sequence right now.' : 'No finished leads yet.'}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="text-2xs text-slate-400 bg-slate-950/60">
                  <tr>
                    <th className="text-left font-semibold px-5 py-2.5">Lead</th>
                    <th className="text-left font-semibold px-3 py-2.5">Sequence</th>
                    <th className="text-left font-semibold px-3 py-2.5">{tab === 'live' ? 'Progress' : 'Result'}</th>
                    {tab === 'live' && <th className="text-left font-semibold px-3 py-2.5">Next step</th>}
                    <th className="text-left font-semibold px-3 py-2.5">Added</th>
                    <th className="px-5 py-2.5"></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const total = (e.sequenceName && stepCount.get(e.sequenceName)) || null;
                    return (
                      <tr
                        key={e.id}
                        onClick={() => void openLead(e.leadId)}
                        className="border-t border-slate-800 hover:bg-slate-800/40 cursor-pointer transition-colors"
                      >
                        <td className="px-5 py-3">
                          <div className="font-semibold text-slate-100">{e.leadName}</div>
                          <div className="text-2xs text-slate-500 font-mono">{e.leadPhone}</div>
                        </td>
                        <td className="px-3 py-3 text-slate-300">{e.sequenceName ?? e.sequenceCode}</td>
                        <td className="px-3 py-3 text-slate-300">
                          {tab === 'live' ? (
                            e.status === 'paused' ? (
                              <Pill tone="amber">Paused</Pill>
                            ) : e.awaitingReply ? (
                              <span className="text-amber-300">All steps sent, waiting for a reply</span>
                            ) : (
                              `Step ${e.currentStep}${total ? ` of ${total}` : ''}`
                            )
                          ) : (
                            <span title={e.lastError ?? ''} className={e.stoppedReason === 'opted_out' || e.stoppedReason === 'failed' ? 'text-rose-300' : ''}>
                              {reasonLabel(e.stoppedReason, e.status)}
                            </span>
                          )}
                        </td>
                        {tab === 'live' && (
                          <td className="px-3 py-3 text-slate-300 whitespace-nowrap">
                            <span title={e.nextActionAt ?? ''}>{e.status === 'paused' ? '—' : relative(e.nextActionAt, now)}</span>
                          </td>
                        )}
                        <td className="px-3 py-3 text-slate-400">{e.enrolledBy === 'auto' ? 'Automatically' : 'By hand'}</td>
                        <td className="px-5 py-3 text-right">
                          {canEdit && tab === 'live' && (
                            <IconButton
                              size="sm"
                              className="hover:text-rose-300!"
                              onClick={(ev) => {
                                ev.stopPropagation();
                                void onRemove(e);
                              }}
                              disabled={busyId === e.id}
                              aria-label="Remove from this sequence"
                              title="Remove from this sequence"
                              icon={<XCircle />}
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {editing !== undefined && (
        <SequenceEditorModal
          sequence={editing}
          claimed={claimedFor(editing?.id)}
          onClose={() => setEditing(undefined)}
          onSaved={refreshAll}
        />
      )}

      {enrolling && <EnrollLeadsModal sequence={enrolling} onClose={() => setEnrolling(null)} onEnrolled={refreshAll} />}
    </div>
  );
};
