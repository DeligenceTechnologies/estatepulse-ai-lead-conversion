import type { StrategyStep } from './strategiesApi';
import type { EnrollTrigger, StepDraft } from './sequencesApi';

/** When a strategy or sequence step runs; both set means both must hold. Unset: always. */
export interface StepConditions {
  /** Only if the last call was not answered (no answer, voicemail, busy, declined, hung up at once); a call that did not go through is not a missed call. */
  lastCallMissed?: boolean;
  /** Only if the lead has not texted back since this journey started. */
  noReply?: boolean;
}

export type StepChannel = 'sms' | 'voice';

/**
 * A step's condition is about the step right before it: after a text, whether
 * the lead replied; after a call, whether it was answered. The first step has
 * nothing before it and always runs. The server applies the same rule on save,
 * and skips a step with a condition when the step before it was skipped.
 */
export const allowedConditions = (previous?: StepChannel) => ({ lastCallMissed: previous === 'voice', noReply: previous === 'sms' });

export function fitConditions(onlyIf: StepConditions | undefined, previous?: StepChannel): StepConditions | undefined {
  if (previous === 'voice' && onlyIf?.lastCallMissed) return { lastCallMissed: true };
  if (previous === 'sms' && onlyIf?.noReply) return { noReply: true };
  return undefined;
}

/** The steps with each condition refitted to its place, after any add, move, removal or channel change. */
export function fitSteps<T extends { onlyIf?: StepConditions }>(steps: T[], channelOf: (step: T) => StepChannel): T[] {
  return steps.map((step, i) => {
    const onlyIf = fitConditions(step.onlyIf, i > 0 ? channelOf(steps[i - 1]) : undefined);
    if (!!onlyIf?.lastCallMissed === !!step.onlyIf?.lastCallMissed && !!onlyIf?.noReply === !!step.onlyIf?.noReply) return step;
    return { ...step, onlyIf };
  });
}

/** On a call step: the AI Settings voicemail setting, always leave the message, or never leave one. */
export type StepVoicemail = 'default' | 'leave' | 'skip';

/** Per lead, per local day. 0 switches a limit off. */
export interface ContactLimits {
  callsPerDay: number;
  smsPerDay: number;
  /** After a call the lead declined or was busy for, the next call waits this long (a callback they asked for does not). */
  redialGapMinutes: number;
  /** A follow-up step waits this long after the lead's last text, so it never lands in a chat. */
  chatQuietMinutes: number;
}

export const DEFAULT_LIMITS: ContactLimits = { callsPerDay: 2, smsPerDay: 3, redialGapMinutes: 30, chatQuietMinutes: 30 };

/**
 * Whose consent a channel needs. 'any': every lead is contacted unless they withdrew
 * consent (leads from forms, webhooks and CRMs filled in their own details). 'recorded':
 * only leads whose consent is on record (a consent box ticked, approved in consent review,
 * or the lead texted START). A callback the lead asked for is not held by it.
 */
export type ConsentRequirement = 'any' | 'recorded';

/**
 * Canada (CASL): implied consent to text runs out. An inquiry gives it for up to 6 months, a business
 * relationship (a purchase, lease or contract) for up to 24; an office may shorten either, never lengthen.
 */
export interface CaslPolicy {
  enabled: boolean;
  inquiryMonths: number;
  relationshipMonths: number;
}

export interface ConsentPolicy {
  sms: ConsentRequirement;
  voice: ConsentRequirement;
  /** Leads that came from a CRM, a spreadsheet or a file, on both channels; form leads are not held by it. */
  imports: ConsentRequirement;
  casl: CaslPolicy;
}

export const CASL_LIMITS = { inquiryMonths: 6, relationshipMonths: 24 } as const;
export const DEFAULT_CASL_POLICY: CaslPolicy = { enabled: true, ...CASL_LIMITS };
export const DEFAULT_CONSENT_POLICY: ConsentPolicy = { sms: 'any', voice: 'any', imports: 'any', casl: DEFAULT_CASL_POLICY };

const requirementOf = (v: unknown): ConsentRequirement => (v === 'recorded' ? 'recorded' : 'any');
const monthsOf = (v: unknown, max: number) => (typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= max ? v : max);
const objectOf = (raw: unknown): Record<string, unknown> => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {});

/** The stored policy, each part checked; anything missing or unknown is the default, as the server reads it. */
export function consentPolicyOf(raw: unknown): ConsentPolicy {
  const v = objectOf(raw);
  const c = objectOf(v.casl);
  return {
    sms: requirementOf(v.sms),
    voice: requirementOf(v.voice),
    imports: requirementOf(v.imports),
    casl: {
      enabled: c.enabled !== false,
      inquiryMonths: monthsOf(c.inquiryMonths, CASL_LIMITS.inquiryMonths),
      relationshipMonths: monthsOf(c.relationshipMonths, CASL_LIMITS.relationshipMonths),
    },
  };
}

/**
 * Where the steps plan more AI calls or texts on one day than the daily limits
 * allow, as a sentence; null when they fit. Days count from the start (`firstDay`),
 * as each step's day pill does. The extras are not lost: they wait for the next
 * day, which is what the sentence says. `at` is each step's minutes from the start.
 */
export function dailyLimitClash(
  steps: { channel: StepChannel; at: number }[],
  limits: Pick<ContactLimits, 'callsPerDay' | 'smsPerDay'>,
  /** What the day the lead starts is called: Day 1 in outreach, Day 0 in a follow-up sequence. */
  firstDay = 1,
): string | null {
  const counts = new Map<string, { day: number; channel: StepChannel; n: number }>();
  for (const s of steps) {
    const day = Math.floor(s.at / 1440) + firstDay;
    const key = `${day}:${s.channel}`;
    counts.set(key, { day, channel: s.channel, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  const over = [...counts.values()]
    .sort((a, b) => a.day - b.day || (a.channel === 'voice' ? -1 : 1))
    .find((c) => {
      const cap = c.channel === 'voice' ? limits.callsPerDay : limits.smsPerDay;
      return cap > 0 && c.n > cap;
    });
  if (!over) return null;
  const cap = over.channel === 'voice' ? limits.callsPerDay : limits.smsPerDay;
  const what = over.channel === 'voice' ? 'AI calls' : 'texts';
  const extra = over.n - cap;
  return `Day ${over.day} has up to ${over.n} ${what}, but your contact rules allow ${cap} a day, so ${extra === 1 ? 'the last one waits' : `the last ${extra} wait`} until the next day.`;
}

export const CALL_CONTEXT_MAX_CHARS = 500;

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** The law's widest contact window, on the lead's clock; an office may only narrow it. */
export const LEGAL_WINDOW = { from: '08:00', to: '21:00' } as const;
export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * The contact hours as shown, from the window as stored: the quiet hours are the
 * inverse of the contact hours (contact 08:00 to 21:00 is quiet 21:00 to 08:00),
 * clamped to what the law allows anyway.
 */
export function contactWindowOf(g: {
  respectQuietHours?: boolean;
  quietHours?: { start: string; end: string };
}): { from: string; to: string } {
  if (g.respectQuietHours === false || !g.quietHours?.start || !g.quietHours?.end) return { ...LEGAL_WINDOW };
  const from = g.quietHours.end;
  const to = g.quietHours.start;
  if (!HHMM.test(from) || !HHMM.test(to)) return { ...LEGAL_WINDOW };
  return { from: from < LEGAL_WINDOW.from ? LEGAL_WINDOW.from : from, to: to > LEGAL_WINDOW.to || to < from ? LEGAL_WINDOW.to : to };
}

const id = () => `s${Math.random().toString(36).slice(2, 7)}`;

export interface StrategyPreset {
  key: string;
  name: string;
  description: string;
  steps: () => StrategyStep[];
}

/** Starting points for the outreach strategy. Every one can be edited after it is applied. */
export const STRATEGY_PRESETS: StrategyPreset[] = [
  {
    key: 'speed',
    name: 'Speed to lead',
    description: 'Text at once, call 5 minutes later, a "tried calling" text only if they missed it, and one more call the next day if they never replied.',
    steps: () => [
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 0, unit: 'minutes' },
        message: "Hi {{firstName}}, thanks for reaching out to {{brokerage}}! Are you looking to buy in the next few months? Reply anytime, or I'll give you a quick call.",
      },
      { id: id(), channel: 'voice', action: 'ai_call', after: { value: 5, unit: 'minutes' }, voicemail: 'skip' },
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 2, unit: 'minutes' },
        message: "Hi {{firstName}}, just tried you with a quick call about your home search. When's a good time to chat?",
        onlyIf: { lastCallMissed: true },
      },
      {
        id: id(),
        channel: 'voice',
        action: 'ai_call',
        after: { value: 1, unit: 'days' },
        onlyIf: { noReply: true },
        voicemail: 'leave',
        context: 'Second attempt after no reply to yesterday’s text and call. Keep it short and friendly.',
      },
    ],
  },
  {
    key: 'call-first',
    name: 'Call first',
    description: 'Call the moment the lead comes in, text only if the call was missed, and call once more a few hours later if they never replied.',
    steps: () => [
      { id: id(), channel: 'voice', action: 'ai_call', after: { value: 0, unit: 'minutes' }, voicemail: 'skip' },
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 2, unit: 'minutes' },
        message: 'Hi {{firstName}}, this is {{brokerage}}. Just tried calling about your home search. Is now a good time, or should I try later?',
        onlyIf: { lastCallMissed: true },
      },
      {
        id: id(),
        channel: 'voice',
        action: 'ai_call',
        after: { value: 3, unit: 'hours' },
        onlyIf: { noReply: true },
        voicemail: 'leave',
        context: 'Second attempt; the first call went unanswered.',
      },
    ],
  },
  {
    key: 'text-only',
    name: 'Text only',
    description: 'No calls: a welcome text, then two gentle nudges only while the lead has not replied.',
    steps: () => [
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 0, unit: 'minutes' },
        message: 'Hi {{firstName}}, thanks for reaching out to {{brokerage}}! Are you looking to buy soon? Reply here anytime.',
      },
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 1, unit: 'days' },
        message: 'Hi {{firstName}}, still thinking about a move? Happy to help with homes, prices or financing.',
        onlyIf: { noReply: true },
      },
      {
        id: id(),
        channel: 'sms',
        action: 'send_sms',
        after: { value: 3, unit: 'days' },
        message: "Hi {{firstName}}, I'll leave it here for now. Just reply whenever you're ready to look.",
        onlyIf: { noReply: true },
      },
    ],
  },
];

const DAY = 1440;

export interface SequencePreset {
  key: string;
  name: string;
  /** Who it is for and what it does, in one line, shown on the playbook card. */
  description: string;
  /** The lead categories it is made for; picked for you when it is opened, changeable. */
  triggers: EnrollTrigger[];
  steps: () => StepDraft[];
}

/**
 * A "text them if they don't pick up" goes this long after its call, on the same day. The runner
 * also holds it while the call is still ringing or queued, so it always reads how the call ended.
 */
export const MISSED_TEXT_GAP_MINUTES = 5;

interface PlanStep {
  /** Day N: days after the lead joins (Day 0 is the day they join). */
  day: number;
  type: StepChannel;
  /** A text sent only if the call right before it was missed. */
  ifMissed?: true;
  text?: string;
  note?: string;
  voicemail?: StepVoicemail;
}

/** A playbook written as days, turned into the waits the server stores (each from the step before). */
function plan(steps: PlanStep[]): StepDraft[] {
  let previous = 0;
  return steps.map((s) => {
    const at = s.day * DAY + (s.ifMissed ? MISSED_TEXT_GAP_MINUTES : 0);
    const delayMinutes = Math.max(0, at - previous);
    previous = Math.max(previous, at);
    return s.type === 'sms'
      ? { actionType: 'sms', delayMinutes, messageTemplate: s.text ?? '', maxAttempts: 1, ...(s.ifMissed ? { onlyIf: { lastCallMissed: true } } : {}) }
      : { actionType: 'voice', delayMinutes, voicePrompt: s.note ?? '', maxAttempts: 1, ...(s.voicemail ? { voicemail: s.voicemail } : {}) };
  });
}

/**
 * The playbooks a new sequence can start from, one per lead category. Days count from the day
 * the lead joins (Day 0). Calls leave a voicemail only on the later tries, as the voice platforms
 * advise. Each one fits the condition rule: a missed-call text comes right after its call.
 */
export const SEQUENCE_PRESETS: SequencePreset[] = [
  {
    key: 'no-answer',
    name: 'No answer yet',
    description: 'Leads who never picked up or replied. Call again, text if missed, then one last friendly text.',
    triggers: ['follow_up_no_answer'],
    steps: () =>
      plan([
        { day: 1, type: 'voice', note: 'We have not reached them yet. Introduce yourself briefly and ask if they are still looking for a home.', voicemail: 'skip' },
        { day: 1, type: 'sms', ifMissed: true, text: "Hi {{firstName}}, it's {{brokerage}}. Just tried to call about your home search. Reply here whenever it suits you." },
        { day: 3, type: 'voice', note: 'Second try; they have not answered yet. Keep it short and friendly.', voicemail: 'leave' },
        { day: 7, type: 'sms', text: "Hi {{firstName}}, I'll stop reaching out for now. If you want help with homes, prices or financing, just reply here anytime." },
      ]),
  },
  {
    key: 'warm',
    name: 'Warm lead',
    description: 'Interested, but not ready yet. A text or a call every week or two.',
    triggers: ['qualified_warm'],
    steps: () =>
      plan([
        { day: 3, type: 'sms', text: "Hi {{firstName}}, it's {{brokerage}}. Great chatting the other day. Any questions I can help with on your home search?" },
        { day: 7, type: 'voice', note: 'They are interested but not ready yet. Check in on their plans and offer a meeting with an agent.', voicemail: 'leave' },
        { day: 14, type: 'sms', text: 'Hi {{firstName}}, a few new homes came up that may suit you. Want me to send them over?' },
        { day: 28, type: 'voice', note: 'Check in again. Ask whether their timeline has moved, and offer a meeting with an agent.', voicemail: 'leave' },
      ]),
  },
  {
    key: 'cold',
    name: 'Cold lead',
    description: 'No plans right now. A light text every few weeks, then one call.',
    triggers: ['qualified_cold'],
    steps: () =>
      plan([
        { day: 14, type: 'sms', text: "Hi {{firstName}}, it's {{brokerage}}. Just checking in. Is a home move still on your mind?" },
        { day: 44, type: 'sms', text: 'Hi {{firstName}}, prices near you have moved a bit lately. Happy to share what homes are going for. Just reply here.' },
        { day: 74, type: 'voice', note: 'They had no plans when we last talked. Keep it short: ask if anything has changed, and offer help when they are ready.', voicemail: 'leave' },
      ]),
  },
  {
    key: 'callback',
    name: 'Call me back later',
    description: 'Asked for a call later without a time. Call the next day, text if missed, one more try.',
    triggers: ['follow_up_callback_requested'],
    steps: () =>
      plan([
        { day: 1, type: 'voice', note: 'They asked us to call back later. Mention that, and ask if now is a good time.', voicemail: 'leave' },
        { day: 1, type: 'sms', ifMissed: true, text: "Hi {{firstName}}, I tried you as promised. When's a good time to talk?" },
        { day: 3, type: 'voice', note: 'Second try at the callback they asked for. Keep it short.', voicemail: 'skip' },
      ]),
  },
  {
    key: 'canceled',
    name: 'Cancelled meeting',
    description: 'Cancelled the meeting they booked. Text the next day, then call to rebook.',
    triggers: ['follow_up_appointment_canceled'],
    steps: () =>
      plan([
        { day: 1, type: 'sms', text: 'Hi {{firstName}}, sorry we missed you! Would you like to pick a new time to meet with {{brokerage}}?' },
        { day: 3, type: 'voice', note: 'They cancelled their meeting with us. Ask if they would like to rebook, and offer times.', voicemail: 'leave' },
      ]),
  },
];
