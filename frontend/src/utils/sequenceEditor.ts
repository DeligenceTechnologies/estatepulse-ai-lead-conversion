import { describeMinutes, runningTotals } from './duration';
import {
  DEFAULT_LIMITS,
  MISSED_TEXT_GAP_MINUTES,
  SEQUENCE_PRESETS,
  WEEKDAYS,
  contactWindowOf,
  type ContactLimits,
  type SequencePreset,
  type StepChannel,
  type StepConditions,
  type StepVoicemail,
} from './journey';
import { unknownFields } from './messageFields';
import { stepProblem, STEP_RULES } from './sequenceSteps';
import { ENROLL_TRIGGERS, type EnrollTrigger, type Sequence, type StepDraft } from './sequencesApi';
import type { Guardrails } from './strategiesApi';

/**
 * The follow-up sequence builder's logic, kept out of the components so it can be tested on its
 * own. The builder shows every step on a day: "Day N" is N days after the lead joins, and Day 0 is
 * the day they join. The server stores each step's wait from the step before (delayMinutes), and
 * runs it that way; these helpers turn one into the other and nothing here decides how a sequence
 * runs. The condition rule (a step's condition is about the step right before it) and the checks
 * on a step (sequenceSteps.ts) are the server's.
 */

export const DAY = 1440;
/** The latest day a step can be on: the server's longest wait is 365 days. */
export const MAX_DAY = 365;

/** A step as the builder holds it. */
export interface EditorStep {
  /** Stable for the list while the page is open. */
  key: string;
  /** The server's id: leads in the sequence keep their place by it. A new step has none until saved. */
  id?: string;
  actionType: StepChannel;
  /** Day N: days after the lead joins (Day 0 is the day they join). */
  day: number;
  /** Minutes into that day. Kept from steps saved with an hour or minute wait, so they save back the same; 0 for new ones. */
  offset: number;
  /** Sent only if the AI call right before it was missed: "If they don't pick up". */
  missed: boolean;
  /** The call a missed-call text belongs to: it stays right after that call and moves day with it. */
  parentKey?: string;
  /** Sent only if the lead hasn't texted back. Older sequences only: the builder offers it on steps that have it. */
  noReply: boolean;
  /** The step had "only if they haven't texted back" when the page opened, so its box is shown and can be cleared. */
  showNoReply: boolean;
  messageTemplate: string;
  voicePrompt: string;
  maxAttempts: number;
  voicemail?: StepVoicemail;
}

let counter = 0;
const newKey = () => `k${(counter++).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** Steps as the server stores them (each wait from the step before), on their days. */
export function fromDrafts(steps: StepDraft[]): EditorStep[] {
  const out: EditorStep[] = [];
  let at = 0;
  steps.forEach((s, i) => {
    at += Math.max(0, Number.isFinite(s.delayMinutes) ? s.delayMinutes : 0);
    const prev = out[i - 1];
    // Only a condition that fits where the step stands, as the server keeps it.
    const missed = prev?.actionType === 'voice' && !!s.onlyIf?.lastCallMissed;
    const noReply = prev?.actionType === 'sms' && !!s.onlyIf?.noReply;
    out.push({
      key: newKey(),
      ...(s.id ? { id: s.id } : {}),
      actionType: s.actionType,
      day: Math.floor(at / DAY),
      offset: at % DAY,
      missed,
      ...(missed ? { parentKey: prev.key } : {}),
      noReply,
      showNoReply: noReply,
      messageTemplate: s.messageTemplate ?? '',
      voicePrompt: s.voicePrompt ?? '',
      maxAttempts: s.maxAttempts ?? 1,
      ...(s.voicemail ? { voicemail: s.voicemail } : {}),
    });
  });
  return out;
}

export const stepsFromSequence = (sequence: Pick<Sequence, 'steps'> | null): EditorStep[] => fromDrafts(sequence?.steps ?? []);
export const stepsFromPreset = (preset: SequencePreset): EditorStep[] => fromDrafts(preset.steps());

/**
 * The steps in the order they run: by day; within a day by time, and a missed-call text right after
 * its call (so its condition is about that call). A missed-call text whose call is on an earlier
 * day takes its place by time. Steps that tie keep the order they were added in.
 */
export function orderSteps(steps: EditorStep[]): EditorStep[] {
  const index = new Map(steps.map((s, i) => [s.key, i]));
  const byTime = (a: EditorStep, b: EditorStep) => a.offset - b.offset || index.get(a.key)! - index.get(b.key)!;
  const days = [...new Set(steps.map((s) => s.day))].sort((a, b) => a - b);
  const out: EditorStep[] = [];
  for (const day of days) {
    const onDay = steps.filter((s) => s.day === day);
    const list = onDay.filter((s) => !(s.missed && s.parentKey)).sort(byTime);
    for (const m of onDay.filter((s) => s.missed && s.parentKey).sort(byTime)) {
      const at = list.findIndex((s) => s.key === m.parentKey);
      if (at >= 0) {
        // After its call, and after any text already placed there for the same call.
        let j = at + 1;
        while (j < list.length && list[j].missed && list[j].parentKey === m.parentKey) j++;
        list.splice(j, 0, m);
      } else {
        const j = list.findIndex((s) => s.offset > m.offset);
        list.splice(j < 0 ? list.length : j, 0, m);
      }
    }
    out.push(...list);
  }
  return out;
}

/** Each step as the server stores it: in running order, with its wait from the step before and the condition that fits there. */
export function toPayload(steps: EditorStep[]): StepDraft[] {
  const ordered = orderSteps(steps);
  let previousAt = 0;
  return ordered.map((s, i) => {
    const at = Math.max(previousAt, s.day * DAY + s.offset);
    const delayMinutes = at - previousAt;
    previousAt = at;
    const prev = ordered[i - 1]?.actionType;
    const onlyIf: StepConditions | undefined =
      prev === 'voice' && s.missed ? { lastCallMissed: true } : prev === 'sms' && s.noReply ? { noReply: true } : undefined;
    return {
      ...(s.id ? { id: s.id } : {}),
      actionType: s.actionType,
      delayMinutes,
      maxAttempts: s.maxAttempts ?? 1,
      ...(s.actionType === 'sms'
        ? { messageTemplate: s.messageTemplate }
        : { voicePrompt: s.voicePrompt, ...(s.voicemail && s.voicemail !== 'default' ? { voicemail: s.voicemail } : {}) }),
      ...(onlyIf ? { onlyIf } : {}),
    };
  });
}

/** Minutes from joining to each step, in running order, as the server will count them. */
export function stepTimes(steps: EditorStep[]): number[] {
  return runningTotals(toPayload(steps).map((s) => s.delayMinutes));
}

// ------------------------------------------------------------------ edits

/** The last day any step is on (0 with no steps). */
export const lastDay = (steps: Pick<EditorStep, 'day'>[]): number => steps.reduce((m, s) => Math.max(m, s.day), 0);

/** A new step from "+ Add step": the first is on Day 0, each later one two days after the last. */
export function newStep(channel: StepChannel, steps: EditorStep[]): EditorStep {
  return {
    key: newKey(),
    actionType: channel,
    day: steps.length ? Math.min(MAX_DAY, lastDay(steps) + 2) : 0,
    offset: 0,
    missed: false,
    noReply: false,
    showNoReply: false,
    messageTemplate: '',
    voicePrompt: '',
    maxAttempts: 1,
  };
}

/** What "+ Text them if they don't pick up" suggests. */
export const MISSED_CALL_TEXT = "Hi {{firstName}}, it's {{brokerage}}. I just tried to call you. Is now a good time, or should I call later?";

/** The text sent only if `call` is missed: same day, just after it, with a suggested message. */
export function missedTextFor(call: EditorStep): EditorStep {
  return {
    key: newKey(),
    actionType: 'sms',
    day: call.day,
    offset: call.offset + MISSED_TEXT_GAP_MINUTES,
    missed: true,
    parentKey: call.key,
    noReply: false,
    showNoReply: false,
    messageTemplate: MISSED_CALL_TEXT,
    voicePrompt: '',
    maxAttempts: 1,
  };
}

/** The call already has its "if they don't pick up" text. */
export const hasMissedText = (steps: EditorStep[], callKey: string): boolean => steps.some((s) => s.missed && s.parentKey === callKey);

export function patchStep(steps: EditorStep[], key: string, patch: Partial<EditorStep>): EditorStep[] {
  return steps.map((s) => (s.key === key ? { ...s, ...patch } : s));
}

/** Moves a step to another day. A call's missed-call text on the same day moves with it. */
export function setDay(steps: EditorStep[], key: string, day: number): EditorStep[] {
  const target = steps.find((s) => s.key === key);
  if (!target) return steps;
  return steps.map((s) => {
    if (s.key === key) return { ...s, day };
    if (target.actionType === 'voice' && s.missed && s.parentKey === key && s.day === target.day) return { ...s, day };
    return s;
  });
}

/** Removes a step; a call takes its missed-call texts with it, as they only make sense after it. */
export function removeStep(steps: EditorStep[], key: string): EditorStep[] {
  return steps.filter((s) => s.key !== key && !(s.missed && s.parentKey === key));
}

/** Nothing written in the step yet: deleting it needs no question. */
export const isEmptyStep = (s: Pick<EditorStep, 'messageTemplate' | 'voicePrompt'>): boolean => !s.messageTemplate.trim() && !s.voicePrompt.trim();

// ------------------------------------------------------------------ reading it

/** Step `i` (in running order) is a missed-call text drawn under the call right before it. */
export const isBranch = (ordered: EditorStep[], i: number): boolean =>
  ordered[i]?.actionType === 'sms' && ordered[i].missed && ordered[i - 1]?.actionType === 'voice';

/** The label over a missed-call text: the same day as its call, or a later one. */
export function branchLabel(ordered: EditorStep[], i: number): string {
  const call = ordered[i - 1];
  return call && call.day !== ordered[i].day ? `If they didn’t pick up on Day ${call.day}` : 'If they don’t pick up';
}

/** What is wrong with step `i` (in running order), in words for the person editing it; null when it is fine. */
export function stepIssue(ordered: EditorStep[], i: number): string | null {
  const s = ordered[i];
  if (!Number.isInteger(s.day) || s.day < 0 || s.day > MAX_DAY) return `Pick a day from 0 to ${MAX_DAY}.`;
  if (s.actionType === 'sms' && s.missed && ordered[i - 1]?.actionType !== 'voice') {
    return 'This text goes only if the call before it was missed, but no AI call comes right before it. Put it on the day of a call, or untick “Only if the call was missed”.';
  }
  const base = stepProblem({ actionType: s.actionType, delayMinutes: 0, messageTemplate: s.messageTemplate, voicePrompt: s.voicePrompt, maxAttempts: s.maxAttempts });
  if (base) return base;
  if (s.actionType === 'sms') {
    const unknown = unknownFields(s.messageTemplate);
    if (unknown.length) {
      const names = unknown.map((v) => `{${v}}`).join(', ');
      return `${names} ${unknown.length === 1 ? 'isn’t a detail' : 'aren’t details'} we can fill in. Use the buttons under the message to add one.`;
    }
  }
  return null;
}

/** The first step that needs a fix, in running order; null when all are fine. */
export function firstStepIssue(steps: EditorStep[]): { key: string; number: number; message: string } | null {
  if (steps.length > STEP_RULES.maxSteps) return { key: '', number: 0, message: `A sequence can have at most ${STEP_RULES.maxSteps} steps.` };
  const ordered = orderSteps(steps);
  for (let i = 0; i < ordered.length; i++) {
    const message = stepIssue(ordered, i);
    if (message) return { key: ordered[i].key, number: i + 1, message };
  }
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function countSteps(steps: Pick<StepDraft, 'actionType'>[]): { calls: number; texts: number } {
  const texts = steps.filter((s) => s.actionType === 'sms').length;
  return { calls: steps.length - texts, texts };
}

/** The steps section's summary: "3 calls · 2 texts · through Day 7". */
export function stepsLine(steps: EditorStep[]): string {
  const { calls, texts } = countSteps(steps);
  return `${plural(calls, 'call')} · ${plural(texts, 'text')} · through Day ${lastDay(steps)}`;
}

/** A stored sequence's plan, for the list: "2 calls · 1 text · through Day 3". */
export function planSummary(steps: Pick<StepDraft, 'actionType' | 'delayMinutes'>[]): string {
  if (steps.length === 0) return 'No steps yet';
  const totals = runningTotals(steps.map((s) => s.delayMinutes));
  const { calls, texts } = countSteps(steps);
  return `${plural(calls, 'call')} · ${plural(texts, 'text')} · through Day ${Math.floor((totals[totals.length - 1] ?? 0) / DAY)}`;
}

/** For the launch dialog: "2 AI calls and 1 text, Day 1 to Day 3". */
export function launchLine(steps: EditorStep[]): string {
  const { calls, texts } = countSteps(steps);
  const what = [calls ? plural(calls, 'AI call') : '', texts ? plural(texts, 'text') : ''].filter(Boolean).join(' and ');
  const first = steps.reduce((m, s) => Math.min(m, s.day), Number.POSITIVE_INFINITY);
  const last = lastDay(steps);
  return first === last ? `${what}, on Day ${first}` : `${what}, Day ${first} to Day ${last}`;
}

/** A playbook's steps as chips: "Day 1 · Call", "Day 1 · Text if missed". */
export function presetTags(preset: SequencePreset): Array<{ label: string; tone: 'call' | 'text' | 'missed' }> {
  const ordered = orderSteps(stepsFromPreset(preset));
  return ordered.map((s, i) => {
    const missed = isBranch(ordered, i);
    return {
      label: `Day ${s.day} · ${missed ? 'Text if missed' : s.actionType === 'voice' ? 'Call' : 'Text'}`,
      tone: missed ? 'missed' : s.actionType === 'voice' ? 'call' : 'text',
    };
  });
}

/** What ends a sequence early, whatever its steps say (the engine's rules, not settings). */
export const STOP_RULES: readonly string[] = ['talk on a call', 'book a meeting', 'say no or STOP', 'ask for an agent', 'ask for a call back', 'you take over the chat'];
export const TEXT_BACK_NOTE =
  'If they text back, the AI replies and the next step waits until the chat goes quiet, then the steps carry on. If they ask to be called at a time, the AI calls them then.';

/** How long a lead has to reply after the last step, as offered (hours). A stored value not here is added. */
export const CLOSE_OUT_CHOICES: readonly number[] = [24, 48, 72, 120, 168, 336, 720];
export const closeOutLabel = (hours: number): string => describeMinutes(hours * 60);

// ------------------------------------------------------------------ categories

/** The lead categories offered, in order (the retired ones only show on a sequence that still has them). */
export const OFFERED_SITUATIONS = ENROLL_TRIGGERS.filter((t) => !t.legacy);

/** The categories as they read on screen, in the order they are offered. */
export const situationLabels = (triggers: EnrollTrigger[]): string[] => ENROLL_TRIGGERS.filter((t) => triggers.includes(t.value)).map((t) => t.label);

/** Which categories a live sequence already holds, and that sequence (a lead is in one live sequence at a time). */
export function situationOwners(sequences: Sequence[], except?: string | null): Map<EnrollTrigger, Sequence> {
  const map = new Map<EnrollTrigger, Sequence>();
  for (const s of sequences) {
    if (s.id === except || s.status !== 'active') continue;
    for (const t of s.enrollTriggers) map.set(t, s);
  }
  return map;
}

/** The playbook made for a category, if there is one. */
export const presetFor = (trigger: EnrollTrigger): SequencePreset | undefined => SEQUENCE_PRESETS.find((p) => p.triggers.includes(trigger));

/** `base`, or `base 2`, `base 3`... whichever no other sequence is called yet. */
export function freeName(base: string, taken: string[]): string {
  const used = new Set(taken.map((n) => n.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

// ------------------------------------------------------------- contact rules

/** "20:30" → "8:30 PM", "09:00" → "9 AM". */
export function clockLabel(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h < 12 ? 'AM' : 'PM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, '0')} ${suffix}` : `${hour} ${suffix}`;
}

/** The days contact is allowed: "Every day", "Mon–Fri", "Mon, Wed, Fri". Weeks read from Monday. */
export function openDaysLabel(skipDays: number[]): string {
  const mondayFirst = [1, 2, 3, 4, 5, 6, 0];
  const open = mondayFirst.filter((d) => !skipDays.includes(d));
  if (open.length === 7) return 'Every day';
  if (open.length === 0) return 'No day';
  const positions = open.map((d) => mondayFirst.indexOf(d));
  const consecutive = positions.every((p, i) => i === 0 || p === positions[i - 1] + 1);
  if (consecutive && open.length >= 3) return `${WEEKDAYS[open[0]]}–${WEEKDAYS[open[open.length - 1]]}`;
  return open.map((d) => WEEKDAYS[d]).join(', ');
}

export interface ContactRulesView {
  /** "8 AM – 9 PM". */
  hours: string;
  days: string;
  /** Per lead, per day; 0 is no limit. */
  limits: ContactLimits;
}

/** The office's contact rules (Call Assistant → Outreach), read-only, for the builder. */
export function contactRulesOf(g: Guardrails | null | undefined): ContactRulesView {
  const { from, to } = contactWindowOf(g ?? {});
  return {
    hours: `${clockLabel(from)} – ${clockLabel(to)}`,
    days: openDaysLabel(Array.isArray(g?.skipDays) ? g.skipDays : []),
    limits: { ...DEFAULT_LIMITS, ...(g?.limits ?? {}) },
  };
}

/** "Calls and texts only go out 8 AM – 9 PM in the lead's time zone." (with the days when not every day). */
export function sendingWindowLine(rules: ContactRulesView): string {
  const days = rules.days === 'Every day' ? '' : `, ${rules.days},`;
  return `Calls and texts only go out ${rules.hours}${days} in the lead’s time zone.`;
}
