import React from 'react';
import { MessageSquare, PhoneCall } from 'lucide-react';
import { dayLabel, delayLabel, effectiveOnlyIf, type EditorStep } from '../../utils/sequenceEditor';
import { readableTemplate } from './MessageEditor';

/** The condition a step has, short, for the timeline: it is always about the step right before it. */
export const conditionShort = (steps: EditorStep[], i: number): string | null => {
  if (!effectiveOnlyIf(steps, i)) return null;
  return steps[i - 1]?.actionType === 'voice' ? 'Only if the call was missed' : 'Only if no reply yet';
};

/** The round marker on the timeline's line, shared by every row so they all align. */
export const TimelineMarker: React.FC<{ tone?: 'sms' | 'voice' | 'plain'; children: React.ReactNode }> = ({ tone = 'plain', children }) => (
  <span
    aria-hidden
    className={`absolute left-0 top-3 z-10 w-9 h-9 rounded-full border flex items-center justify-center ${
      tone === 'sms'
        ? 'bg-slate-950 border-cyan-500/40 text-cyan-400'
        : tone === 'voice'
          ? 'bg-slate-950 border-emerald-500/40 text-emerald-400'
          : 'bg-slate-900 border-slate-700 text-slate-300'
    }`}
  >
    {children}
  </span>
);

/** A row's card: picked (teal), needing a fix (rose), or at rest. */
export const timelineCard = (selected: boolean, invalid = false) =>
  `w-full text-left rounded-xl border px-4 py-3 transition-colors cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
    selected
      ? 'bg-emerald-950/25 border-emerald-600/70 shadow-lg'
      : invalid
        ? 'bg-rose-500/5 border-rose-500/50 hover:border-rose-400/70'
        : 'bg-slate-900/90 border-slate-800 hover:border-slate-700'
  }`;

/**
 * One step on the timeline: its number and type, the day it lands on, its wait
 * (always counted from the step before), its condition, and one line of what it
 * says. Clicking it opens its settings beside the timeline.
 */
export const TimelineStep: React.FC<{
  steps: EditorStep[];
  index: number;
  /** Minutes from joining to this step. */
  at: number;
  selected: boolean;
  invalid: boolean;
  onSelect: () => void;
}> = ({ steps, index, at, selected, invalid, onSelect }) => {
  const step = steps[index];
  const sms = step.actionType === 'sms';
  const what = sms ? 'Text message' : 'AI call';
  const condition = conditionShort(steps, index);
  const content = sms ? (step.messageTemplate ?? '').trim() : (step.voicePrompt ?? '').trim();
  return (
    <>
      <TimelineMarker tone={sms ? 'sms' : 'voice'}>{sms ? <MessageSquare className="w-4 h-4" /> : <PhoneCall className="w-4 h-4" />}</TimelineMarker>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'step' : undefined}
        aria-label={`Step ${index + 1}: ${what}, ${dayLabel(at)}${invalid ? ', needs a fix' : ''}`}
        className={timelineCard(selected, invalid)}
      >
        <span className="flex items-center gap-2">
          <span className="text-2xs font-bold text-slate-500 tabular-nums">STEP {index + 1}</span>
          <span className="text-sm font-semibold text-white">{what}</span>
          <span className="ml-auto text-2xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-full px-2 py-0.5 shrink-0">
            {dayLabel(at)}
          </span>
        </span>
        <span className="flex items-center gap-2 flex-wrap mt-1 text-2xs text-slate-400">
          <span>{delayLabel(step.delayMinutes, index)}</span>
          {condition && (
            <span className="font-semibold text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-md px-1.5 py-px">{condition}</span>
          )}
        </span>
        <span className={`block text-xs mt-1.5 truncate ${content ? 'text-slate-300' : invalid ? 'text-rose-300' : 'text-slate-500 italic'}`}>
          {sms ? (content ? readableTemplate(content) : 'No message yet') : content || 'Uses your AI Call Agent’s usual script'}
        </span>
      </button>
    </>
  );
};
