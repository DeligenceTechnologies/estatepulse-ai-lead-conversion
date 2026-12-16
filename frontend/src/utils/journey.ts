import type { StrategyStep } from './strategiesApi';
import type { EnrollTrigger, StepDraft } from './sequencesApi';

/** When a strategy or sequence step runs; both set means both must hold. Unset: always. */
export interface StepConditions {
  /** Only if the last call was not answered (no answer, voicemail, busy, declined, hung up at once, failed). */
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
 * Where the steps plan more AI calls or texts on one day than the daily limits
 * allow, as a sentence; null when they fit. Days count from the start ("Day 1"),
 * as each step's day pill does. The extras are not lost: they wait for the next
 * day, which is what the sentence says. `at` is each step's minutes from the start.
 */
export function dailyLimitClash(
  steps: { channel: StepChannel; at: number }[],
  limits: Pick<ContactLimits, 'callsPerDay' | 'smsPerDay'>,
): string | null {
  const counts = new Map<string, { day: number; channel: StepChannel; n: number }>();
  for (const s of steps) {
    const day = Math.floor(s.at / 1440) + 1;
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
  /** Who it is for, in one line, shown on the template card. */
  description: string;
  /** The "add automatically" conditions it is meant for; applied only where no other sequence holds them. */
  triggers: EnrollTrigger[];
  steps: () => StepDraft[];
}

/**
 * Starting points for a follow-up sequence, one per common situation. Each one
 * already fits the condition rule (a step's condition is about the step before),
 * and calls leave a voicemail only on the later tries, as the voice platforms advise.
 */
export const SEQUENCE_PRESETS: SequencePreset[] = [
  {
    key: 'no-answer',
    name: 'No answer yet',
    description: 'For leads who never picked up or replied. Two more calls over a week, a text after each missed one, then a polite last message.',
    triggers: ['follow_up_no_answer'],
    steps: () => [
      { actionType: 'voice', delayMinutes: DAY, voicePrompt: 'We have not reached them yet. Introduce yourself briefly and ask if they are still looking for a home.', maxAttempts: 1, voicemail: 'skip' },
      { actionType: 'sms', delayMinutes: 5, messageTemplate: "Hi {{firstName}}, it's {{brokerage}}. Just tried to call about your home search. Reply here whenever it suits you.", maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { actionType: 'voice', delayMinutes: 2 * DAY, voicePrompt: 'Second try; they have not answered or replied yet. Keep it short and friendly.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'leave' },
      { actionType: 'sms', delayMinutes: 4 * DAY, messageTemplate: "Hi {{firstName}}, I'll stop reaching out for now. If you want help with homes, prices or financing, just reply here anytime.", maxAttempts: 1, onlyIf: { lastCallMissed: true } },
    ],
  },
  {
    key: 'warm',
    name: 'Warm lead',
    description: 'For leads who talked to the AI and are interested, but not ready yet. A check-in every week or two, by text and by call.',
    triggers: ['qualified_warm'],
    steps: () => [
      { actionType: 'sms', delayMinutes: 3 * DAY, messageTemplate: "Hi {{firstName}}, it's {{brokerage}}. Great chatting the other day. Any questions I can help with on your home search?", maxAttempts: 1 },
      { actionType: 'voice', delayMinutes: 4 * DAY, voicePrompt: 'They are interested but not ready yet. Check in on their plans and offer a meeting with an agent.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'leave' },
      { actionType: 'sms', delayMinutes: 7 * DAY, messageTemplate: 'Hi {{firstName}}, a few new homes came up that may suit you. Want me to send them over?', maxAttempts: 1 },
      { actionType: 'voice', delayMinutes: 14 * DAY, voicePrompt: 'Check in again. Ask whether their timeline has moved, and offer a meeting with an agent.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'leave' },
    ],
  },
  {
    key: 'cold',
    name: 'Cold lead',
    description: 'For leads who talked to the AI but have no plans right now. A light text every few weeks, then one call.',
    triggers: ['qualified_cold'],
    steps: () => [
      { actionType: 'sms', delayMinutes: 14 * DAY, messageTemplate: "Hi {{firstName}}, it's {{brokerage}}. Just checking in. Is a home move still on your mind?", maxAttempts: 1 },
      { actionType: 'sms', delayMinutes: 30 * DAY, messageTemplate: 'Hi {{firstName}}, prices near you have moved a bit lately. Happy to share what homes are going for. Just reply here.', maxAttempts: 1, onlyIf: { noReply: true } },
      { actionType: 'voice', delayMinutes: 30 * DAY, voicePrompt: 'They had no plans when we last talked. Keep it short: ask if anything has changed, and offer help when they are ready.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'leave' },
    ],
  },
  {
    key: 'callback',
    name: 'Call me back later',
    description: 'For leads who asked for a call later without giving a time. A call the next day, a text if it is missed, one more try after that.',
    triggers: ['follow_up_callback_requested'],
    steps: () => [
      { actionType: 'voice', delayMinutes: DAY, voicePrompt: 'They asked us to call back later. Mention that, and ask if now is a good time.', maxAttempts: 1, voicemail: 'leave' },
      { actionType: 'sms', delayMinutes: 5, messageTemplate: "Hi {{firstName}}, I tried you as promised. When's a good time to talk?", maxAttempts: 1, onlyIf: { lastCallMissed: true } },
      { actionType: 'voice', delayMinutes: 2 * DAY, voicePrompt: 'Second try at the callback they asked for. Keep it short.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'skip' },
    ],
  },
  {
    key: 'canceled',
    name: 'Cancelled meeting',
    description: 'For leads who cancelled the meeting they booked. A friendly text the next day, then a call to rebook if they don’t reply.',
    triggers: ['follow_up_appointment_canceled'],
    steps: () => [
      { actionType: 'sms', delayMinutes: DAY, messageTemplate: 'Hi {{firstName}}, sorry we missed you! Would you like to pick a new time to meet with {{brokerage}}?', maxAttempts: 1 },
      { actionType: 'voice', delayMinutes: 2 * DAY, voicePrompt: 'They cancelled their meeting with us. Ask if they would like to rebook, and offer times.', maxAttempts: 1, onlyIf: { noReply: true }, voicemail: 'leave' },
    ],
  },
];
