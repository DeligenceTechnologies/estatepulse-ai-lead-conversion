import React from 'react';
import { ArrowDown, ArrowUp, MessageSquare, PhoneCall, Trash2 } from 'lucide-react';
import type { StepChannel, StepConditions, StepVoicemail } from '../../utils/journey';
import type { DurationUnit } from '../../utils/duration';
import { IconButton } from '../common/Button';
import { DurationInput } from './DurationInput';
import { StepCondition, StepVoicemailSelect } from './StepRules';

const area =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y leading-relaxed';

/**
 * One step of a journey, the same in the new-lead outreach and in a follow-up
 * sequence: what it sends, when, whether it runs every time, and (a call) what
 * it does on voicemail. Each editor keeps its own data shape and maps it onto
 * these props, so the two can never look or read differently.
 *
 * Read top to bottom as a sentence: "Step 2 · AI call — wait 1 day after the
 * step before — send only if they haven't texted back — why the AI is calling".
 */
export interface StepCardProps {
  index: number;
  total: number;
  channel: StepChannel;
  onChannel: (channel: StepChannel) => void;
  wait: { value: number; unit: DurationUnit };
  waitUnits?: readonly DurationUnit[];
  waitInvalid?: boolean;
  onWait: (value: number, unit: DurationUnit) => void;
  /** What the first step's wait is counted from: "the lead joins this sequence", "the lead comes in". */
  startLabel: string;
  /** Where it lands, counted from the start: "Right away", "Day 3". */
  lands: string;
  previous?: StepChannel;
  onlyIf?: StepConditions;
  onOnlyIf: (onlyIf: StepConditions | undefined) => void;
  /** False when the office's AI does not answer texts; the "When" hint then says a reply pauses outreach. */
  aiAnswersTexts?: boolean | null;
  voicemail?: StepVoicemail;
  onVoicemail: (voicemail: StepVoicemail) => void;
  text: string;
  onText: (text: string) => void;
  /** Shown under a text step's message: the filled-in preview. */
  preview?: React.ReactNode;
  callReason: string;
  onCallReason: (reason: string) => void;
  callReasonMax: number;
  onMove: (by: -1 | 1) => void;
  onRemove?: () => void;
  problem?: string | null;
}

export const StepCard: React.FC<StepCardProps> = (p) => {
  const sms = p.channel === 'sms';
  const first = p.index === 0;
  return (
    <div className={`relative bg-slate-950/70 border rounded-xl p-3.5 space-y-3 ${p.problem ? 'border-rose-500/60' : 'border-slate-800'}`}>
      <div className="flex items-center gap-2 flex-wrap">
        <span
          className={`w-7 h-7 rounded-full border flex items-center justify-center shrink-0 ${
            sms ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
          }`}
        >
          {sms ? <MessageSquare className="w-3.5 h-3.5" /> : <PhoneCall className="w-3.5 h-3.5" />}
        </span>
        <span className="text-xs font-bold text-white">Step {p.index + 1}</span>
        {/* The channel as two buttons, not a dropdown: there are only two and both should be visible. */}
        <div role="radiogroup" aria-label={`Step ${p.index + 1}: text or call`} className="inline-flex rounded-lg border border-slate-800 p-0.5 bg-slate-950">
          {(
            [
              ['sms', 'Text message', MessageSquare],
              ['voice', 'AI call', PhoneCall],
            ] as const
          ).map(([value, label, Icon]) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={p.channel === value}
              onClick={() => p.onChannel(value)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-2xs font-semibold cursor-pointer transition-colors ${
                p.channel === value ? 'bg-slate-800 text-white' : 'text-slate-500 hover:text-slate-300'
              }`}
            >
              <Icon className="w-3 h-3" />
              {label}
            </button>
          ))}
        </div>
        <span className="ml-auto text-2xs font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-full px-2 py-0.5">{p.lands}</span>
        <IconButton size="sm" onClick={() => p.onMove(-1)} disabled={first} aria-label="Move step up" icon={<ArrowUp />} />
        <IconButton size="sm" onClick={() => p.onMove(1)} disabled={p.index === p.total - 1} aria-label="Move step down" icon={<ArrowDown />} />
        <IconButton size="sm" className="hover:text-rose-300!" onClick={p.onRemove} disabled={!p.onRemove} aria-label="Remove step" icon={<Trash2 />} />
      </div>

      <div className="space-y-2.5 sm:pl-9">
        <div className="space-y-1">
          <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">
            <span className="text-slate-400 w-12 shrink-0">Wait</span>
            <DurationInput
              value={p.wait.value}
              unit={p.wait.unit}
              units={p.waitUnits}
              invalid={p.waitInvalid}
              ariaLabel={`Step ${p.index + 1}: wait`}
              onChange={p.onWait}
            />
            <span className="text-slate-400">{first ? `after ${p.startLabel}` : 'after the step before'}</span>
          </div>
          {p.wait.value === 0 && <p className="text-2xs text-slate-500 sm:pl-14">{first ? 'Goes out right away.' : 'Goes out right after the step before.'}</p>}
        </div>

        {!first && p.previous && <StepCondition channel={p.channel} previous={p.previous} onlyIf={p.onlyIf} onChange={p.onOnlyIf} aiAnswersTexts={p.aiAnswersTexts} />}

        {sms ? (
          <div className="space-y-1.5">
            <label className="block text-2xs font-semibold text-slate-400" htmlFor={`step-${p.index}-text`}>
              Message
            </label>
            <textarea
              id={`step-${p.index}-text`}
              rows={2}
              value={p.text}
              onChange={(e) => p.onText(e.target.value)}
              placeholder="Hi {{firstName}}, it’s {{brokerage}}. Still looking for a home? Happy to help."
              className={area}
            />
            <p className="text-2xs text-slate-500">
              {'{{firstName}}'} and {'{{brokerage}}'} are filled in for each lead.
            </p>
            {p.preview}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="space-y-1.5">
              <label className="block text-2xs font-semibold text-slate-400" htmlFor={`step-${p.index}-reason`}>
                Why the AI is calling <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <textarea
                id={`step-${p.index}-reason`}
                rows={2}
                value={p.callReason}
                maxLength={p.callReasonMax}
                onChange={(e) => p.onCallReason(e.target.value)}
                placeholder="e.g. Second try. They haven’t answered yet, so keep it short and ask if they’re still looking."
                className={area}
              />
              <p className="text-2xs text-slate-500">The AI already follows your Call Assistant instructions. Add anything special about this call.</p>
            </div>
            <StepVoicemailSelect voicemail={p.voicemail} onChange={p.onVoicemail} />
          </div>
        )}

        {p.problem && (
          <p role="alert" className="text-2xs font-semibold text-rose-300">
            {p.problem}
          </p>
        )}
      </div>
    </div>
  );
};
