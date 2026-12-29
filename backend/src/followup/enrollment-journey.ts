import { CallDisposition, EnrollmentStatus } from '@prisma/client';
import { callOutcome, type FlowCall } from '@/telnyx/lead-flow';
import type { SequenceStep } from './followup.service';

/**
 * One lead's way through its follow-up sequence, step by step, for the step panel on the Follow-ups
 * page: what each step did (a text sent, a call and how it ended, skipped and why), the step it waits
 * for now, and when the steps after it are expected. Worked out from the step log the runner and the
 * call worker write (each entry names its enrolment and step id), and the lead's calls: a call step's
 * calls are those placed after the step went and before the next step began, the same rule as the
 * new-lead outreach's step view (lead-flow.ts).
 */

/** The minute, counted from when the lead joined, each step falls on (the builder's "Day N"). */
export function stepMinutes(steps: Pick<SequenceStep, 'delayMinutes'>[]): number[] {
  let at = 0;
  return steps.map((s) => (at += Math.max(0, s.delayMinutes)));
}

/**
 * done / failed / skipped: it ran. current: the one the lead waits for, or a call still going.
 * upcoming: still ahead. not_reached: the sequence ended before it.
 */
export type JourneyState = 'done' | 'failed' | 'skipped' | 'current' | 'upcoming' | 'not_reached';

export interface JourneyStep {
  /** 1-based, as "Step N" reads everywhere else. */
  index: number;
  id: string | null;
  channel: 'sms' | 'voice';
  /** Minutes after joining: Day N in the builder is this over 1440. */
  minute: number;
  onlyIf: SequenceStep['onlyIf'] | null;
  /** The text's wording, or what the call is about. */
  text: string | null;
  state: JourneyState;
  /** A word or two for the chip: Text sent, No answer, Voicemail, Skipped, Retrying… Null while still ahead. */
  outcome: string | null;
  /** Why it was skipped, failed or is waiting, as the log has it. */
  detail: string | null;
  /** When it ran; for the current step, when it is due; for one still ahead, when it is expected (estimated). */
  at: string | null;
  estimated: boolean;
}

export interface JourneyCloseOut {
  /** current: every step ran and the lead has until `at` to answer. */
  state: 'upcoming' | 'current' | 'done' | 'not_reached';
  at: string | null;
  hours: number;
  /** What happens then: marked Unresponsive, or left in Follow-up. */
  unresponsive: boolean;
}

export interface JourneyLogEntry {
  type: string;
  reason: string | null;
  payload: unknown;
  createdAt: Date;
}

interface JourneyInput {
  steps: SequenceStep[];
  enrollment: { id: string; status: EnrollmentStatus; currentStep: number; nextActionAt: Date | null; completedAt: Date | null };
  closeOutHours: number;
  closeOutUnresponsive: boolean;
  /** The lead's events while it was in the sequence, oldest first. */
  log: JourneyLogEntry[];
  /** The lead's calls while it was in the sequence, oldest first. */
  calls: FlowCall[];
  /** The lead's and the office's names, put into each text step's wording. Left out: the wording stays as written. */
  names?: Record<string, string>;
}

/** The log entries that say how a step went; a step's latest one decides it. */
const DECISIVE = new Set(['step_sent', 'step_skipped', 'step_failed']);
const STEP_ROWS = new Set([...DECISIVE, 'step_started', 'step_retry']);

const fieldOf = (entry: JourneyLogEntry, key: string): unknown =>
  entry.payload && typeof entry.payload === 'object' ? (entry.payload as Record<string, unknown>)[key] : undefined;

const LIVE: EnrollmentStatus[] = [EnrollmentStatus.active, EnrollmentStatus.paused];

/**
 * A text step as this lead reads it: the lead's name and the office's name put in, the way the
 * sender does it (QA L-30: a sent step showed "Hi {First name}" although "Hi Ana" went out).
 * Other details are left as placeholders; the page shows them as their labels.
 */
export function withNames(template: string, names?: Record<string, string>): string {
  if (!names) return template;
  return template
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => (key in names ? names[key] : whole))
    .replace(/[ \t]+/g, ' ')
    .replace(/[ \t]+([,.!?])/g, '$1')
    .trim();
}

export function journeySteps(input: JourneyInput): { steps: JourneyStep[]; closeOut: JourneyCloseOut } {
  const { steps, enrollment: e, log, calls } = input;
  const live = LIVE.includes(e.status);
  const minutes = stepMinutes(steps);
  const mine = log.filter((x) => fieldOf(x, 'enrollmentId') === e.id);
  const ofStep = (s: SequenceStep, index: number) =>
    mine.filter((x) => STEP_ROWS.has(x.type) && (s.id ? fieldOf(x, 'stepId') === s.id : fieldOf(x, 'step') === index));
  // When each step began (its first log entry), so a call step's calls stop where the next step's begin.
  const began = steps.map((s, i) => ofStep(s, i + 1)[0]?.createdAt ?? null);
  const nextBegan = (i: number): Date | null => began.slice(i + 1).find((d): d is Date => d !== null) ?? null;
  const dropped = mine.filter((x) => x.type === 'call_dropped');
  const due = e.nextActionAt;
  const dueMinute = e.currentStep <= steps.length ? minutes[e.currentStep - 1] : null;
  const expected = (i: number): Date | null => (due && dueMinute !== null ? new Date(due.getTime() + (minutes[i] - dueMinute) * 60_000) : null);

  const out = steps.map((s, i): JourneyStep => {
    const index = i + 1;
    const base = {
      index,
      id: s.id ?? null,
      channel: s.actionType,
      minute: minutes[i],
      onlyIf: s.onlyIf ?? null,
      text: (s.actionType === 'sms' ? withNames(s.messageTemplate ?? '', input.names) : s.voicePrompt)?.trim() || null,
      estimated: false,
    };
    const entries = ofStep(s, index);
    const decided = [...entries].reverse().find((x) => DECISIVE.has(x.type));
    if (decided?.type === 'step_skipped') return { ...base, state: 'skipped', outcome: 'Skipped', detail: decided.reason, at: decided.createdAt.toISOString() };
    if (decided?.type === 'step_failed') {
      return { ...base, state: 'failed', outcome: s.actionType === 'voice' ? 'Call failed' : 'Text failed', detail: decided.reason, at: decided.createdAt.toISOString() };
    }
    if (decided?.type === 'step_sent') {
      const at = decided.createdAt.toISOString();
      if (s.actionType === 'sms') return { ...base, state: 'done', outcome: 'Text sent', detail: null, at };
      const until = nextBegan(i);
      const inWindow = (d: Date | undefined) => !!d && d >= decided.createdAt && (!until || d < until);
      const stepCalls = calls.filter((c) => inWindow(c.createdAt));
      const retry = entries.find((x) => x.type === 'step_retry');
      const last = stepCalls[stepCalls.length - 1];
      // A call the carrier failed is placed once more: until the second call is placed, it is a retry.
      if (retry && stepCalls.length < 2 && live) return { ...base, state: 'current', outcome: 'Retrying', detail: retry.reason, at: retry.createdAt.toISOString() };
      if (last) {
        const ended = callOutcome(last);
        // No answer or voicemail is the step done (the next one may be "if the call was missed"); only a call that never went through failed.
        const wentThrough = last.disposition !== CallDisposition.failed && last.disposition !== CallDisposition.invalid_number;
        const state: JourneyState = ended.state === 'current' ? 'current' : ended.state === 'done' || wentThrough ? 'done' : 'failed';
        return { ...base, state, outcome: ended.outcome, detail: null, at: (last.createdAt ?? decided.createdAt).toISOString() };
      }
      const drop = dropped.find((x) => inWindow(x.createdAt));
      if (drop) return { ...base, state: 'failed', outcome: 'Call not placed', detail: drop.reason, at: drop.createdAt.toISOString() };
      return live
        ? { ...base, state: 'current', outcome: 'Call queued', detail: null, at }
        : { ...base, state: 'not_reached', outcome: 'Call not placed', detail: null, at };
    }
    // Nothing decided yet.
    if (!live) return { ...base, state: 'not_reached', outcome: null, detail: null, at: null };
    if (index === e.currentStep) return { ...base, state: 'current', outcome: null, detail: null, at: due?.toISOString() ?? null };
    if (index > e.currentStep) {
      const at = expected(i);
      return { ...base, state: 'upcoming', outcome: null, detail: null, at: at?.toISOString() ?? null, estimated: true };
    }
    // Behind the lead with nothing on record: added in front of where it already was.
    return { ...base, state: 'skipped', outcome: 'Not sent', detail: 'Added to the sequence after the lead had passed this point', at: null };
  });

  // A call still going (queued, ringing, being retried) is the one to watch: the step after it waits behind it.
  const waiting = e.currentStep - 1;
  if (out[waiting]?.state === 'current' && out.slice(0, waiting).some((s) => s.state === 'current')) out[waiting] = { ...out[waiting], state: 'upcoming' };
  const lastExpected = steps.length ? expected(steps.length - 1) : null;
  const closeOut: JourneyCloseOut = {
    hours: input.closeOutHours,
    unresponsive: input.closeOutUnresponsive,
    ...(e.status === EnrollmentStatus.completed
      ? { state: 'done' as const, at: e.completedAt?.toISOString() ?? null }
      : !live
        ? { state: 'not_reached' as const, at: null }
        : e.currentStep > steps.length
          ? { state: 'current' as const, at: due?.toISOString() ?? null }
          : { state: 'upcoming' as const, at: lastExpected ? new Date(lastExpected.getTime() + input.closeOutHours * 3_600_000).toISOString() : null }),
  };
  return { steps: out, closeOut };
}
