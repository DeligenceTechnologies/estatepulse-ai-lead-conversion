import { reviewHeadline, reviewHolds } from '../../utils/reviewHold';
import React, { useState, useEffect } from 'react';
import {
  X,
  Flame,
  Phone,
  MessageSquare,
  Calendar,
  MapPin,
  DollarSign,
  Clock,
  Home,
  ShieldCheck,
  FileText,
  ChevronDown,
  Globe,
  AlertTriangle,
  Pencil,
  History,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { LEADS_CHANGED_EVENT, leadsApi, type LeadTimezone } from '../../api/client';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { AssignAgentControl } from '../leads/AssignAgentControl';
import { OutreachPauseControl } from '../leads/OutreachPauseControl';
import { AddToSequence } from '../followups/AddToSequence';
import { getLeadSequencePlace, type LeadSequencePlace } from '../../utils/sequencesApi';
import { rejoinsOnApprove, reviewApprovalMessage } from '../../utils/leadReview';
import { LeadAppointments, LeadBookMeeting, useLeadBookingOptions } from '../leads/LeadBooking';
import { LeadQualificationMemory } from '../leads/LeadQualificationMemory';
import { LeadTeamNotes } from '../leads/LeadTeamNotes';
import { LeadSourcesPanel } from '../leads/LeadSourcesPanel';
import { LeadHistory } from '../leads/LeadHistory';
import { NewLeadModal } from './NewLeadModal';
import { enrollLead, getLeadFlow, getLeadOutreach, type LeadFlow, type LeadOutreachState } from '../../utils/assistantApi';
import {
  getCall,
  listCalls,
  listLeadMessages,
  type CallDetail,
  type CallRow,
  type MessageRow,
} from '../../utils/historyApi';
import { OUTCOME_STYLES, duration } from '../views/CallsView';
import { messageFor } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { IconButton, Button } from '../common/Button';
import { useAssistantOpenLead } from '../assistant/AssistantProvider';

const HELD_TEXT = {
  DO_NOT_CONTACT: 'the lead is on the do-not-contact list',
  NO_DIALABLE_PHONE: 'there is no phone number to dial; fix it first',
  COUNTRY_NOT_CONTACTED: 'the number is in a country your office does not contact. Add it on the Call Assistant page (Outreach tab, Countries the AI Contacts), then resume outreach',
  NOT_RELEASABLE: 'the lead is no longer new, or an agent is handling it',
} as const;

/**
 * A review reason about the phone, as the API words it ("Phone has no country code…", "Phone number
 * cannot be read…"); not the note left after an agent already corrected it.
 */
const isPhoneProblem = (reason: string) => /^phone\b/i.test(reason) && !/corrected by hand/i.test(reason);

/** Database leads have UUID ids; demo-store leads are `lead_<timestamp>`. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface LeadActivity {
  calls: CallRow[];
  messages: MessageRow[];
}

/**
 * The calls and texts for one lead, filtered server-side by `?leadId=` (the
 * server keeps it inside the session's org and visibility). Appointments are
 * not here: the Appointments tab is LeadAppointments, which loads its own.
 *
 * Only a database lead has a UUID; a demo-store lead has no server history, so
 * it gets an empty result instead of a request the API would reject.
 */
async function loadLeadActivity(leadId: string): Promise<LeadActivity> {
  if (!UUID.test(leadId)) return { calls: [], messages: [] };
  const [calls, threadMessages] = await Promise.all([
    listCalls({ leadId, limit: 200 }),
    // All of the lead's SMS threads at once, rather than the thread list and
    // then one request per thread.
    listLeadMessages(leadId),
  ]);
  const messages = threadMessages.sort(
    (a, b) => Date.parse(a.sentAt ?? a.createdAt) - Date.parse(b.sentAt ?? b.createdAt),
  );
  return { calls, messages };
}

const EmptyTab: React.FC<{ icon: React.ReactNode; text: string }> = ({ icon, text }) => (
  <div className="py-12 text-center space-y-2">
    <div className="w-12 h-12 mx-auto rounded-xl bg-slate-800/70 text-slate-500 flex items-center justify-center">{icon}</div>
    <p className="text-sm text-slate-400">{text}</p>
  </div>
);

/** One call; the transcript and summary are fetched only when it is opened. */
const CallItem: React.FC<{ call: CallRow }> = ({ call }) => {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<CallDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    setOpen((o) => !o);
    if (!detail && !error) getCall(call.id).then(setDetail).catch((e) => setError(messageFor(e)));
  };
  return (
    <div className="bg-slate-950/60 border border-slate-800 rounded-xl overflow-hidden">
      <button onClick={toggle} className="w-full px-3 sm:px-4 py-3 sm:py-3.5 flex items-center gap-3 text-left hover:bg-slate-800/40 transition-colors cursor-pointer">
        <div className="w-9 h-9 rounded-lg bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0">
          <Phone className="w-4 h-4" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-semibold text-slate-100 capitalize">{call.direction} call</span>
            <span className={`text-2xs font-semibold px-2 py-0.5 rounded-full border ${OUTCOME_STYLES[call.outcome]}`}>
              {call.outcome.replace(/_/g, ' ').toLowerCase()}
            </span>
          </div>
          <div className="text-xs text-slate-400 mt-0.5">
            {formatDateTime(call.startedAt ?? call.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
            {' · '}
            {duration(call.durationSeconds)}
            {call.agentName && ` · ${call.agentName}`}
          </div>
        </div>
        <ChevronDown className={`w-4 h-4 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="px-3 sm:px-4 pb-4 pt-1 space-y-3 border-t border-slate-800">
          {call.recordingUrl && <audio controls src={call.recordingUrl} className="w-full h-9 mt-2" />}
          {error ? (
            <p className="text-xs text-rose-300">Could not load this call: {error}</p>
          ) : !detail ? (
            <p className="text-xs text-slate-500">Loading…</p>
          ) : (
            <>
              <div>
                <div className="text-xs font-semibold text-slate-400 mb-1">Summary</div>
                <p className="text-sm text-slate-200 leading-relaxed">{detail.aiSummary || 'No summary was recorded for this call.'}</p>
              </div>
              {detail.transcript && (
                <div>
                  <div className="text-xs font-semibold text-slate-400 mb-1">Transcript</div>
                  <pre className="max-h-56 overflow-y-auto custom-scrollbar whitespace-pre-wrap break-words font-sans text-xs text-slate-300 leading-relaxed bg-slate-900 border border-slate-800 rounded-lg p-3">
                    {detail.transcript}
                  </pre>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};

export const LeadDetailModal: React.FC = () => {
  const {
    selectedLeadId,
    setSelectedLeadId,
    findLead,
  } = useApp();

  const [activeTab, setActiveTab] = useState<'overview' | 'conversation' | 'calls' | 'appointments' | 'history'>('overview');

  // The assignment just made from this modal, shown at once rather than after
  // the pipeline's refetch lands. Cleared when a different lead is opened.
  const [assigned, setAssigned] = useState<{ id: string; name: string } | null>(null);

  // The time zone just set (or cleared) from this modal, shown at once; cleared when a different lead is opened.
  const [zone, setZone] = useState<LeadTimezone | null>(null);
  const [savingZone, setSavingZone] = useState(false);

  // Approved from this modal: the card goes at once rather than after the pipeline's refetch lands.
  const [reviewed, setReviewed] = useState(false);
  const [approving, setApproving] = useState(false);

  // The edit form, open over the dossier; `phone` puts the cursor on the phone number.
  const [editing, setEditing] = useState<{ focus?: 'phone' } | null>(null);
  // Each action in the window behind its own permission (Leads, Import Review); the server checks the same.
  const { can } = useAuth();
  const canEdit = can('lead.edit');
  const canOutreach = can('lead.outreach');
  const canApprove = can('import.approve');
  // Adding a lead to a sequence is a Follow-ups edit, as on that page; the server checks the same.
  const canAddToSequence = can('followup.edit');

  // Where the lead is in its journey (strategy step vs follow-up), from the API.
  const [flow, setFlow] = useState<LeadFlow | null>(null);
  // Whether its outreach is paused, by whom, and whether this user may pause or resume it.
  const [outreach, setOutreach] = useState<LeadOutreachState | null>(null);
  // The follow-up sequence it is in, or the live ones it may be added to (null without Follow-ups access).
  const [place, setPlace] = useState<LeadSequencePlace | null>(null);
  useEffect(() => {
    setAssigned(null);
    setZone(null);
    setReviewed(false);
    setEditing(null);
    setFlow(null);
    setOutreach(null);
    setPlace(null);
    if (!selectedLeadId) return;
    let alive = true;
    getLeadFlow(selectedLeadId).then((f) => { if (alive) setFlow(f); }).catch(() => {});
    getLeadOutreach(selectedLeadId).then((o) => { if (alive) setOutreach(o); }).catch(() => {});
    getLeadSequencePlace(selectedLeadId).then((p) => { if (alive) setPlace(p); }).catch(() => {});
    return () => { alive = false; };
  }, [selectedLeadId]);
  const reloadOutreach = (): void => {
    if (!selectedLeadId) return;
    getLeadFlow(selectedLeadId).then(setFlow).catch(() => {});
    getLeadOutreach(selectedLeadId).then(setOutreach).catch(() => {});
    getLeadSequencePlace(selectedLeadId).then(setPlace).catch(() => {});
  };

  // The lead's real activity: calls, SMS and appointments from the API.
  const [activity, setActivity] = useState<LeadActivity | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  useEffect(() => {
    setActivity(null);
    setActivityError(null);
    if (!selectedLeadId) return;
    let alive = true;
    loadLeadActivity(selectedLeadId)
      .then((a) => { if (alive) setActivity(a); })
      .catch((e) => { if (alive) setActivityError(messageFor(e)); });
    return () => { alive = false; };
  }, [selectedLeadId]);

  // Esc closes the dossier, like every other dialog — but only the edit form while it is open on top.
  useEffect(() => {
    if (!selectedLeadId || editing) return;
    // A popup on top (a merge confirm) takes Escape for itself and marks it handled.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setSelectedLeadId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedLeadId, setSelectedLeadId, editing]);

  // Real outreach: enrols the lead into the office's strategy (call/SMS via Telnyx).
  const [enrolling, setEnrolling] = useState(false);
  const [enrollError, setEnrollError] = useState<string | null>(null);
  const startOutreach = async () => {
    if (!selectedLeadId) return;
    setEnrolling(true);
    setEnrollError(null);
    try {
      await enrollLead(selectedLeadId);
      setFlow(await getLeadFlow(selectedLeadId));
      toast.success('AI outreach started.');
    } catch (e) {
      setEnrollError(messageFor(e));
      toast.error(messageFor(e));
    } finally {
      setEnrolling(false);
    }
  };

  // findLead, not leads.find: a lead opened from the pipeline lives in Postgres,
  // not in the demo store.
  const lead = findLead(selectedLeadId);

  // A database lead carries its real assignment; only a demo-store lead is
  // resolved against the demo roster. Told apart by id, because the same
  // database lead can reach here through either of two loaders (see findLead),
  // and only a database row has a UUID — demo leads are `lead_<timestamp>`.
  const isLive = !!lead && UUID.test(lead.id);
  // In Follow-up with nothing running (its sequence was deleted, it was removed, or none fits what it said):
  // a person puts it in one. Not while it waits for review: Approve there decides.
  const offerAddToSequence =
    isLive && canAddToSequence && lead?.status === 'follow_up' && !!place && !place.live && !place.blocked && !(reviewHolds(lead) && !reviewed);

  // While this lead is open, "this lead" in Ask RealtyVA means it.
  useAssistantOpenLead(isLive && lead ? { id: lead.id, name: `${lead.firstName} ${lead.lastName}`.trim() || 'this lead' } : null);

  // The zone as last set here, else as the list read it; blocked = nothing automated reaches the lead yet.
  const tz = zone ?? lead?.timezone ?? null;
  const tzBlocked = !!tz && (!tz.hasPhone || tz.status === 'needs_review' || tz.status === 'unknown');
  const saveZone = async (next: string | null) => {
    if (!lead || next === '') return;
    setSavingZone(true);
    try {
      const { timezone } = await leadsApi.setTimezone(lead.id, next);
      setZone(timezone);
      toast.success(next ? `Time zone set to ${next}.` : "Time zone cleared; the lead's phone number decides again.");
      window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setSavingZone(false);
    }
  };
  const approveReview = async () => {
    if (!lead) return;
    setApproving(true);
    try {
      const result = await leadsApi.approveReview(lead.id);
      setReviewed(true);
      // Held back: this page's own words, which say where to fix it.
      const { tone, text } =
        result.held && !result.released && !result.rejoined && !result.noSequence
          ? { tone: 'info' as const, text: `Approved, but not contacted: ${HELD_TEXT[result.held]}.` }
          : reviewApprovalMessage(result);
      (tone === 'success' ? toast.success : toast.info)(text);
      window.dispatchEvent(new Event(LEADS_CHANGED_EVENT));
      reloadOutreach();
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setApproving(false);
    }
  };
  const liveAgent =
    assigned ?? (lead?.assignedAgentId && lead.assignedAgentName ? { id: lead.assignedAgentId, name: lead.assignedAgentName } : null);

  // Read once per open (and again only when the assigned agent changes), and
  // handed to both tabs that show it: each tab mounts its own panel, which
  // would otherwise ask again on every switch between them.
  const booking = useLeadBookingOptions(isLive ? lead.id : null, liveAgent?.id ?? null);

  if (!selectedLeadId || !lead) return null;

  const count = (n: number | undefined) => (activity ? ` (${n})` : '');

  const agentLabel = isLive
    ? liveAgent?.name ?? 'Unassigned'
    : lead.assignedAgentName ?? 'Unassigned';


  return (
    <div className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center p-0 sm:p-4 md:p-6 bg-scrim backdrop-blur-[2px] animate-in fade-in duration-200">
      <div className="relative w-full max-w-5xl bg-slate-900 sm:border border-slate-700/80 rounded-none sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col h-[100dvh] sm:h-auto sm:max-h-[92vh] text-slate-100">
        {/* Pinned to the corner, outside the header's wrapping rows, so it is
            always in the same place however the actions wrap. */}
        <IconButton onClick={() => setSelectedLeadId(null)} aria-label="Close" title="Close (Esc)" className="absolute top-3 right-3 sm:top-4 sm:right-4 z-10" icon={<X />} />

        {/* Header */}
        {/* Two rows: who the lead is, then what can be done. Side by side, a long action row (the
            outreach note, several buttons) squeezed the name and contact into a narrow column. */}
        <div className="p-4 pr-14 sm:p-5 sm:pr-16 bg-slate-950 border-b border-slate-800 flex flex-col gap-3 shrink-0">
          <div className="flex items-start sm:items-center gap-3 sm:gap-3.5 min-w-0">
            <div className={`w-10 h-10 sm:w-12 sm:h-12 shrink-0 rounded-xl flex items-center justify-center font-bold text-base sm:text-lg ${
              lead.temperature === 'hot'
                ? 'bg-gradient-to-tr from-amber-600 to-rose-600 shadow-md shadow-rose-950 text-on-accent'
                : lead.temperature === 'warm'
                ? 'bg-gradient-to-tr from-amber-600 to-yellow-500 text-on-accent'
                : 'bg-slate-800 text-slate-400'
            }`}>
              {lead.firstName[0]}{lead.lastName[0]}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <h2 className="text-lg sm:text-xl font-bold text-white break-words">{lead.firstName} {lead.lastName}</h2>
                <span className={`text-xs uppercase font-extrabold px-2.5 py-0.5 rounded-full flex items-center gap-1 ${
                  lead.temperature === 'hot'
                    ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                    : lead.temperature === 'warm'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'bg-cyan-500/10 text-cyan-300 border border-cyan-500/30'
                }`}>
                  {lead.temperature === 'hot' && <Flame className="w-3.5 h-3.5 text-rose-400" />}
                  {lead.temperature.toUpperCase()}
                </span>

                <span className="text-xs uppercase font-mono px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700">
                  {/* The status read when this window opened: the cached lead can be a step behind the list (QA M-6). */}
                  {(flow?.leadStatus ?? lead.status).replace(/_/g, ' ')}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 mt-1.5 sm:mt-1">
                {/* Only the parts the lead has, so there is never a stray separator. */}
                {[
                  lead.phone && <span key="p" className="whitespace-nowrap">{lead.phone}</span>,
                  lead.email && <span key="e" className="min-w-0 break-words [overflow-wrap:anywhere]">{lead.email}</span>,
                  <span key="a" className="text-slate-300 font-medium">
                    Agent: {agentLabel}
                  </span>,
                  <span key="s" className="text-emerald-400 font-medium">Source: {lead.source}</span>,
                ]
                  .filter(Boolean)
                  .flatMap((part, i) => (i === 0 ? [part] : [<span key={`d${i}`} className="text-slate-600">•</span>, part]))}
              </div>
            </div>
          </div>

          {/* Quick Action Buttons, lined up under the name (avatar width + gap). */}
          <div className="flex flex-wrap items-center gap-2 sm:pl-[3.875rem]">
            {isLive && canEdit && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setEditing({})}
                title="Correct the lead's name, contact details and what they are looking for"
                icon={<Pencil />}
              >
                Edit lead
              </Button>
            )}

            {isLive && (
              <AssignAgentControl leadId={lead.id} current={liveAgent} onAssigned={setAssigned} />
            )}

            {isLive && <OutreachPauseControl leadId={lead.id} state={outreach} onChanged={reloadOutreach} hideIdleNote={offerAddToSequence} />}

            {/* In Follow-up with nothing running (its sequence was deleted or it was removed, or none fits what
                it said): a person puts it in one. Not while it waits for review: Approve does that. */}
            {offerAddToSequence && place && (
              <AddToSequence
                leadId={lead.id}
                leadName={`${lead.firstName} ${lead.lastName}`.trim() || 'This lead'}
                options={place.options}
                suggestedId={place.suggestedId}
                paused={!!outreach?.paused}
                onAdded={reloadOutreach}
              />
            )}

            {/* Only offered while the strategy has not started (a second enrol does nothing), the lead has
                not withdrawn consent, and outreach is not paused. */}
            {canOutreach && flow?.phase === 'not_started' && lead.consentStatus !== 'revoked' && !outreach?.paused && (
              <Button
                size="sm"
                onClick={() => void startOutreach()}
                loading={enrolling}
                title={enrollError ?? 'Start the outbound strategy (AI call / SMS) for this lead now'}
                icon={<Phone />}
              >
                {enrolling ? 'Starting…' : enrollError ? 'Retry AI Outreach' : 'Start AI Outreach'}
              </Button>
            )}

          </div>
        </div>

        {/* Flow status — where this lead is in its journey (strategy step vs follow-up) */}
        {flow && (
          <div className="px-4 sm:px-5 py-2.5 bg-slate-900 border-b border-slate-800 flex flex-wrap shrink-0 max-h-32 sm:max-h-none overflow-y-auto custom-scrollbar items-center gap-x-3 gap-y-2 text-xs">
            <span className="text-2xs uppercase font-bold tracking-wide text-slate-500">Flow</span>
            {(() => {
              const map = {
                strategy: { label: 'In Strategy', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
                exited: { label: 'Exited Strategy', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/40' },
                done: { label: 'Completed', cls: 'bg-slate-700/40 text-slate-300 border-slate-600/50' },
                not_started: { label: 'Not started', cls: 'bg-slate-800 text-slate-400 border-slate-700' },
              } as const;
              const m = map[flow.phase];
              return <span className={`px-2 py-0.5 rounded-full border font-bold uppercase text-2xs ${m.cls}`}>{m.label}</span>;
            })()}

            {outreach?.paused && (
              <span
                className="px-2 py-0.5 rounded-full border font-bold uppercase text-2xs bg-amber-500/15 text-amber-300 border-amber-500/40"
                title={outreach.reason ?? undefined}
              >
                Paused{outreach.pausedBy ? ` by ${outreach.pausedBy}` : ''}
              </span>
            )}
            {outreach?.paused && outreach.reason && (
              <span className="text-amber-200/80 break-words">{outreach.reason.slice(0, 80)}</span>
            )}

            {/* The real-world outcome (SMS sent / Call answered / Exited …) */}
            <span className="font-semibold text-slate-200">{flow.outcome}</span>

            {/* The follow-up sequence it is in now, if any. */}
            {place?.live && (
              <span className="px-2 py-0.5 rounded-full border font-semibold text-2xs bg-sky-500/10 text-sky-300 border-sky-500/30">
                Sequence: {place.live.sequenceName}
                {place.live.paused ? ' (paused)' : ''}
              </span>
            )}
            {!place?.live && lead.status === 'follow_up' && place && (
              <span className="text-slate-500">Not in a follow-up sequence</span>
            )}

            {flow.phase === 'strategy' && flow.steps.length > 0 && (
              <>
                <span className="text-slate-400">{flow.strategyName}</span>
                <div className="flex flex-wrap items-center gap-1">
                  {flow.steps.map((s) => {
                    const name = s.channel === 'voice' ? 'Call' : 'SMS';
                    const cls =
                      s.state === 'done' ? 'bg-emerald-900/50 text-emerald-300 border-emerald-800/50'
                      : s.state === 'failed' ? 'bg-rose-900/40 text-rose-300 border-rose-800/50'
                      : s.state === 'current' ? 'bg-emerald-500 text-on-accent border-emerald-400 shadow shadow-emerald-950'
                      : s.state === 'skipped' ? 'bg-slate-900 text-slate-400 border-dashed border-slate-600'
                      : 'bg-slate-800 text-slate-500 border-slate-700';
                    return (
                      <span
                        key={s.index}
                        title={`Step ${s.index + 1}: ${name}${s.outcome ? ` — ${s.outcome}` : ''}${s.detail ? `\n${s.detail}` : ''}`}
                        className={`px-2 py-0.5 rounded-md border text-2xs font-semibold ${cls}`}
                      >
                        {s.index + 1}·{s.outcome ?? name}
                      </span>
                    );
                  })}
                </div>
                {flow.currentStep ? (
                  <span className="text-emerald-300 font-medium">
                    Current: Step {flow.currentStep.index + 1} of {flow.stepsTotal} — {flow.currentStep.channel === 'voice' ? 'AI Call' : 'SMS'}
                  </span>
                ) : (
                  <span className="text-slate-400">All {flow.stepsTotal} steps run — awaiting outcome</span>
                )}
                {flow.reason && (
                  <span className="text-slate-500 break-words" title={flow.reason}>· last attempt: {flow.reason.replace(/\s+/g, ' ').slice(0, 45)}</span>
                )}
              </>
            )}

            {flow.phase === 'exited' && (
              // Not an error, so not red; the whole reason, never cut mid-word; without the score prefix ("COLD — 10.").
              <span className="text-slate-300 break-words basis-full">
                Outreach ended{flow.reason ? `: ${flow.reason.replace(/\s+/g, ' ').replace(/^(HOT|WARM|COLD)\s*[—–-]\s*\d+\.?\s*/i, '')}` : ''}
              </span>
            )}
            {flow.phase === 'not_started' && (
              <span className="text-slate-500">
                {lead.consentStatus === 'revoked' ? 'Not contacted: the lead withdrew consent' : 'Waiting to enter the strategy'}
              </span>
            )}
          </div>
        )}

        {/* Tab Navigation */}
        <div className="flex border-b border-slate-800 px-4 sm:px-5 bg-slate-950/40 gap-4 sm:gap-5 text-xs font-medium overflow-x-auto no-scrollbar shrink-0">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'conversation', label: `SMS${count(activity?.messages.length)}` },
            { id: 'calls', label: `AI Calls${count(activity?.calls.length)}` },
            { id: 'appointments', label: 'Appointments' },
            { id: 'history', label: 'History' },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`py-3 shrink-0 whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                activeTab === tab.id 
                  ? 'border-emerald-500 text-emerald-400 font-semibold' 
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab Content Container */}
        <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-6 custom-scrollbar">
          
          {/* TAB 1: OVERVIEW */}
          {activeTab === 'overview' && (
            <div className="space-y-4 sm:space-y-6">
              
              {/* What the lead told us. Each value is a real field or an honest dash. */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 sm:gap-3">
                {[
                  { icon: <DollarSign className="w-4 h-4 text-emerald-400" />, label: 'Budget', value: budgetText(lead.budgetMin, lead.budgetMax) },
                  { icon: <MapPin className="w-4 h-4 text-cyan-400" />, label: 'Location', value: lead.preferredLocation || '—' },
                  { icon: <Clock className="w-4 h-4 text-amber-400" />, label: 'Timeline', value: lead.timeline || '—' },
                  { icon: <Home className="w-4 h-4 text-purple-400" />, label: 'Bedrooms', value: lead.bedrooms ? `${lead.bedrooms} beds${lead.propertyType ? ` · ${lead.propertyType}` : ''}` : '—' },
                  { icon: <ShieldCheck className="w-4 h-4 text-cyan-400" />, label: 'Financing', value: lead.financingStatus || '—' },
                ].map((f) => (
                  <div key={f.label} className="min-w-0 bg-slate-950/60 border border-slate-800 px-3 py-3 sm:px-4 sm:py-3.5 rounded-xl">
                    <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1.5">
                      {f.icon}
                      <span>{f.label}</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-100 truncate" title={f.value}>{f.value}</div>
                  </div>
                ))}
                {/* The rest of what the AI knows: the org's other questions and notes from earlier calls and texts. */}
                {isLive && <LeadQualificationMemory leadId={lead.id} />}
              </div>

              {/* Held at intake for a person to look at: nothing automated reaches the lead until approved here. */}
              {isLive && lead.needsReview && !reviewed && (
                <div className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs text-amber-300 mb-1">
                      <AlertTriangle className="w-4 h-4" />
                      <span>{reviewHeadline(lead)}</span>
                    </div>
                    <ul className="text-2xs text-slate-300 list-disc pl-4 space-y-0.5">
                      {(lead.reviewReasons ?? []).map((r) => <li key={r}>{r}</li>)}
                    </ul>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {/* Approving a bad number only holds it again (NO_DIALABLE_PHONE): fix it first. */}
                    {canEdit && (lead.reviewReasons ?? []).some(isPhoneProblem) && (
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => setEditing({ focus: 'phone' })}
                        disabled={approving}
                        icon={<Pencil />}
                      >
                        Fix phone
                      </Button>
                    )}
                    {canApprove && (
                      <Button size="sm" onClick={() => void approveReview()} loading={approving}>
                        {approving ? 'Approving…' : rejoinsOnApprove(lead.reviewReasons) ? 'Approve and put back in a sequence' : 'Approve and start outreach'}
                      </Button>
                    )}
                  </div>
                </div>
              )}

              {/* The same person under another lead, every source they came from, and merges (with undo). */}
              {isLive && <LeadSourcesPanel leadId={lead.id} />}

              {/* The clock calls and texts keep to: the source's or an agent's zone, else the phone's area code. */}
              {isLive && tz && (
                <div className="bg-slate-950/60 border border-slate-800 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-xs text-slate-400 mb-1">
                      <Globe className="w-4 h-4 text-sky-400" />
                      <span>Time zone</span>
                    </div>
                    <div className="text-sm font-semibold text-slate-100 truncate">
                      {!tz.hasPhone && !tz.zone ? 'No phone number' : (tz.zone ?? (tz.status === 'needs_review' ? 'Needs review' : 'Unknown'))}
                    </div>
                    <div className={`text-2xs ${tzBlocked ? 'text-amber-300' : 'text-slate-500'}`}>
                      {!tz.hasPhone
                        ? 'No usable phone number — this lead cannot be called or texted until one is added.'
                        : tz.reason.charAt(0).toUpperCase() + tz.reason.slice(1)}
                      {tz.hasPhone && tzBlocked && ' — not called or texted until it is set.'}
                      {tz.hasPhone && tz.jurisdiction.country &&
                        ` · Calling rules: ${tz.jurisdiction.country}${tz.jurisdiction.region ? `-${tz.jurisdiction.region}` : ''}, estimated from the phone number${
                          tz.jurisdiction.status === 'conflict' ? ' (the zone set disagrees, so the strictest hours apply)' : ''
                        }.`}
                    </div>
                  </div>
                  {!tz.hasPhone && canEdit && (
                    <Button variant="secondary" size="sm" onClick={() => setEditing({ focus: 'phone' })} icon={<Phone />}>
                      {lead.phone ? 'Fix phone' : 'Add phone'}
                    </Button>
                  )}
                  {tz.hasPhone && canEdit && (
                    <div className="flex items-center gap-2 shrink-0">
                      <TimezoneSelect
                        id="lead-timezone"
                        value={tz.zone ?? ''}
                        placeholder={tz.candidates.length > 1 ? 'Choose the zone…' : 'Set the zone…'}
                        onChange={(next) => void saveZone(next)}
                        disabled={savingZone}
                        shape="py-1.5 rounded-lg"
                        className="w-[14.375rem] max-w-full"
                      />
                      {tz.source === 'provided' && (
                        <Button variant="link" onClick={() => void saveZone(null)} disabled={savingZone}>
                          Use phone's
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* What the team wrote on the lead; the call and text AI reads the newest. */}
              {isLive && <LeadTeamNotes leadId={lead.id} />}

              {/* Everything the prospect said that has no field of its own.
                  Kept out of the pipeline table on purpose — that shows only
                  what we act on — but never discarded. */}
              {lead.customFields && Object.keys(lead.customFields).length > 0 && (
                <div className="bg-slate-950/70 border border-slate-800 p-4 rounded-xl space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 flex items-center gap-1.5">
                    <FileText className="w-4 h-4 text-slate-400" />
                    Other answers from the form
                  </h4>
                  <p className="text-xs text-slate-500">
                    Captured verbatim. These did not match one of our lead fields, so they are kept
                    here rather than dropped.
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-1.5 pt-1">
                    {Object.entries(lead.customFields).map(([k, v]) => (
                      <div key={k} className="flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-2 text-xs">
                        <span className="text-slate-500 sm:min-w-[40%] sm:max-w-[40%] shrink-0 sm:truncate break-words" title={k}>
                          {k}
                        </span>
                        <span className="text-slate-200 break-words min-w-0">{v}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Booking: the assigned agent's own event types, pre-filled for this lead. */}
              {isLive && canEdit && <LeadBookMeeting leadId={lead.id} agentKey={liveAgent?.id ?? null} booking={booking} />}

            </div>
          )}

          {/* Shared loading / error state for the SMS and calls tabs. */}
          {(activeTab === 'conversation' || activeTab === 'calls') && !activity && (
            <div className="p-10 text-center text-xs text-slate-500">
              {activityError ? `Could not load activity: ${activityError}` : 'Loading activity…'}
            </div>
          )}

          {/* TAB 2: SMS — the real thread, newest at the bottom. Read-only: texts
              are sent by the strategy and follow-up sequences. */}
          {activeTab === 'conversation' && activity && (
            activity.messages.length > 0 ? (
              <div className="bg-slate-950/60 border border-slate-800 rounded-xl p-3 sm:p-4 space-y-3 sm:max-h-[460px] sm:overflow-y-auto custom-scrollbar">
                {activity.messages.map(msg => {
                  const inbound = msg.direction === 'inbound';
                  const failed = msg.deliveryStatus === 'failed';
                  return (
                    <div key={msg.id} className={`flex flex-col ${inbound ? 'items-start' : 'items-end'}`}>
                      <div className="text-2xs text-slate-500 mb-1 px-1">
                        {inbound ? lead.firstName : msg.senderType === 'ai' ? 'AI assistant' : 'Agent'}
                        {' · '}
                        {formatDateTime(msg.sentAt ?? msg.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}
                        {failed && <span className="text-rose-400 font-semibold"> · not delivered</span>}
                      </div>
                      <div className={`px-3.5 py-2.5 rounded-2xl max-w-[90%] sm:max-w-[80%] text-sm leading-relaxed whitespace-pre-wrap break-words ${
                        inbound
                          ? 'bg-slate-800 text-slate-100 rounded-tl-sm'
                          : failed
                          ? 'bg-rose-500/10 text-rose-200 border border-rose-500/30 rounded-tr-sm'
                          : 'bg-emerald-500/15 text-emerald-100 border border-emerald-500/25 rounded-tr-sm'
                      }`}>
                        {msg.body}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <EmptyTab icon={<MessageSquare className="w-6 h-6" />} text="No texts with this lead yet." />
            )
          )}

          {/* TAB 3: AI CALLS — every call placed or received, transcript on demand. */}
          {activeTab === 'calls' && activity && (
            activity.calls.length > 0 ? (
              <div className="space-y-2.5">
                {activity.calls.map(call => <CallItem key={call.id} call={call} />)}
              </div>
            ) : (
              <EmptyTab icon={<Phone className="w-6 h-6" />} text="No AI calls with this lead yet." />
            )
          )}

          {/* TAB 4: APPOINTMENTS — the lead's bookings and the booking panel
              (LeadBooking), against the assigned agent's calendar. */}
          {activeTab === 'appointments' && (
            isLive ? (
              <LeadAppointments leadId={lead.id} agentKey={liveAgent?.id ?? null} booking={booking} />
            ) : (
              <EmptyTab icon={<Calendar className="w-6 h-6" />} text="No appointments booked with this lead." />
            )
          )}

          {/* TAB 5: HISTORY — what the outreach and the sequences did, and why. Loaded when opened. */}
          {activeTab === 'history' && (
            isLive ? (
              <LeadHistory leadId={lead.id} />
            ) : (
              <EmptyTab icon={<History className="w-6 h-6" />} text="Nothing has happened with this lead yet." />
            )
          )}

        </div>

      </div>

      {editing && isLive && (
        <NewLeadModal
          mode="edit"
          leadId={lead.id}
          focus={editing.focus}
          onClose={() => setEditing(null)}
          // A new phone can mean a new zone: drop the one shown from this modal and read the refetched lead's.
          onSaved={({ changed }) => { if (changed.includes('phone')) setZone(null); }}
        />
      )}
    </div>
  );
};

/** "$300K", "$250K – $300K", "up to $300K" or "from $250K"; a dash when no budget is known. */
function budgetText(min: number | null | undefined, max: number | null | undefined): string {
  const k = (v: number) => `$${(v / 1000).toFixed(0)}K`;
  if (min && max) return min === max ? k(max) : `${k(min)} – ${k(max)}`;
  if (max) return `up to ${k(max)}`;
  if (min) return `from ${k(min)}`;
  return '—';
}
