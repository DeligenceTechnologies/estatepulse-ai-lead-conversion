import { STATUS_LABELS } from '../lib/leadStatus';
import { formatDateTime } from '../lib/datetime';
import type { LeadStatus } from '../types';
import { stopReasonLabel } from './sequencesApi';

/**
 * The lead window's History tab: what the outreach and the follow-up
 * sequences did for one lead, one row per lead event, in plain words.
 *
 * Built from GET /leads/:id/events. Only what a person needs is shown: the
 * action, how it went and why. Payload JSON, idempotency keys and provider ids
 * stay on the server. Rows from before a field existed simply lack it, so
 * every payload field is optional here.
 */

/** One row of GET /leads/:id/events, newest first. */
export interface LeadEventRow {
  id: string;
  type: string;
  fromStatus: string | null;
  toStatus: string | null;
  reason: string | null;
  channel: 'sms' | 'voice' | null;
  source: string;
  actorType: string;
  actorId: string | null;
  callId: string | null;
  payload: unknown;
  createdAt: string;
  /** The name of the sequence the event belongs to; missing on an older server. */
  sequenceName?: string | null;
}

/** The badge on each row. */
export type HistoryOutcome = 'done' | 'scheduled' | 'skipped' | 'waiting' | 'failed' | 'cancelled' | 'blocked' | 'info';

export const OUTCOME_LABELS: Record<HistoryOutcome, string> = {
  done: 'Done',
  scheduled: 'Scheduled',
  skipped: 'Skipped',
  waiting: 'Waiting',
  failed: 'Failed',
  cancelled: 'Cancelled',
  blocked: 'Blocked',
  info: 'Info',
};

export interface HistoryItem {
  id: string;
  /** ISO time of the event. */
  at: string;
  title: string;
  /** Why, in a sentence; null when there is nothing to add. */
  detail: string | null;
  outcome: HistoryOutcome;
  channel: 'sms' | 'voice' | null;
}

interface StepCondition {
  kind?: 'lastCallMissed' | 'noReply';
  met?: boolean;
  lastCall?: string | null;
  replied?: boolean;
}

/** The payload fields any event may carry; all optional. */
interface Payload {
  step?: number;
  condition?: StepCondition;
  reasonCode?: string;
  resumed?: boolean;
  disposition?: string;
  durationSeconds?: number | null;
  at?: string;
  spoken?: string;
  attempt?: number;
  intent?: string;
  outcome?: string;
}

const MAX_DETAIL = 240;

const payloadOf = (e: LeadEventRow): Payload =>
  e.payload && typeof e.payload === 'object' && !Array.isArray(e.payload) ? (e.payload as Payload) : {};

const trimmed = (text: string | null | undefined): string | null => {
  const t = (text ?? '').trim();
  if (!t) return null;
  return t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1).trimEnd()}…` : t;
};

/** "text_back_sent" -> "Text back sent": how an event the app has no words for still reads. */
export const humanize = (type: string): string => {
  const t = type.replace(/_/g, ' ').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Event';
};

const statusLabel = (s: string | null): string => (s && s in STATUS_LABELS ? STATUS_LABELS[s as LeadStatus] : s ? humanize(s) : 'unknown');

/** How a call ended, as the end of "Call not answered (…)". */
const DISPOSITION_WORDS: Record<string, string> = {
  no_answer: 'no answer',
  busy: 'line busy',
  rejected: 'declined',
  voicemail: 'voicemail',
  short: 'hung up right away',
  failed: 'the call did not go through',
  invalid_number: 'the number does not exist',
  connected: 'answered',
};

const stepNumber = (p: Payload): number | null => (typeof p.step === 'number' && Number.isFinite(p.step) && p.step > 0 ? p.step : null);

/**
 * Which step an event is about: "step 2 of No-answer follow-up" for a sequence,
 * "new-lead outreach" for the strategy (its steps have no number). Empty when
 * nothing is known.
 */
function stepRef(e: LeadEventRow, p: Payload): string {
  if (e.source === 'strategy') return 'new-lead outreach';
  const n = stepNumber(p);
  const name = e.sequenceName?.trim();
  if (n && name) return `step ${n} of ${name}`;
  if (n) return `step ${n}`;
  return name ?? '';
}

const withRef = (head: string, ref: string) => (ref ? `${head} — ${ref}` : head);

/** What the step's "Only if…" found, in words; null when the step has no condition or the server did not say. */
export function conditionSentence(c: StepCondition | undefined): string | null {
  if (!c || typeof c.met !== 'boolean') return null;
  if (c.kind === 'lastCallMissed') {
    if (c.met) return `Sent because the last call was not answered${c.lastCall && DISPOSITION_WORDS[c.lastCall] ? ` (${DISPOSITION_WORDS[c.lastCall]})` : ''}.`;
    if (c.lastCall === 'failed' || c.lastCall === 'invalid_number') return 'Skipped because the last call did not go through, so there was no missed call to follow up.';
    if (!c.lastCall) return 'Skipped because no call had ended yet.';
    return 'Skipped because the last call was answered.';
  }
  if (c.kind === 'noReply') return c.met ? 'Sent because the lead had not replied.' : 'Skipped because the lead replied.';
  return null;
}

/** Sequence lifecycle reasons that end a sequence because it may not contact the lead. */
const BLOCKED_REASONS = new Set(['opted_out', 'consent_revoked', 'number_not_allowed', 'lead_invalid']);

/** Why a sequence finished, in words. */
const FINISHED_REASONS: Record<string, string> = {
  exhausted: 'Every step ran',
  lead_responded: 'The lead responded',
};

const durationText = (seconds: number | null | undefined): string | null => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  if (seconds < 60) return `${Math.round(seconds)} sec`;
  return `${Math.round(seconds / 60)} min`;
};

/** How a callback time reads in a title; formatted in the app's display zone. */
export type WhenFormatter = (iso: string) => string;
const defaultWhen: WhenFormatter = (iso) => formatDateTime(iso, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

const item = (e: LeadEventRow, title: string, outcome: HistoryOutcome, detail: string | null = trimmed(e.reason)): HistoryItem => ({
  id: e.id,
  at: e.createdAt,
  title,
  detail,
  outcome,
  channel: e.channel ?? null,
});

/** One event as a History row; null for the bookkeeping rows nobody needs to see (a step being started). */
export function historyItem(e: LeadEventRow, when: WhenFormatter = defaultWhen): HistoryItem | null {
  const p = payloadOf(e);
  const ref = stepRef(e, p);
  const sequence = e.sequenceName?.trim() || 'Follow-up sequence';
  const voice = e.channel === 'voice';

  switch (e.type) {
    // The claim a step takes before it sends: the row after it says how it went.
    case 'step_started':
      return null;

    case 'step_sent': {
      const condition = conditionSentence(p.condition);
      const reason = e.reason && e.reason.trim() !== 'Call queued' ? trimmed(e.reason) : null;
      return item(e, withRef(voice ? 'AI call placed' : 'Text sent', ref), 'done', condition ?? reason);
    }
    case 'step_skipped': {
      const n = stepNumber(p);
      const head = e.source === 'strategy' ? 'Outreach step skipped' : n ? `Step ${n} skipped` : 'Step skipped';
      const tail = e.source === 'strategy' ? '' : (e.sequenceName?.trim() ?? '');
      return item(e, withRef(head, tail), 'skipped', conditionSentence(p.condition) ?? trimmed(e.reason));
    }
    case 'step_held':
      return item(e, withRef(voice ? 'AI call waiting' : 'Text waiting', ref), 'waiting');
    case 'step_failed':
      return item(e, withRef(voice ? 'AI call failed' : 'Text failed', ref), 'failed');
    case 'step_retry':
      return item(e, withRef(voice ? 'AI call will be tried again' : 'Text will be tried again', ref), 'scheduled');
    case 'call_dropped':
      return item(e, 'Queued AI call not placed', 'cancelled');

    case 'sequence_enrolled': {
      const n = stepNumber(p);
      return item(e, `Started ${sequence}${p.resumed && n ? `, picking up at step ${n}` : ''}`, 'scheduled');
    }
    // The owner changed the sequence's days: the step this lead waits for moved to its new day.
    case 'sequence_rescheduled': {
      const n = stepNumber(p);
      const at = typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) ? when(p.at) : null;
      return item(e, `${sequence}: ${n ? `step ${n}` : 'next step'} moved${at ? ` to ${at}` : ''}`, 'scheduled');
    }
    case 'sequence_paused':
      return item(e, `${sequence} paused`, 'waiting');
    case 'sequence_resumed':
      return item(e, `${sequence} resumed`, 'scheduled');
    case 'sequence_completed': {
      const code = p.reasonCode ?? '';
      return item(e, `${sequence} finished`, 'done', trimmed(e.reason) ?? FINISHED_REASONS[code] ?? (code ? stopReasonLabel(code) : null));
    }
    case 'sequence_stopped': {
      const code = p.reasonCode ?? '';
      const detail = trimmed(e.reason) ?? (code ? stopReasonLabel(code) : null);
      if (code === 'moved_to_other_sequence') return item(e, 'Moved to another sequence', 'info', detail);
      if (BLOCKED_REASONS.has(code)) return item(e, `${sequence} stopped`, 'blocked', detail);
      if (code === 'failed') return item(e, `${sequence} stopped`, 'failed', detail);
      return item(e, `${sequence} stopped`, 'cancelled', detail);
    }

    case 'call_ended': {
      const d = p.disposition ?? '';
      if (d === 'connected') {
        const talk = durationText(p.durationSeconds);
        return item(e, `AI call answered${talk ? ` (${talk})` : ''}`, 'done', null);
      }
      if (d === 'invalid_number') return item(e, 'Call failed: the number does not exist', 'failed', null);
      if (d === 'failed') return item(e, 'Call did not go through', 'failed', trimmed(e.reason));
      return item(e, `Call not answered${DISPOSITION_WORDS[d] ? ` (${DISPOSITION_WORDS[d]})` : ''}`, 'info', null);
    }
    case 'voicemail_left':
      return item(e, 'Voicemail left', 'done');

    case 'callback_scheduled': {
      const at = typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) ? when(p.at) : (p.spoken ?? null);
      return item(e, at ? `Callback booked for ${at}` : 'Callback booked', 'scheduled');
    }
    case 'callback_missed':
      return item(e, `Callback not answered${typeof p.attempt === 'number' ? ` (try ${p.attempt})` : ''}`, 'info', null);
    case 'callback_done':
      return item(e, 'Callback done', 'done');

    case 'status_changed':
      return item(e, `Status changed to ${statusLabel(e.toStatus)}`, 'info');
    case 'contact_held':
      return item(e, voice ? 'AI call on hold' : 'Contact on hold', 'waiting');
    case 'strategy_stopped':
      return item(e, 'New-lead outreach stopped', 'cancelled');
    case 'outreach_paused':
      return item(e, 'Outreach paused', 'waiting');
    case 'outreach_resumed':
      return item(e, 'Outreach resumed', 'scheduled');
    case 'outreach_stopped':
      return item(e, 'Outreach stopped', 'cancelled');

    case 'sms_intent': {
      const intent = p.intent ?? '';
      const read = intent === 'opt_out' ? 'a request to stop' : intent === 'wrong_number' ? 'a wrong number' : intent === 'not_interested' ? 'not interested' : intent ? humanize(intent).toLowerCase() : 'a reply';
      return item(e, `Text read as ${read}`, 'info');
    }
    case 'sms_intent_failed':
      return item(e, 'A text could not be checked for an opt-out', 'failed');
    case 'opted_out':
      return item(e, `Opted out${e.channel === 'sms' ? ' by text' : e.channel === 'voice' ? ' on a call' : ''}`, 'blocked');
    case 'opted_in':
      return item(e, 'Opted back in by text', 'info');
    case 'consent_recorded':
      return item(e, 'Consent recorded', 'done');

    case 'text_back_scheduled':
      return item(e, 'Text back scheduled', 'scheduled');
    case 'text_back_sent':
      return item(e, 'Text back sent', 'done');
    case 'text_back_cancelled':
      return item(e, 'Text back cancelled', 'cancelled');
    case 'text_back_dropped':
      return item(e, 'Text back not sent', 'cancelled');
    case 'text_sent':
      return item(e, 'Text sent by an agent', 'done');

    case 'outcome_reported':
      return item(e, p.outcome ? `AI reported: ${humanize(p.outcome).toLowerCase()}` : 'AI reported an outcome', 'info');
    case 'timezone_set':
      return item(e, 'Time zone set', 'info');
    case 'created_from_sms':
      return item(e, 'Lead created from a text', 'info');
    case 'chat_handed_back':
      return item(e, 'Chat handed back to the AI', 'info');
    case 'review_approved':
      return item(e, 'Review approved', 'done');
    case 'merged':
      return item(e, 'Merged with another lead', 'info');
    case 'lead_edited':
      return item(e, 'Lead details edited', 'info');

    default:
      return item(e, humanize(e.type), 'info');
  }
}

/** Every event as a row, newest first as the server sends them, with the hidden ones left out. */
export function leadHistory(events: readonly LeadEventRow[], when: WhenFormatter = defaultWhen): HistoryItem[] {
  return events.map((e) => historyItem(e, when)).filter((i): i is HistoryItem => i !== null);
}
