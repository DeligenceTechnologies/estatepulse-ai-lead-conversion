import { CALL_CONTEXT_MAX_CHARS, STEP_VOICEMAILS, type StepVoicemail } from '@/followup/journey';

export const DEFAULT_CALL_LIMIT = 5;

/** A call answered for at least this long was a conversation, not a pick-up-and-hang-up. */
export const CONVERSATION_MIN_SECS = 20;

export type CallSource = 'strategy' | 'followup' | 'callback';

export interface CallJobData {
  orgId: string;
  leadId: string;
  source: CallSource;
  sequenceId?: string;
  /** A sequence call: the enrolment and step that queued it. The worker drops it when that enrolment is no longer running, so a call queued by an enrolment that ended never rings for a later one. */
  enrollmentId?: string;
  step?: number;
  /**
   * The id of that step. Saving the steps renumbers them (a step added in front moves every later one
   * down), so the worker finds the step's place now by its id; `step` alone is the place it had then.
   */
  stepId?: string;
  /** The runner's one retry of a sequence call that failed on the carrier's or Telnyx's side (not a new touch). */
  providerRetry?: boolean;
  /** A callback: the time it was set for. The job is dropped when the lead's callback has since moved or been cleared. */
  callbackAt?: string;
  /** The one retry after Telnyx or the network failed the dial has been used. */
  dialRetried?: boolean;
  /**
   * Set (in Redis, on the job) right before placeCall and cleared once Telnyx's answer is handled. A
   * run of the job that finds it set comes after one that never came back from the dial (the server
   * stopped): the call may be ringing, so the job is never dialed again on a guess.
   */
  dialing?: string;
  /** When the dial that the one retry follows went out: the retry is not placed if a call to the lead is on record since. */
  firstDialAt?: string;
  /** What the step that placed it wants from this call. */
  voicemail?: StepVoicemail;
  context?: string;
}

/**
 * What a journey step wants from one call, carried in the call's client_state
 * so every webhook of it (on whichever server) knows it.
 */
export interface CallIntent {
  voicemail?: StepVoicemail;
  context?: string;
  /** False when the call was dialed without answering-machine detection: no verdict will come. */
  amd?: boolean;
}

/** The intent in a webhook's client_state; anything unreadable is none. */
export function callIntent(clientState: unknown): CallIntent {
  if (typeof clientState !== 'string' || !clientState) return {};
  try {
    const raw = JSON.parse(Buffer.from(clientState, 'base64').toString('utf8')) as Record<string, unknown>;
    const voicemail = STEP_VOICEMAILS.find((v) => v === raw.voicemail);
    const context = typeof raw.context === 'string' && raw.context.trim() ? raw.context.trim().slice(0, CALL_CONTEXT_MAX_CHARS) : undefined;
    return { ...(voicemail ? { voicemail } : {}), ...(context ? { context } : {}), ...(raw.amd === false ? { amd: false } : {}) };
  } catch {
    return {};
  }
}

/**
 * Who a call is for, from its client_state, when the call worker dialed it (it sets `dial`, the job
 * id, with the organization and lead on every lead call). Null for anything else: a transfer leg, a
 * call from before `dial` was set, or a client_state that cannot be read.
 */
export function dialOf(clientState: unknown): { orgId: string; leadId: string; dial: string } | null {
  if (typeof clientState !== 'string' || !clientState) return null;
  try {
    const raw = JSON.parse(Buffer.from(clientState, 'base64').toString('utf8')) as Record<string, unknown>;
    const { orgId, leadId, dial } = raw;
    if (typeof orgId !== 'string' || typeof leadId !== 'string' || typeof dial !== 'string' || !orgId || !leadId || !dial) return null;
    return { orgId, leadId, dial };
  } catch {
    return null;
  }
}

export interface EnqueueCallOptions {
  dedupeKey: string;
}
