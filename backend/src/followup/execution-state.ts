import { EnrollmentStatus } from '@prisma/client';

/**
 * Where a lead stands in a follow-up sequence, for people. The database keeps four enrolment
 * statuses (active, paused, completed, stopped) and the reason it stopped; everything finer
 * (waiting for a reply, a chat going on, a callback booked, moved to another sequence, opted
 * out, failed) is worked out from those and a few facts about the lead, here, so it can never
 * disagree with what the runner does.
 */
export type ExecutionPhase =
  /** Running; the next step is due at nextActionAt. */
  | 'scheduled'
  /** A runner has claimed the step and is sending it right now. */
  | 'executing'
  /** Every step has gone out; the lead has until nextActionAt to answer before the close-out. */
  | 'waiting_for_response'
  /** Running, but the lead texted within the office's chat quiet time: the next step waits for the chat to go quiet. */
  | 'conversation_active'
  /**
   * Running, but the step it waits for cannot go out when it comes due, for a reason known now (no
   * phone number or AI assistant connected, consent the office requires, no time zone, a country the
   * office does not contact): step-blocker.ts. Said from the day the lead joins, not found on the day.
   */
  | 'blocked'
  /** Ended for a callback the lead asked for, which is still ahead. */
  | 'callback_pending'
  | 'paused'
  /** Ended because something else now decides the next contact: the lead talked on a call, or moved to another sequence. */
  | 'transferred'
  | 'completed'
  | 'stopped'
  /** Ended by an opt-out, withdrawn consent or a number the office may not contact. */
  | 'suppressed'
  /** Ended because its steps kept failing; a person has been flagged. */
  | 'failed';

/** The enrolment moves allowed. completed and stopped are final: going back to a sequence makes a new enrolment. */
export const ENROLLMENT_MOVES: Readonly<Record<EnrollmentStatus, readonly EnrollmentStatus[]>> = {
  [EnrollmentStatus.active]: [EnrollmentStatus.paused, EnrollmentStatus.completed, EnrollmentStatus.stopped],
  [EnrollmentStatus.paused]: [EnrollmentStatus.active, EnrollmentStatus.stopped],
  [EnrollmentStatus.completed]: [],
  [EnrollmentStatus.stopped]: [],
};

export const canMoveEnrollment = (from: EnrollmentStatus, to: EnrollmentStatus): boolean => ENROLLMENT_MOVES[from].includes(to);

/** Stops that are a compliance block on the lead or the number. */
export const SUPPRESSION_STOPS: readonly string[] = ['opted_out', 'consent_revoked', 'number_not_allowed'];
/** Stops where something else took over the lead's next contact; the same sequence can be taken up again (RESUMABLE_STOPS). */
export const TRANSFER_STOPS: readonly string[] = ['lead_talked', 'moved_to_other_sequence', 'callback_requested'];
export const FAILURE_STOP = 'failed';

/** Why an enrolment ended, in a sentence for the lead's history. Unknown codes read as the code. */
export const STOP_REASON_TEXT: Readonly<Record<string, string>> = {
  opted_out: 'The lead opted out',
  consent_revoked: 'The lead withdrew consent to be contacted',
  lead_deleted: 'The lead was deleted',
  lead_merged: 'The lead was merged into another lead',
  lead_talked: 'The lead talked on a call; what they said decides what comes next',
  appointment_booked: 'A meeting with the lead is on the calendar',
  lead_appointment_booked: 'The lead booked a meeting',
  lead_appointment_requested: 'The lead asked for a meeting',
  lead_interested: 'The lead became a hot lead and went to an agent',
  lead_not_interested: 'The lead said they are not interested',
  lead_unresponsive: 'The lead was marked unresponsive',
  lead_invalid: 'Wrong or invalid number',
  lead_closed: 'The lead was closed',
  number_not_allowed: 'The number cannot be contacted (country or number type)',
  not_reached: 'Nothing the sequence sent reached the lead',
  callback_requested: 'The lead asked for a callback, which now comes first',
  moved_to_other_sequence: 'Moved to the sequence for what the lead said or was set to',
  removed_by_user: 'Removed from the sequence by a person',
  sequence_archived: 'The sequence was deleted',
  failed: 'Its steps kept failing; a person was flagged',
  exhausted: 'Every step ran and the lead did not answer',
  lead_responded: 'Every step ran; the lead answered along the way',
  // Pauses, resumes and joins: the same history line explains them.
  paused: "The lead's outreach was paused",
  outreach_paused: "The lead's outreach was paused",
  outreach_resumed: "The lead's outreach was resumed",
  no_time_zone: "The lead's time zone could not be worked out for three days; a person was asked to set it",
  enrolled: 'Joined the sequence',
  resumed_where_it_left_off: 'Joined the sequence again, from the step it had reached',
  added_by_hand: 'Added to the sequence by a person',
  added_with_matching_leads: 'Added with the leads that match the sequence',
  joined_paused: "Joined the sequence paused: the lead's outreach is paused, so its steps wait until it is resumed",
};

export const stopReasonText = (code: string): string => STOP_REASON_TEXT[code] ?? code.replace(/_/g, ' ');

export interface PhaseInput {
  status: EnrollmentStatus;
  currentStep: number;
  lockedBy: string | null;
  stoppedReason: string | null;
}

export interface PhaseFacts {
  /** Steps in the sequence now; null when the sequence is gone. */
  stepCount: number | null;
  /** The lead's latest text to us. */
  lastInboundAt: Date | null;
  /** The office's chat quiet time: a sequence step waits this long after the lead's last text. */
  chatQuietMinutes: number;
  /** A callback the lead asked for. */
  callbackAt: Date | null;
  now: Date;
  /** Why the next step cannot go out (step-blocker.ts); null or absent when nothing known stands in the way. */
  blocker?: string | null;
}

export function executionPhase(e: PhaseInput, f: PhaseFacts): ExecutionPhase {
  if (e.status === EnrollmentStatus.completed) return 'completed';
  if (e.status === EnrollmentStatus.paused) return 'paused';
  if (e.status === EnrollmentStatus.stopped) {
    const reason = e.stoppedReason ?? '';
    if (SUPPRESSION_STOPS.includes(reason)) return 'suppressed';
    if (reason === FAILURE_STOP) return 'failed';
    if (reason === 'callback_requested' && f.callbackAt && f.callbackAt.getTime() > f.now.getTime()) return 'callback_pending';
    if (TRANSFER_STOPS.includes(reason)) return 'transferred';
    return 'stopped';
  }
  if (e.lockedBy) return 'executing';
  if (f.stepCount !== null && e.currentStep > f.stepCount) return 'waiting_for_response';
  if (f.blocker) return 'blocked';
  const quietMs = f.chatQuietMinutes * 60_000;
  if (quietMs > 0 && f.lastInboundAt && f.lastInboundAt.getTime() + quietMs > f.now.getTime()) return 'conversation_active';
  return 'scheduled';
}

/** The lead-event type an enrolment move is logged as. */
export const LIFECYCLE_EVENT: Readonly<Record<'enrolled' | EnrollmentStatus | 'resumed', string>> = {
  enrolled: 'sequence_enrolled',
  resumed: 'sequence_resumed',
  [EnrollmentStatus.active]: 'sequence_resumed',
  [EnrollmentStatus.paused]: 'sequence_paused',
  [EnrollmentStatus.completed]: 'sequence_completed',
  [EnrollmentStatus.stopped]: 'sequence_stopped',
};
