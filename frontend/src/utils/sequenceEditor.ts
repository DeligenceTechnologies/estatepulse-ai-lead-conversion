import { describeMinutes, runningTotals, splitMinutes, toMinutes, type Duration, type DurationUnit } from './duration';
import {
  DEFAULT_LIMITS,
  SEQUENCE_PRESETS,
  WEEKDAYS,
  contactWindowOf,
  fitConditions,
  fitSteps,
  type ContactLimits,
  type SequencePreset,
  type StepChannel,
  type StepConditions,
} from './journey';
import { ENROLL_TRIGGERS, type EnrollTrigger, type Sequence, type StepDraft } from './sequencesApi';
import type { Guardrails } from './strategiesApi';

/**
 * The follow-up sequence editor's logic, kept out of the components so it can be
 * tested on its own. Nothing here decides how a sequence runs: the step shape,
 * the condition rule (fitSteps) and the checks (sequenceSteps.ts) are the ones
 * the server uses. These helpers only edit the list and read it back in words.
 */

/** A step as the editor holds it: the server's shape, plus the wait as typed and a stable key for the list. */
export type EditorStep = StepDraft & { key: string; wait: Duration };

export const DAY = 1440;

let counter = 0;
const newKey = () => `k${(counter++).toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export const toEditorStep = (s: StepDraft): EditorStep => ({
  // Kept so a save tells the server which step is which: leads in the sequence keep their place.
  ...(s.id ? { id: s.id } : {}),
  actionType: s.actionType,
  delayMinutes: s.delayMinutes,
  // Both texts are kept whatever the type, so switching a step to a call and back loses nothing.
  messageTemplate: s.messageTemplate ?? '',
  voicePrompt: s.voicePrompt ?? '',
  maxAttempts: s.maxAttempts ?? 1,
  ...(s.onlyIf ? { onlyIf: { ...s.onlyIf } } : {}),
  ...(s.voicemail ? { voicemail: s.voicemail } : {}),
  key: newKey(),
  wait: splitMinutes(s.delayMinutes),
});

/** A new step: one day after the step before, empty. */
export const blankStep = (channel: StepChannel): EditorStep => toEditorStep({ actionType: channel, delayMinutes: DAY, messageTemplate: '', voicePrompt: '', maxAttempts: 1 });

/** Each step's condition fitted to the step before it, as the server stores them. Used on what is loaded. */
export const fitEditorSteps = (steps: EditorStep[]): EditorStep[] => fitSteps(steps, (s) => s.actionType);

/**
 * The condition step `i` actually has where it stands now: about the step before
 * it, as the server keeps it on save (fitConditions). The editor keeps whatever
 * was chosen and reads it through this, so a condition that does not fit for a
 * moment (a copy put in front of the step, a move up and back) is kept on hold
 * and applies again once the step is back after the right kind of step, rather
 * than being lost. Only this fitted condition is ever shown or saved.
 */
export const effectiveOnlyIf = (steps: Pick<StepDraft, 'actionType' | 'onlyIf'>[], i: number): StepConditions | undefined =>
  i > 0 ? fitConditions(steps[i]?.onlyIf, steps[i - 1]?.actionType) : undefined;

export const stepsFromSequence = (sequence: Pick<Sequence, 'steps'> | null): EditorStep[] => fitEditorSteps((sequence?.steps ?? []).map(toEditorStep));

export const stepsFromPreset = (preset: SequencePreset): EditorStep[] => fitEditorSteps(preset.steps().map(toEditorStep));

// ------------------------------------------------------------------ list edits

// The edits below leave each step's chosen condition as it is; effectiveOnlyIf reads what applies.

export function insertStep(steps: EditorStep[], step: EditorStep, at: number): EditorStep[] {
  const next = [...steps];
  next.splice(Math.max(0, Math.min(at, steps.length)), 0, step);
  return next;
}

/** A copy of step `i`, right after it, with its own key. */
export function duplicateStep(steps: EditorStep[], i: number): EditorStep[] {
  const source = steps[i];
  if (!source) return steps;
  // A copy is a new step: it gets its own id from the server.
  const { id: _sourceId, ...rest } = source;
  const copy: EditorStep = {
    ...rest,
    key: newKey(),
    wait: { ...source.wait },
    ...(source.onlyIf ? { onlyIf: { ...source.onlyIf } } : {}),
  };
  return insertStep(steps, copy, i + 1);
}

export function moveStep(steps: EditorStep[], i: number, by: number): EditorStep[] {
  const j = i + by;
  if (i < 0 || i >= steps.length || j < 0 || j >= steps.length) return steps;
  const next = [...steps];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** A sequence keeps at least one step, so the last one cannot be removed. */
export function removeStep(steps: EditorStep[], i: number): EditorStep[] {
  if (steps.length <= 1 || i < 0 || i >= steps.length) return steps;
  return steps.filter((_, idx) => idx !== i);
}

export function patchStep(steps: EditorStep[], i: number, patch: Partial<EditorStep>): EditorStep[] {
  return steps.map((s, idx) => (idx === i ? { ...s, ...patch } : s));
}

/** The wait as typed, and the minutes it makes; a number still being typed (empty, a decimal) is NaN, which the checks catch. */
export const waitPatch = (value: number, unit: DurationUnit): Pick<EditorStep, 'wait' | 'delayMinutes'> => ({
  wait: { value, unit },
  delayMinutes: Number.isInteger(value) ? toMinutes({ value, unit }) : NaN,
});

/**
 * What is sent to the server: only the field the type uses (the server nulls the
 * other one anyway), each condition as it applies where the step stands (none on
 * the first step), and the voicemail choice only when it differs from the AI Call
 * Agent setting.
 */
export function toPayload(steps: EditorStep[]): StepDraft[] {
  return steps.map((s, i) => {
    const onlyIf = effectiveOnlyIf(steps, i);
    return {
      ...(s.id ? { id: s.id } : {}),
      actionType: s.actionType,
      delayMinutes: s.delayMinutes,
      maxAttempts: s.maxAttempts ?? 1,
      ...(s.actionType === 'sms'
        ? { messageTemplate: s.messageTemplate ?? '' }
        : { voicePrompt: s.voicePrompt ?? '', ...(s.voicemail && s.voicemail !== 'default' ? { voicemail: s.voicemail } : {}) }),
      ...(onlyIf ? { onlyIf } : {}),
    };
  });
}

// ------------------------------------------------------------------ read-back

export interface StepsSummary {
  calls: number;
  texts: number;
  /** Minutes from joining to each step. */
  totals: number[];
  /** Minutes from joining to the last step. */
  span: number;
}

export function summarizeSteps(steps: Pick<StepDraft, 'actionType' | 'delayMinutes'>[]): StepsSummary {
  const totals = runningTotals(steps.map((s) => s.delayMinutes));
  const texts = steps.filter((s) => s.actionType === 'sms').length;
  return { calls: steps.length - texts, texts, totals, span: totals[totals.length - 1] ?? 0 };
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const callsLabel = (n: number) => plural(n, 'AI call');
export const textsLabel = (n: number) => plural(n, 'text');

/**
 * The day a step lands on, counted the way the timeline counts: the day the lead
 * joins is Day 1, so a step 74 days after joining is on Day 75. The server waits
 * each step's delay after the step before (FollowupService.dueAt), so this is the
 * earliest day; contact hours and days off can only move it later.
 */
export const dayLabel = (minutesFromJoining: number): string => `Day ${Math.floor(Math.max(0, minutesFromJoining || 0) / DAY) + 1}`;

/** What a plan sends, in one line, with the same day count as the timeline: "2 AI calls · 2 texts · last step on Day 8". */
export function planSummary(steps: Pick<StepDraft, 'actionType' | 'delayMinutes'>[]): string {
  if (steps.length === 0) return 'No steps yet';
  const { calls, texts, span } = summarizeSteps(steps);
  const parts = [calls ? callsLabel(calls) : '', texts ? textsLabel(texts) : ''].filter(Boolean);
  parts.push(`last step on ${dayLabel(span)}`);
  return parts.join(' · ');
}

/** A step's wait, always from the same point: "14 days after they join", "30 days after step 1", "Right after step 2". */
export function delayLabel(delayMinutes: number, index: number): string {
  const from = index === 0 ? 'they join' : `step ${index}`;
  if (!Number.isFinite(delayMinutes) || delayMinutes <= 0) return index === 0 ? 'Right when they join' : `Right after step ${index}`;
  return `${describeMinutes(delayMinutes)} after ${from}`;
}

/** What always ends a sequence early, whatever its steps say (the engine's rules; not settings). */
export const STOP_RULES: readonly string[] = ['Speaks with the AI on a call', 'Books an appointment', 'Says STOP or that they’re not interested'];
export const TEXT_BACK_NOTE = 'If the lead replies by text, the AI responds and pauses the next follow-up until the conversation ends.';

/**
 * A step added by hand: a day after the one before, empty, and sent only while
 * the lead hasn't responded (no answer to the call before, or no text back), as
 * follow-up tools do by default. Both flags are kept, so the one that fits where
 * the step stands applies, also after a move (effectiveOnlyIf).
 */
export const newStep = (channel: StepChannel): EditorStep => ({ ...blankStep(channel), onlyIf: { lastCallMissed: true, noReply: true } });

/** Nothing written in the step yet: deleting it needs no question. */
export const isEmptyStep = (s: Pick<StepDraft, 'messageTemplate' | 'voicePrompt'>): boolean =>
  !(s.messageTemplate ?? '').trim() && !(s.voicePrompt ?? '').trim();

/** The situations as they read on screen, in the order they are offered. */
export const situationLabels = (triggers: EnrollTrigger[]): string[] =>
  ENROLL_TRIGGERS.filter((t) => triggers.includes(t.value)).map((t) => t.label);

/** The template made for a situation, if there is one. */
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

/**
 * The close-out read back: "Wait 2 days after the final follow-up. If the lead doesn’t respond,
 * update their status to Unresponsive."
 */
export function closeOutSentence(hours: number, unresponsive: boolean): string {
  const time = Number.isFinite(hours) && hours > 0 ? describeMinutes(hours * 60) : 'some time';
  const then = unresponsive ? 'update their status to Unresponsive' : 'keep them in Follow-up';
  return `Wait ${time} after the final follow-up. If the lead doesn’t respond, ${then}.`;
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
  hours: string;
  days: string;
  /** Per lead, per day; 0 is no limit. */
  limits: ContactLimits;
}

/** The office's contact rules (AI Call Agent → Outreach), as read-only lines for the editor. */
export function contactRulesOf(g: Guardrails | null | undefined): ContactRulesView {
  const { from, to } = contactWindowOf(g ?? {});
  return {
    hours: `${clockLabel(from)} to ${clockLabel(to)}`,
    days: openDaysLabel(Array.isArray(g?.skipDays) ? g.skipDays : []),
    limits: { ...DEFAULT_LIMITS, ...(g?.limits ?? {}) },
  };
}
