import { apiFetch } from '../lib/api';
import type { StepChannel, StepConditions, StepVoicemail } from './journey';
import type { LeadEventRow } from './leadHistory';

/**
 * Nurture sequences: authoring them, and putting leads into them.
 *
 * Reads need a session; every write is owner-only server-side. The UI hides
 * the controls from an agent as a courtesy — the 403 is the actual boundary,
 * exactly as in agentsApi.
 */

/** The two values sequence_steps_action_check allows. 'call' is not one. */
export type ActionType = 'sms' | 'voice';

/** followup_sequences_status_check. */
export type SequenceStatus = 'active' | 'inactive' | 'archived';

export type Temperature = 'hot' | 'warm' | 'cold';

/**
 * What has to happen to a lead for it to be enrolled automatically. Mirrors
 * enrollTriggerSchema on the server, which in turn mirrors the CHECK
 * constraint — all three lists have to agree or a condition silently never
 * fires.
 */
export type EnrollTrigger =
  | 'qualified_hot'
  | 'qualified_warm'
  | 'qualified_cold'
  | 'follow_up_no_answer'
  | 'follow_up_not_ready'
  | 'follow_up_callback_requested'
  | 'follow_up_needs_time'
  | 'follow_up_other'
  | 'follow_up_appointment_canceled';

/**
 * The situation cards of "Who it's for", in plain words: five situations a
 * lead reaches by itself. `legacy` ones are no longer offered and only show on
 * a sequence that already has them, so it can drop them:
 *   - "not ready" is warm and cold together, and wins over both (the server
 *     tries a reason before a temperature), which made the list confusing;
 *   - "needs time" and "other" come from a teammate moving the lead by hand;
 *   - "hot" never sends: a hot lead goes straight to an agent.
 */
export const ENROLL_TRIGGERS: Array<{
  value: EnrollTrigger;
  label: string;
  hint: string;
  /** Shown as a pill. Only the temperatures carry one. */
  badge?: { text: string; className: string };
  legacy?: true;
}> = [
  { value: 'follow_up_no_answer', label: 'No response',
    hint: 'The lead didn’t answer the call or respond to previous outreach.' },
  { value: 'qualified_warm', label: 'Warm lead',
    hint: 'The lead showed interest but isn’t ready to move forward yet.',
    badge: { text: 'WARM', className: 'bg-amber-500/15 text-amber-400 border-amber-500/30' } },
  { value: 'qualified_cold', label: 'Cold lead',
    hint: 'The lead isn’t currently interested or ready to take action.',
    badge: { text: 'COLD', className: 'bg-sky-500/15 text-sky-400 border-sky-500/30' } },
  { value: 'follow_up_callback_requested', label: 'Asked for a callback',
    hint: 'The lead asked to be contacted again but didn’t specify a time.' },
  { value: 'follow_up_appointment_canceled', label: 'Canceled meeting',
    hint: 'The lead canceled a meeting they had booked.' },
  { value: 'follow_up_not_ready', label: 'Talked, but not ready', legacy: true,
    hint: 'No longer offered: it takes warm and cold leads before Warm lead and Cold lead. Untick it and tick those instead.' },
  { value: 'follow_up_needs_time', label: 'Needs more time', legacy: true,
    hint: 'No longer offered: a teammate set them to Follow-up with “Needs time”.' },
  { value: 'follow_up_other', label: 'Any other reason', legacy: true,
    hint: 'No longer offered: a teammate set them to Follow-up with another reason.' },
  { value: 'qualified_hot', label: 'Hot lead', legacy: true,
    hint: 'Hot leads go straight to an agent, so a sequence here never sends anything.',
    badge: { text: 'HOT', className: 'bg-rose-500/15 text-rose-400 border-rose-500/30' } },
];

export interface SequenceStep {
  /** Stable across edits: the server keeps each lead's place by it. Older steps may have none until saved. */
  id?: string;
  stepOrder: number;
  actionType: ActionType;
  /** Gap before this step, measured from the PREVIOUS step (the first: from joining). 0 is right away. */
  delayMinutes: number;
  messageTemplate: string | null;
  /** A call step: why the AI is calling, given to it as {{call_context}}; optional. */
  voicePrompt: string | null;
  maxAttempts: number;
  onlyIf?: StepConditions;
  voicemail?: StepVoicemail;
}

/** What the editor sends. `stepOrder` is absent: the server uses array order. A new step has no id. */
export interface StepDraft {
  id?: string;
  actionType: ActionType;
  delayMinutes: number;
  messageTemplate?: string | null;
  voicePrompt?: string | null;
  maxAttempts?: number;
  onlyIf?: StepConditions;
  voicemail?: StepVoicemail;
}

export interface Sequence {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: SequenceStatus;
  /** Which temperature auto-enrols here. Null means manual only. */
  enrollTriggers: EnrollTrigger[];
  /** Hours a lead has to answer after the last step before the sequence closes out. */
  closeOutHours: number;
  /** At close-out, a lead who stayed silent is marked unresponsive; false leaves it in follow-up. */
  closeOutUnresponsive: boolean;
  activeCount: number;
  pausedCount: number;
  completedCount: number;
  stoppedCount: number;
  /** When it first went live; null for a draft never launched. */
  launchedAt: string | null;
  createdAt: string;
  steps: SequenceStep[];
}

export interface Enrollment {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string | null;
  temperature: string | null;
  sequenceCode: string | null;
  sequenceName: string | null;
  currentStep: number;
  /** Every step has run; the lead has until nextActionAt to answer before being closed out. */
  awaitingReply?: boolean;
  status: string;
  nextActionAt: string | null;
  enrolledAt: string;
  stoppedReason: string | null;
  lastError: string | null;
  /** 'auto' | 'manual' | 'bulk' — how this lead got here. */
  enrolledBy: string;
  /** Where the lead stands in the sequence, worked out by the server; missing on an older server. */
  phase?: EnrollmentPhase;
  /** The callback the lead asked for, when one is still ahead. */
  callbackAt?: string | null;
  /** With phase 'blocked': why its next step cannot go out (no phone number, no AI assistant, a country the office does not contact...). */
  blockedReason?: string | null;
}

/**
 * What a lead in a sequence is doing now. More than the stored status: a running lead may be
 * waiting for a reply or texting with the AI, and a stopped one may have a callback booked,
 * been moved to another sequence or opted out.
 */
export type EnrollmentPhase =
  | 'scheduled'
  | 'executing'
  | 'waiting_for_response'
  | 'conversation_active'
  /** Running, but its next step cannot go out when it comes due, for a reason known now (blockedReason). */
  | 'blocked'
  | 'callback_pending'
  | 'paused'
  | 'transferred'
  | 'completed'
  | 'stopped'
  | 'suppressed'
  | 'failed';

export const listSequences = (): Promise<Sequence[]> =>
  apiFetch<Sequence[]>('/v1/sequences', { auth: true });

export const listEnrollments = (limit?: number): Promise<Enrollment[]> =>
  apiFetch<Enrollment[]>(`/v1/sequences/enrollments${limit ? `?limit=${limit}` : ''}`, {
    auth: true,
  });

/** Why the office cannot send a text or place an AI call at all (the server's sender-readiness). */
export interface SenderBlock {
  code: 'org_on_hold' | 'no_account' | 'key_rejected' | 'no_number' | 'no_assistant';
  reason: string;
}
export interface SenderReadiness {
  sms: SenderBlock | null;
  voice: SenderBlock | null;
}

export const getSenderReadiness = (): Promise<SenderReadiness> => apiFetch<SenderReadiness>('/v1/sequences/readiness', { auth: true });

/**
 * What the office's setup means for its sequences, in one sentence, and where it is fixed; null when
 * texts and calls can both go. Steps never get used up meanwhile: they wait for the setup.
 */
export function readinessNotice(r: SenderReadiness | null): { text: string; fix: 'ai_settings' | 'pricing' | null } | null {
  const block = r?.sms ?? r?.voice ?? null;
  if (!block) return null;
  const wait = 'Leads in your sequences wait, and no step is used up.';
  switch (block.code) {
    case 'org_on_hold': {
      const ended = block.reason.includes('trial');
      if (ended) return { text: `Texts and AI calls are on hold: the free trial has ended. ${wait}`, fix: 'pricing' };
      return { text: `Texts and AI calls are on hold: the account is suspended. ${wait} Contact RealtyVA support to reactivate it.`, fix: null };
    }
    case 'no_account':
      return { text: `Texts and AI calls can’t go out: Telnyx isn’t connected. ${wait}`, fix: 'ai_settings' };
    case 'key_rejected':
      return { text: `Texts and AI calls can’t go out: Telnyx refused your API key (it was revoked or changed). Save a working key. ${wait}`, fix: 'ai_settings' };
    case 'no_number':
      return { text: `Texts and AI calls can’t go out: no phone number is connected. ${wait}`, fix: 'ai_settings' };
    case 'no_assistant':
      return { text: 'AI calls can’t go out: no AI assistant is attached, so call steps wait (texts still go). No step is used up.', fix: 'ai_settings' };
  }
}

// ------------------------------------------------------------------- authoring

/** How long a sequence may give a lead after its last step, in hours; the server holds the same range. */
export const CLOSE_OUT_HOURS = { min: 1, max: 720, default: 48 } as const;

/** Condition -> its wording, derived so the two can never disagree. */
export const TRIGGER_LABELS: Record<string, string> = Object.fromEntries(
  ENROLL_TRIGGERS.map((t) => [t.value, t.label]),
);

export const createSequence = (body: {
  name: string;
  /** Left out: the server makes one from the name. */
  code?: string;
  description?: string;
  status?: SequenceStatus;
  enrollTriggers?: EnrollTrigger[];
  closeOutHours?: number;
  closeOutUnresponsive?: boolean;
  steps: StepDraft[];
}): Promise<Sequence> =>
  apiFetch<Sequence>('/v1/sequences', { method: 'POST', body, auth: true });

export const updateSequence = (
  id: string,
  body: {
    name?: string;
    description?: string | null;
    status?: SequenceStatus;
    enrollTriggers?: EnrollTrigger[];
    closeOutHours?: number;
    closeOutUnresponsive?: boolean;
    /** "Move it here": these categories leave the other live sequences that hold them, in the same save. */
    takeTriggers?: EnrollTrigger[];
  },
): Promise<Sequence> =>
  apiFetch<Sequence>(`/v1/sequences/${id}`, { method: 'PATCH', body, auth: true });

/**
 * Where a sequence is in its life, as the builder and the list say it: a draft was never
 * launched (switched off, and no lead ever joined), paused was live once, live is on.
 */
export type SequencePhase = 'draft' | 'live' | 'paused';

/** Off after it was ever launched is paused, even if no lead joined yet: only one never launched is a draft. */
export function sequencePhase(
  s: Pick<Sequence, 'status' | 'activeCount' | 'pausedCount' | 'completedCount' | 'stoppedCount'> & { launchedAt?: string | null },
): SequencePhase {
  if (s.status === 'active') return 'live';
  if (s.launchedAt) return 'paused';
  return s.activeCount + s.pausedCount + s.completedCount + s.stoppedCount > 0 ? 'paused' : 'draft';
}

/** Leads in each category now that could start a sequence today; `total` is the ones in any of `triggers`, each once. */
export interface MatchingLeads {
  byTrigger: Partial<Record<EnrollTrigger, number>>;
  total: number;
  /** At most this many start in one go. */
  cap: number;
  /** Only when asked for (the launch dialog): the leads behind `total`, the first `cap` of them. */
  leads?: MatchingLead[];
}

export interface MatchingLead {
  id: string;
  name: string;
  phone: string | null;
}

export const matchingLeads = (triggers: EnrollTrigger[], sequenceId?: string | null, withLeads = false): Promise<MatchingLeads> => {
  const q = new URLSearchParams();
  if (triggers.length) q.set('triggers', triggers.join(','));
  if (sequenceId) q.set('sequenceId', sequenceId);
  if (withLeads) q.set('withLeads', 'true');
  const qs = q.toString();
  return apiFetch<MatchingLeads>(`/v1/sequences/matching${qs ? `?${qs}` : ''}`, { auth: true });
};

/** "Also start the leads that match today": every lead in the sequence's categories now, from its first step. */
export const startMatchingLeads = (id: string, onlyLeadIds?: string[]): Promise<{ matched: number; enrolled: number }> =>
  apiFetch(`/v1/sequences/${id}/enroll`, { method: 'POST', body: { matching: true, ...(onlyLeadIds ? { onlyLeadIds } : {}) }, auth: true });

/** Leads already in a sequence whose next step moved to its new day when the steps were saved; `now` of them get it at the next allowed time, its new day having passed. */
export interface Rescheduled {
  moved: number;
  now: number;
}

/**
 * One step of a lead's way through its sequence (GET /v1/sequences/enrollments/:id). done / failed /
 * skipped: it ran. current: the one it waits for (or a call still going). upcoming: still ahead, with
 * when it is expected. not_reached: the sequence ended before it.
 */
export interface JourneyStep {
  index: number;
  id: string | null;
  channel: StepChannel;
  /** Minutes after joining: the builder's Day N is this over 1440. */
  minute: number;
  onlyIf: StepConditions | null;
  /** The text's wording, or what the call is about. */
  text: string | null;
  state: 'done' | 'failed' | 'skipped' | 'current' | 'upcoming' | 'not_reached';
  /** Text sent, No answer, Voicemail, Skipped, Call queued, Retrying…; null while still ahead. */
  outcome: string | null;
  detail: string | null;
  /** When it ran; for the current step when it is due; for one ahead when it is expected. */
  at: string | null;
  estimated: boolean;
}

/** The wait after the last step: the lead has until `at` to answer. */
export interface JourneyCloseOut {
  state: 'upcoming' | 'current' | 'done' | 'not_reached';
  at: string | null;
  hours: number;
  unresponsive: boolean;
}

export interface EnrollmentJourney {
  enrollment: Enrollment;
  sequence: { id: string; name: string; status: string };
  steps: JourneyStep[];
  closeOut: JourneyCloseOut;
  /** The lead's history while it was in the sequence, newest first, as its History tab reads it. */
  events: LeadEventRow[];
}

export const getEnrollmentJourney = (id: string): Promise<EnrollmentJourney> =>
  apiFetch<EnrollmentJourney>(`/v1/sequences/enrollments/${id}`, { auth: true });

/** Replaces every step. The editor owns the whole list, so PUT rather than PATCH. */
export const replaceSteps = (id: string, steps: StepDraft[]): Promise<Sequence & { rescheduled?: Rescheduled }> =>
  apiFetch<Sequence & { rescheduled?: Rescheduled }>(`/v1/sequences/${id}/steps`, { method: 'PUT', body: { steps }, auth: true });

/** The message after saving a live sequence: whether leads already in it moved to the new days. */
export function liveSaveMessage(r: Rescheduled | null | undefined): string {
  if (!r?.moved) return 'Saved. The live sequence uses your changes now.';
  const leads = r.moved === 1 ? '1 lead already in it moves' : `${r.moved} leads already in it move`;
  if (!r.now) return `Saved. ${leads} to the new days.`;
  const passed =
    r.now < r.moved
      ? `For ${r.now} of them the new day has passed, so they get the step`
      : r.now === 1
        ? 'Its new day has passed, so it gets the step'
        : 'Their new day has passed, so they get the step';
  return `Saved. ${leads} to the new days. ${passed} at the next allowed time.`;
}

/** "Delete" on screen. The server archives rather than deletes: the enrolment history is the point. */
export const archiveSequence = (id: string): Promise<{ archived: true; stoppedEnrollments: number }> =>
  apiFetch(`/v1/sequences/${id}`, { method: 'DELETE', auth: true });

// ------------------------------------------------------------------ enrolment

export const stopEnrollment = (enrollmentId: string): Promise<{ stopped: true }> =>
  apiFetch(`/v1/sequences/enrollments/${enrollmentId}/stop`, { method: 'POST', auth: true });

/** A live sequence a lead can be added to. */
export interface SequenceOption {
  id: string;
  name: string;
  triggers: EnrollTrigger[];
}

/** Where one lead stands for follow-up (GET /v1/sequences/for-lead/:id): in a sequence, or what it can join. */
export interface LeadSequencePlace {
  live: { enrollmentId: string; sequenceId: string; sequenceName: string; paused: boolean } | null;
  /** Why it cannot be added to any sequence now; null when it can. */
  blocked: string | null;
  /** The live sequence for its situation, picked first. */
  suggestedId: string | null;
  options: SequenceOption[];
}

export const getLeadSequencePlace = (leadId: string): Promise<LeadSequencePlace> =>
  apiFetch<LeadSequencePlace>(`/v1/sequences/for-lead/${leadId}`, { auth: true });

/** A lead in Follow-up with nothing running (Follow-ups → Not in a sequence). */
export interface NotRunningLead {
  leadId: string;
  leadName: string;
  leadPhone: string | null;
  situation: EnrollTrigger | null;
  /** Its outreach is paused: added to a sequence, it joins paused. */
  paused: boolean;
  /** Waiting in Leads → Needs review: Approve on its page decides, so the list offers Review, not Add. */
  needsReview?: boolean;
  /** The sequence it was last in and how that ended; null when it never was in one. */
  last: { sequenceName: string | null; status: string; reason: string | null; at: string | null } | null;
  suggestedId: string | null;
}

export const listNotRunning = (limit?: number): Promise<{ total: number; leads: NotRunningLead[] }> =>
  apiFetch(`/v1/sequences/not-running${limit ? `?limit=${limit}` : ''}`, { auth: true });

/** Why the server did not add a lead (POST /v1/sequences/:id/enroll). */
export type EnrollSkipReason =
  | 'dnc'
  | 'already_enrolled'
  | 'not_found'
  | 'in_strategy'
  | 'consent_revoked'
  | 'outcome_status'
  | 'number_not_allowed'
  | 'no_phone'
  | 'needs_review';

export interface EnrollResult {
  matched: number;
  enrolled: number;
  paused?: number;
  /** Put back into a sequence they had stopped part-way: on from that step. */
  resumed?: { leadId: string; step: number }[];
  skipped: { leadId: string; leadName: string; reason: EnrollSkipReason }[];
}

/** Adds leads to a sequence by hand. Needs followup.edit. */
export const addLeadsToSequence = (sequenceId: string, leadIds: string[]): Promise<EnrollResult> =>
  apiFetch<EnrollResult>(`/v1/sequences/${sequenceId}/enroll`, { method: 'POST', body: { leadIds }, auth: true });

const SKIP_TEXT: Record<EnrollSkipReason, string> = {
  dnc: 'they asked not to be contacted',
  already_enrolled: 'they are already in a sequence',
  not_found: 'that lead is gone, or not yours to change',
  in_strategy: 'first-contact outreach is still running for them',
  consent_revoked: 'they withdrew consent',
  outcome_status: 'they already have a result (booked, hot, closed…)',
  number_not_allowed: "the AI doesn't contact their number's country. Add it in Call Assistant → Countries the AI Contacts, then try again",
  no_phone: 'they have no phone number',
  needs_review: 'they are waiting for a decision in Leads → Needs review. Approve them there first',
};

/** The toast after adding one lead to a sequence by hand, in plain words. */
export function addedMessage(r: EnrollResult, leadName: string, sequenceName: string): { ok: boolean; text: string } {
  const skip = r.skipped[0];
  if (r.enrolled === 0) return { ok: false, text: `${leadName} wasn't added: ${skip ? SKIP_TEXT[skip.reason] : 'nothing changed'}.` };
  const step = r.resumed?.[0]?.step;
  const where = step ? ` It goes on from step ${step}, where it stopped.` : '';
  if (r.paused) return { ok: true, text: `Added ${leadName} to ${sequenceName}, paused: their outreach is paused, so nothing goes until you resume it.${where}` };
  return { ok: true, text: `Added ${leadName} to ${sequenceName}.${where}` };
}

// ---------------------------------------------------------------- read-back

/** Why an enrolment stopped, in plain words. Unknown codes fall back to the code made readable. */
const STOP_REASONS: Record<string, string> = {
  opted_out: 'Opted out',
  consent_revoked: 'Consent withdrawn',
  lead_deleted: 'Lead deleted',
  lead_talked: 'Talked to the AI',
  appointment_booked: 'Booked a meeting',
  lead_appointment_booked: 'Booked a meeting',
  lead_appointment_requested: 'Asked for a meeting',
  lead_interested: 'Became a hot lead',
  lead_not_interested: 'Not interested',
  lead_unresponsive: 'Marked unresponsive',
  lead_invalid: 'Wrong or invalid number',
  number_not_allowed: 'Number can’t be contacted',
  not_reached: 'Nothing reached them',
  callback_requested: 'Asked for a callback',
  moved_to_other_sequence: 'Moved to another sequence',
  agent_takeover: 'Taken over by an agent',
  removed_by_user: 'Removed by hand',
  sequence_archived: 'Sequence deleted',
  failed: 'Kept failing',
  merged: 'Merged into another lead',
  lead_merged: 'Merged into another lead',
  lead_closed: 'Lead closed',
  paused: 'Outreach paused',
  outreach_paused: 'Outreach paused',
  no_time_zone: 'Time zone unknown',
};

export const stopReasonLabel = (reason: string): string => {
  if (STOP_REASONS[reason]) return STOP_REASONS[reason];
  const t = reason.replace(/^lead_/, '').replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};
