import { CallDisposition } from '@prisma/client';

/**
 * The rules a journey step (in the outreach strategy or a follow-up sequence)
 * is held to beyond the ones that always apply: when it runs at all, how a
 * call step treats an answering machine, and how often a lead may be
 * contacted. The always-on rules (a booking, an opt-out or a stated outcome
 * ends everything; nothing during an AI chat or over a live call; nothing
 * canned after a conversation; a callback the lead asked for comes first)
 * live in the engine and the runner and cannot be switched off.
 */

/** When a step runs. Both set: both must hold. Unset: always. */
export interface StepConditions {
  /** Only if the last call of this journey was not answered (no answer, voicemail, busy, declined, hung up at once). A call that failed on the provider's side is not one. */
  lastCallMissed?: boolean;
  /** Only if the lead has not texted back since this journey started. */
  noReply?: boolean;
}

/**
 * A step's condition is about the step right before it: after a text, whether
 * the lead has replied; after a call, whether it was answered. The first step
 * has nothing before it to check, so it always runs. Anything else is dropped.
 */
export function fitConditions(onlyIf: StepConditions | undefined, previous: 'sms' | 'voice' | undefined): StepConditions | undefined {
  if (previous === 'voice' && onlyIf?.lastCallMissed) return { lastCallMissed: true };
  if (previous === 'sms' && onlyIf?.noReply) return { noReply: true };
  return undefined;
}

/** On a call step: the organization's voicemail setting, always leave its message, or never leave one. */
export type StepVoicemail = 'default' | 'leave' | 'skip';
export const STEP_VOICEMAILS: readonly StepVoicemail[] = ['default', 'leave', 'skip'];

/**
 * The lead details a sequence text may use, as {{name}} (fillTemplate with ActivityService.leadVariables).
 * Anything else in braces would be dropped from the text without a word, so a step is refused with it.
 */
export const MESSAGE_VARIABLES = ['firstName', 'lastName', 'fullName', 'brokerage', 'location', 'budget', 'bedrooms', 'timeline', 'financingStatus'] as const;

/** The {{names}} in a text that are not lead details we fill in, each once. */
export function unknownMessageVariables(text: string): string[] {
  const known = new Set<string>(MESSAGE_VARIABLES);
  return [...new Set([...text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]))].filter((name) => !known.has(name));
}

/**
 * Every placeholder in a text that would not be filled in, as it was typed, each once (QA M-8):
 * a {{name}} we do not know is dropped from the text without a word, and a single-brace {Name}
 * goes out to the lead exactly as typed. Saving a text with one is refused, and the caller names it.
 */
export function badPlaceholders(text: string): string[] {
  const double = unknownMessageVariables(text).map((name) => `{{${name}}}`);
  const single = [...text.matchAll(/(^|[^{])(\{[^{}\n]*\})(?!\})/g)].map((m) => m[2]);
  return [...new Set([...double, ...single])];
}

/**
 * The same check at the moment a text is sent, for texts saved before saving refused them (QA M-8).
 * A {{name}} the sender has a value for is fine even when it is not on the list above: such a text
 * worked before and still does. What is left would be dropped or reach the lead as typed.
 */
export function unfillablePlaceholders(text: string, given: Record<string, string>): string[] {
  return badPlaceholders(text).filter((p) => {
    const name = /^\{\{\s*(\w+)\s*\}\}$/.exec(p)?.[1];
    return !(name && name in given);
  });
}

/** Why such a text was not sent, for the lead's history. */
export function unfillableSkipReason(bad: string[]): string {
  return `Not sent: the text has ${bad.join(', ')}, which cannot be filled in with a lead detail. Open the step, fix the text and save it`;
}

/** The refusal for a text with placeholders we cannot fill in, in words for the person who wrote it. */
export function badPlaceholderMessage(stepNumber: number, bad: string[]): string {
  const known = MESSAGE_VARIABLES.map((v) => `{{${v}}}`).join(', ');
  return `Step ${stepNumber}: ${bad.join(', ')} ${bad.length === 1 ? 'is not a detail' : 'are not details'} we can fill in, so the lead would not get the text as you mean it. Remove ${bad.length === 1 ? 'it' : 'them'} or use one of: ${known}.`;
}

/** What the AI is told about why it is calling, at most this long. */
export const CALL_CONTEXT_MAX_CHARS = 500;

/**
 * A call the lead could have answered and did not: it rang out, went to voicemail, was busy, was
 * declined, or was picked up and hung up at once. "Text me if I miss your call" follows these.
 * A call that FAILED (the carrier or Telnyx dropped it) or went to a number that does not exist never
 * reached the lead: it is not a missed call, and its branch does not run (the runner places a failed
 * sequence call once more instead).
 */
export const MISSED_DISPOSITIONS: readonly CallDisposition[] = [
  CallDisposition.no_answer,
  CallDisposition.voicemail,
  CallDisposition.busy,
  CallDisposition.rejected,
  CallDisposition.short,
];

/** Calls that never reached the lead's phone. */
export const UNREACHED_DISPOSITIONS: readonly CallDisposition[] = [CallDisposition.failed, CallDisposition.invalid_number];

export interface JourneyFacts {
  /** How the latest call of this journey ended; null before any call has ended. */
  lastCall: CallDisposition | null;
  /** The lead has texted back since this journey started. */
  replied: boolean;
  /** The step right before was skipped: what a condition would check never happened. */
  previousSkipped?: boolean;
  /** The lead has texted us since the latest call began (a missed-call text would talk over that chat). */
  textedSinceLastCall?: boolean;
}

/** Why a step's conditions are not met, for the step_skipped log line; null when it may run. */
export function unmetCondition(onlyIf: StepConditions | undefined, facts: JourneyFacts): string | null {
  // Otherwise "the last call wasn't answered" would answer for an older call than the step before.
  if ((onlyIf?.lastCallMissed || onlyIf?.noReply) && facts.previousSkipped) return 'Its condition is about the step before, which was skipped';
  if (onlyIf?.lastCallMissed) {
    if (!facts.lastCall) return 'Only if the last call was not answered, and no call has ended yet';
    if (UNREACHED_DISPOSITIONS.includes(facts.lastCall)) {
      return `Only if the last call was not answered, and that call never reached the lead (${facts.lastCall === CallDisposition.failed ? 'it failed on the carrier or provider side' : 'the number does not exist'}), so there was no missed call to text about`;
    }
    if (!MISSED_DISPOSITIONS.includes(facts.lastCall)) return `Only if the last call was not answered, and it was (${facts.lastCall})`;
    // "I just tried to call you" after the lead has already texted us back would ignore what they said.
    if (facts.textedSinceLastCall) return 'Only if the last call was not answered, and the lead has texted us since it, so the chat goes on instead';
  }
  if (onlyIf?.noReply && facts.replied) return 'Only if the lead has not replied, and they have';
  return null;
}

/**
 * How a step's condition was judged, for its events (null when the step has none): which condition,
 * whether it held, and the facts it was judged on. Stored on step_sent and step_skipped so the
 * history shows why a branch ran or did not.
 */
export function conditionCheck(
  onlyIf: StepConditions | undefined,
  facts: JourneyFacts,
): { kind: 'lastCallMissed' | 'noReply'; met: boolean; lastCall: CallDisposition | null; replied: boolean } | null {
  const kind = onlyIf?.lastCallMissed ? 'lastCallMissed' : onlyIf?.noReply ? 'noReply' : null;
  if (!kind) return null;
  return { kind, met: unmetCondition(onlyIf, facts) === null, lastCall: facts.lastCall, replied: facts.replied };
}

/** How hard a lead may be pushed, per lead and per local day. 0 switches a limit off. */
export interface ContactLimits {
  callsPerDay: number;
  smsPerDay: number;
  /** After a call the lead declined or was busy for, the next call waits this long (a callback they asked for does not). */
  redialGapMinutes: number;
  /** A follow-up sequence step waits this long after the lead's last text, so it never lands in a chat. */
  chatQuietMinutes: number;
}

export const DEFAULT_LIMITS: ContactLimits = { callsPerDay: 2, smsPerDay: 3, redialGapMinutes: 30, chatQuietMinutes: 30 };

/**
 * The least time between two calls, or two texts, to one phone number from two
 * different lead records (a person who filled in two forms): each record runs
 * its own journey, and without this both would reach them in the same minute.
 * Not a setting, and never applied within one lead, whose step waits already
 * space its touches: it used to be one ("minGapMinutes"), and it stretched the
 * waits people had set, a text 5 minutes after another became 10.
 */
export const DUPLICATE_GAP_MINUTES = 10;

const whole = (value: unknown, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : fallback;

/** Stored limits, each one checked; anything missing or out of range is the default. */
export function limitsOf(raw: unknown): ContactLimits {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Partial<ContactLimits>) : {};
  return {
    callsPerDay: whole(v.callsPerDay, 20, DEFAULT_LIMITS.callsPerDay),
    smsPerDay: whole(v.smsPerDay, 20, DEFAULT_LIMITS.smsPerDay),
    redialGapMinutes: whole(v.redialGapMinutes, 1440, DEFAULT_LIMITS.redialGapMinutes),
    chatQuietMinutes: whole(v.chatQuietMinutes, 1440, DEFAULT_LIMITS.chatQuietMinutes),
  };
}

/** How long a sequence gives a lead after its last step before closing out: an hour to 30 days, 48 hours unless set. */
export const CLOSE_OUT_HOURS = { min: 1, max: 720, default: 48 } as const;

/** Days of the week (0 = Sunday) nobody is contacted, in the organization's time zone. */
export function skipDaysOf(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort();
}

/**
 * When the next touch on one channel may happen: now; (the day's limit used up)
 * at `tomorrow`, the start of the next day's contact window; or once
 * DUPLICATE_GAP_MINUTES have passed since `otherLeadAt`, the last touch on this
 * channel to the same number on ANOTHER lead. A deferred step waits; it is never lost.
 */
export function limitSlot(input: {
  channel: 'sms' | 'voice';
  now: Date;
  limits: ContactLimits;
  sentToday: number;
  otherLeadAt: Date | null;
  tomorrow: Date;
}): { at: Date; reason: string | null } {
  const { channel, now, limits, sentToday, otherLeadAt, tomorrow } = input;
  const limit = channel === 'voice' ? limits.callsPerDay : limits.smsPerDay;
  const noun = channel === 'voice' ? 'calls' : 'texts';
  const counted = channel === 'voice' ? (limit === 1 ? 'AI call' : 'AI calls') : limit === 1 ? 'text' : 'texts';
  if (limit > 0 && sentToday >= limit) return { at: tomorrow, reason: `Daily limit of ${limit} ${counted} per lead reached. It goes out on the next contact day (set in Contact rules)` };
  const gapMs = DUPLICATE_GAP_MINUTES * 60_000;
  if (otherLeadAt && otherLeadAt.getTime() + gapMs > now.getTime()) {
    return { at: new Date(otherLeadAt.getTime() + gapMs), reason: `Another lead with this number was sent one of our ${noun} less than ${DUPLICATE_GAP_MINUTES} min ago` };
  }
  return { at: now, reason: null };
}
