import { apiFetch } from '../lib/api';
import type { StepConditions, StepVoicemail } from './journey';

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
 * The tick boxes, in the order a person thinks about them: what the call
 * concluded first, then why the lead was parked in follow-up.
 *
 * Grouped so the editor can show the two halves under their own headings —
 * qualification is something the lead did; a follow-up reason is why nothing
 * has come of it yet.
 */
export const ENROLL_TRIGGERS: Array<{
  value: EnrollTrigger;
  group: 'qualified' | 'follow_up';
  label: string;
  hint: string;
  /** Shown as a pill on the card. Only the temperatures carry one — the
   *  follow-up reasons have no established colour and inventing one would
   *  imply a severity ranking that does not exist. */
  badge?: { text: string; className: string };
}> = [
  { value: 'qualified_hot', group: 'qualified', label: 'Qualified as hot',
    hint: 'The AI spoke to them and they are ready to move.',
    badge: { text: 'HOT', className: 'bg-rose-500/15 text-rose-400 border-rose-500/30' } },
  { value: 'qualified_warm', group: 'qualified', label: 'Qualified as warm',
    hint: 'Interested, but not yet.',
    badge: { text: 'WARM', className: 'bg-amber-500/15 text-amber-400 border-amber-500/30' } },
  { value: 'qualified_cold', group: 'qualified', label: 'Qualified as cold',
    hint: 'Spoke to them, no real intent right now.',
    badge: { text: 'COLD', className: 'bg-sky-500/15 text-sky-400 border-sky-500/30' } },
  { value: 'follow_up_no_answer', group: 'follow_up', label: 'No answer',
    hint: 'The strategy ran out and they never picked up or replied.' },
  { value: 'follow_up_not_ready', group: 'follow_up', label: 'Not ready',
    hint: 'They spoke to us, but aren’t ready to move yet.' },
  { value: 'follow_up_callback_requested', group: 'follow_up', label: 'Callback requested',
    hint: 'They asked us to call them back later.' },
  { value: 'follow_up_needs_time', group: 'follow_up', label: 'Needs time',
    hint: 'They want more time before deciding.' },
  { value: 'follow_up_appointment_canceled', group: 'follow_up', label: 'Meeting canceled',
    hint: 'They canceled the meeting they had booked.' },
  { value: 'follow_up_other', group: 'follow_up', label: 'Other',
    hint: 'Moved to follow-up for any other reason.' },
];

export interface SequenceStep {
  stepOrder: number;
  actionType: ActionType;
  /** Gap before this step, measured from the PREVIOUS step — not from enrolment. */
  delayMinutes: number;
  messageTemplate: string | null;
  /** A call step: why the AI is calling, given to it as {{call_context}}. */
  voicePrompt: string | null;
  maxAttempts: number;
  onlyIf?: StepConditions;
  voicemail?: StepVoicemail;
}

/** What the editor sends. `stepOrder` is absent: the server uses array order. */
export interface StepDraft {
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
}

/** The bulk conditions. Every field narrows; an empty filter matches everyone. */
export interface LeadFilter {
  temperature?: Temperature;
  status?: string;
  sourceId?: string;
  createdFrom?: string;
  createdTo?: string;
  /** Never replied to anything. */
  noReply?: boolean;
  /** Never contacted at all. */
  neverContacted?: boolean;
  q?: string;
}

export interface FilterPreview {
  total: number;
  /** The most one call may enrol. A larger match is added in batches. */
  cap: number;
  sample: {
    id: string;
    name: string;
    phone: string | null;
    temperature: string | null;
    status: string;
  }[];
}

export interface EnrollResult {
  matched: number;
  enrolled: number;
  skipped: {
    leadId: string;
    leadName: string;
    /** 'in_strategy' — the strategy engine is still contacting them. */
    reason: 'dnc' | 'already_enrolled' | 'not_found' | 'in_strategy' | 'consent_revoked' | 'finished' | 'callback_pending';
  }[];
  dryRun: boolean;
}

/** Whether this server sends follow-up steps at all. Off, enrolments wait and nothing goes out. */
export const getSequenceSending = () => apiFetch<{ sending: boolean }>('/v1/sequences/status', { auth: true });

export const listSequences = (): Promise<Sequence[]> =>
  apiFetch<Sequence[]>('/v1/sequences', { auth: true });

export const listEnrollments = (limit?: number): Promise<Enrollment[]> =>
  apiFetch<Enrollment[]>(`/v1/sequences/enrollments${limit ? `?limit=${limit}` : ''}`, {
    auth: true,
  });

/**
 * Turn a step gap into the cumulative day it lands on, which is how the spec
 * states the cadence and how a human reads a drip. Steps must be in order.
 */
export const cumulativeDays = (steps: SequenceStep[]): number[] => {
  let running = 0;
  return steps.map((s) => {
    running += s.delayMinutes;
    return Math.round((running / 1440) * 10) / 10;
  });
};

/** "2 days", "4 hours", "30 minutes" — the gap, not the position. */
export const formatDelay = (minutes: number): string => {
  if (minutes >= 1440) {
    const d = Math.round((minutes / 1440) * 10) / 10;
    return `${d} day${d === 1 ? '' : 's'}`;
  }
  if (minutes >= 60) {
    const h = Math.round((minutes / 60) * 10) / 10;
    return `${h} hour${h === 1 ? '' : 's'}`;
  }
  return `${minutes} min`;
};

// ------------------------------------------------------------------- authoring

/** How long a sequence may give a lead after its last step, in hours; the server holds the same range. */
export const CLOSE_OUT_HOURS = { min: 1, max: 720, default: 48 } as const;

/** Condition -> its wording, derived so the two can never disagree. */
export const TRIGGER_LABELS: Record<string, string> = Object.fromEntries(
  ENROLL_TRIGGERS.map((t) => [t.value, t.label]),
);

export const createSequence = (body: {
  name: string;
  code: string;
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
  },
): Promise<Sequence> =>
  apiFetch<Sequence>(`/v1/sequences/${id}`, { method: 'PATCH', body, auth: true });

/** Replaces every step. The editor owns the whole list, so PUT rather than PATCH. */
export const replaceSteps = (id: string, steps: StepDraft[]): Promise<Sequence> =>
  apiFetch<Sequence>(`/v1/sequences/${id}/steps`, { method: 'PUT', body: { steps }, auth: true });

/** Archives rather than deletes — the enrolment history is the point. */
export const archiveSequence = (id: string): Promise<{ archived: true; stoppedEnrollments: number }> =>
  apiFetch(`/v1/sequences/${id}`, { method: 'DELETE', auth: true });

// ------------------------------------------------------------------ enrolment

/** How many leads a set of conditions matches, before anybody commits to texting them. */
export const previewFilter = (filter: LeadFilter): Promise<FilterPreview> =>
  apiFetch<FilterPreview>('/v1/sequences/preview', { method: 'POST', body: filter, auth: true });

export const enrollLeads = (
  sequenceId: string,
  body: { leadIds: string[] } | { filter: LeadFilter },
  dryRun = false,
): Promise<EnrollResult> =>
  apiFetch<EnrollResult>(`/v1/sequences/${sequenceId}/enroll`, {
    method: 'POST',
    body: { ...body, dryRun },
    auth: true,
  });

export const stopEnrollment = (enrollmentId: string): Promise<{ stopped: true }> =>
  apiFetch(`/v1/sequences/enrollments/${enrollmentId}/stop`, { method: 'POST', auth: true });
