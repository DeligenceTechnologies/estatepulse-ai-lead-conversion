import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { stopReasonLabel, type Enrollment, type Sequence } from './sequencesApi';

/**
 * What the "Leads in sequences" table shows for each row, worked out from the
 * enrolment the server sends. Nothing here is stored: it only reads.
 *
 * `currentStep` is the number of the step that runs next (1-based). After the
 * last step the server moves it one past the end, so a finished lead with one
 * step has currentStep 2: shown raw that read "Step 2 of 1". Here it becomes
 * "1 of 1 done".
 */

/** The tabs over the table. "In progress" is running and paused together. */
export type EnrollmentFilter = 'open' | 'finished' | 'stopped' | 'all';

export const ENROLLMENT_FILTERS: ReadonlyArray<{ id: EnrollmentFilter; label: string }> = [
  { id: 'open', label: 'In progress' },
  { id: 'finished', label: 'Finished' },
  { id: 'stopped', label: 'Stopped' },
  { id: 'all', label: 'All' },
];

export const filterOf = (e: Pick<Enrollment, 'status'>): Exclude<EnrollmentFilter, 'all'> =>
  e.status === 'completed' ? 'finished' : e.status === 'stopped' ? 'stopped' : 'open';

export const inFilter = (e: Pick<Enrollment, 'status'>, f: EnrollmentFilter): boolean => f === 'all' || filterOf(e) === f;

export const countByFilter = (rows: ReadonlyArray<Pick<Enrollment, 'status'>>): Record<EnrollmentFilter, number> => {
  const out: Record<EnrollmentFilter, number> = { open: 0, finished: 0, stopped: 0, all: rows.length };
  for (const r of rows) out[filterOf(r)] += 1;
  return out;
};

/** Leads still in progress come first, so the table opens on what can still change; history otherwise. */
export const defaultFilter = (counts: Record<EnrollmentFilter, number>): EnrollmentFilter => (counts.open > 0 ? 'open' : 'all');

/** Digits only, so "+1 289 917" finds "+12899174129". */
const digits = (s: string) => s.replace(/\D/g, '');

/** Name, sequence or phone. Blank matches everything. */
export const matchesSearch = (e: Pick<Enrollment, 'leadName' | 'leadPhone' | 'sequenceName'>, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (e.leadName.toLowerCase().includes(q)) return true;
  if ((e.sequenceName ?? '').toLowerCase().includes(q)) return true;
  const d = digits(q);
  return d.length >= 3 && digits(e.leadPhone ?? '').includes(d);
};

/** "+918447329358" reads as "+91 84473 29358"; anything it cannot read stays as it came. */
export const phoneDisplay = (raw: string | null): string => {
  if (!raw) return '';
  return parsePhoneNumberFromString(raw)?.formatInternational() ?? raw;
};

export interface Progress {
  /** Steps behind the lead: sent, or skipped because their condition did not hold. */
  done: number;
  /** Steps in the sequence now; null when the sequence is gone. */
  total: number | null;
}

/**
 * How far along a lead is. Finished leads and leads waiting out the close-out
 * are past every step. A sequence edited shorter after the lead joined cannot
 * push "done" past "total".
 */
export const progressOf = (e: Pick<Enrollment, 'currentStep' | 'status' | 'awaitingReply'>, total: number | null): Progress => {
  const passed = Math.max(0, e.currentStep - 1);
  if (total === null) return { done: passed, total: null };
  if (e.status === 'completed' || e.awaitingReply) return { done: total, total };
  return { done: Math.min(passed, total), total };
};

/** The words for "how far along": "2 of 3 done", "All 4 done". */
export const progressText = ({ done, total }: Progress): string => {
  if (total === null) return `${done} step${done === 1 ? '' : 's'} done`;
  if (total === 0) return 'No steps';
  return done >= total && total > 1 ? `All ${total} done` : `${done} of ${total} done`;
};

/**
 * `now` is passed in, from a clock the view ticks, rather than read here: the
 * enrolment rows do not change while a step waits, so a countdown that only
 * recomputed when they did would sit at its first value until the step fired.
 */
export const relative = (iso: string | null, now: number): string => {
  if (!iso) return '—';
  const ms = new Date(iso).getTime() - now;
  // Rounded up, so a step 30 seconds away reads "in 1 min", never "due now".
  const mins = Math.ceil(ms / 60_000);
  if (Math.abs(mins) < 60) return mins <= 0 ? 'due now' : `in ${mins} min`;
  const hours = Math.round(mins / 60);
  if (Math.abs(hours) < 48) return hours <= 0 ? 'overdue' : `in ${hours}h`;
  return `in ${Math.round(hours / 24)} days`;
};

/** `waiting`: every step went out and the lead has until the close-out to answer. */
export type StatusTone = 'active' | 'waiting' | 'paused' | 'completed' | 'stopped';

/** The words under the status pill: what happens next, or why it ended. */
export interface StatusLine {
  label: string;
  tone: StatusTone;
  detail: string;
  /** Hover text with the exact time or the last error, when there is one. */
  title?: string;
  optedOut?: boolean;
}

export const ENROLLMENT_STATUS_LABEL: Record<string, string> = { active: 'Running', paused: 'Paused', completed: 'Finished', stopped: 'Stopped' };

/** When a booked callback is due, as the line under "Callback booked". */
const callbackWhen = (iso: string | null | undefined, now: number): string => {
  if (!iso) return 'A callback is set';
  const when = relative(iso, now);
  if (when === 'due now') return 'Calling now';
  if (when === 'overdue') return 'Callback is overdue';
  return `Calls ${when}`;
};

export const statusLine = (
  e: Pick<Enrollment, 'status' | 'currentStep' | 'awaitingReply' | 'nextActionAt' | 'stoppedReason' | 'lastError' | 'phase' | 'callbackAt' | 'blockedReason'>,
  now: number,
  /** Its sequence is switched off: nothing goes out, the lead waits where it is. */
  sequenceOff = false,
): StatusLine => {
  const tone: StatusTone = e.status === 'paused' || e.status === 'completed' || e.status === 'stopped' ? e.status : 'active';
  const label = ENROLLMENT_STATUS_LABEL[e.status] ?? e.status;
  if (e.status === 'completed') return { label, tone, detail: 'Every step done' };
  if (e.status === 'stopped') {
    // The lead asked to be called back: the sequence gave way to that call, which is still ahead.
    if (e.phase === 'callback_pending') {
      return { label: 'Callback booked', tone: 'waiting', detail: callbackWhen(e.callbackAt, now), title: e.callbackAt ? new Date(e.callbackAt).toLocaleString() : undefined };
    }
    if (e.phase === 'failed') return { label, tone, detail: 'Stopped after repeated errors — needs a person', title: e.lastError ?? undefined };
    const reason = e.stoppedReason ? stopReasonLabel(e.stoppedReason) : 'Stopped';
    return { label, tone, detail: reason, title: e.lastError ?? undefined, optedOut: e.stoppedReason === 'opted_out' };
  }
  // Paused means outreach is paused for the lead, not that the sequence is off.
  if (e.status === 'paused') return { label, tone, detail: 'Outreach is paused for this lead' };
  // One word for a sequence that is off, the same as on its card: paused (QA L-32).
  if (sequenceOff) return { label: 'On hold', tone: 'paused', detail: 'The sequence is paused' };
  const when = relative(e.nextActionAt, now);
  const title = e.nextActionAt ? new Date(e.nextActionAt).toLocaleString() : undefined;
  if (e.phase === 'executing') return { label, tone, detail: 'Sending now' };
  // Its next step cannot go out when it comes due (no phone number, no AI assistant, a country the office
  // does not contact...): said from the day it joined, not found on the step's day. The reason says what
  // happens: most wait, unspent; a country the office does not contact ends the sequence at that step.
  if (e.phase === 'blocked') {
    const reason = e.blockedReason || 'Its next step can’t go out yet';
    const due = title ? ` Step ${e.currentStep} is due ${when.startsWith('in ') ? when : 'now'} (${title}).` : '';
    return { label: 'Blocked', tone: 'paused', detail: reason, title: `${reason}${due}` };
  }
  // The lead is texting with the AI: the next step holds until the chat has been quiet a while.
  if (e.phase === 'conversation_active') return { label: 'Lead is texting', tone: 'paused', detail: 'Next step waits until the chat goes quiet', title };
  if (e.awaitingReply || e.phase === 'waiting_for_response') return { label: 'Waiting for reply', tone: 'waiting', detail: `All sent · closes ${when}`, title };
  return { label, tone, detail: `Step ${e.currentStep} ${when}`, title };
};

/** The sequence a row belongs to, and whether it was deleted since. */
export const sequenceOf = (e: Pick<Enrollment, 'sequenceCode'>, byCode: ReadonlyMap<string, Pick<Sequence, 'status' | 'steps'>>) => {
  const seq = e.sequenceCode ? byCode.get(e.sequenceCode) : undefined;
  return { total: seq ? seq.steps.length : null, deleted: !seq || seq.status === 'archived', off: seq?.status === 'inactive' };
};
