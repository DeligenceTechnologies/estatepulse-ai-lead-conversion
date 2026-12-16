import React from 'react';
import { ArrowDown, ArrowUp, Clock, Copy, MessageSquare, PhoneCall, Trash2, X } from 'lucide-react';
import type { StepChannel, StepVoicemail } from '../../utils/journey';
import type { DurationUnit } from '../../utils/duration';
import type { VoicemailStatus } from '../../utils/voicemailApi';
import { STEP_RULES } from '../../utils/sequenceSteps';
import { dayLabel, effectiveOnlyIf, type EditorStep } from '../../utils/sequenceEditor';
import { IconButton } from '../common/Button';
import { Select } from '../common/Select';
import { DurationInput } from '../journey/DurationInput';
import { MessageEditor } from './MessageEditor';

const area =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y leading-relaxed';
const selectClass =
  'bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-7 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50';

/** The one condition a step can have, in words: it is always about the step right before it. */
export const onlyIfLabel = (previous: StepChannel): string =>
  previous === 'voice' ? 'Only if they didn’t pick up the call before' : 'Only if they haven’t texted back yet';

const Section: React.FC<{ title: string; hint?: React.ReactNode; children: React.ReactNode }> = ({ title, hint, children }) => (
  <section className="space-y-2">
    <div>
      <h4 className="text-xs font-semibold text-slate-300">{title}</h4>
      {hint && <p className="text-2xs text-slate-500 mt-0.5 leading-relaxed">{hint}</p>}
    </div>
    {children}
  </section>
);

export interface StepSettingsProps {
  steps: EditorStep[];
  index: number;
  /** Minutes from joining to this step. */
  at: number;
  problem: string | null;
  voicemail: VoicemailStatus | null;
  onChannel: (channel: StepChannel) => void;
  onWait: (value: number, unit: DurationUnit) => void;
  onText: (text: string) => void;
  onNote: (text: string) => void;
  onOnlyIf: (on: boolean) => void;
  onVoicemail: (v: StepVoicemail) => void;
  onMove: (by: -1 | 1) => void;
  onDuplicate?: () => void;
  /** Absent on the last step left: a sequence keeps at least one. */
  onRemove?: () => void;
  /** Shown as a close button at the end of the header row (the wide-screen side panel). */
  onClose?: () => void;
}

/**
 * Everything about one step, in the side panel beside the timeline (under the
 * step on a narrow screen): its type, when it goes, whether it always goes, and
 * what it says. One short form, no tabs; the step's own actions sit at the top.
 */
export const StepSettings: React.FC<StepSettingsProps> = (p) => {
  const step = p.steps[p.index];
  const sms = step.actionType === 'sms';
  const first = p.index === 0;
  const previous = p.steps[p.index - 1]?.actionType;
  const conditional = !!effectiveOnlyIf(p.steps, p.index);
  const waitInvalid = !Number.isInteger(step.wait.value) || step.wait.value < 0 || step.delayMinutes > STEP_RULES.maxDelayMinutes;
  const n = p.index + 1;

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3 pb-4 border-b border-slate-800">
        <span
          aria-hidden
          className={`w-9 h-9 rounded-full border flex items-center justify-center shrink-0 ${
            sms ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-400' : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
          }`}
        >
          {sms ? <MessageSquare className="w-4 h-4" /> : <PhoneCall className="w-4 h-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-white">
            Step {n} · {sms ? 'Text message' : 'AI call'}
          </h3>
          <p className="text-2xs text-slate-400 mt-0.5">
            <span className="text-amber-300 font-semibold">{dayLabel(p.at)}</span> at the earliest
          </p>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <IconButton size="sm" onClick={() => p.onMove(-1)} disabled={first} aria-label={`Move step ${n} up`} title="Move up" icon={<ArrowUp />} />
          <IconButton
            size="sm"
            onClick={() => p.onMove(1)}
            disabled={p.index === p.steps.length - 1}
            aria-label={`Move step ${n} down`}
            title="Move down"
            icon={<ArrowDown />}
          />
          <IconButton size="sm" onClick={p.onDuplicate} disabled={!p.onDuplicate} aria-label={`Duplicate step ${n}`} title="Duplicate" icon={<Copy />} />
          <IconButton
            size="sm"
            className="hover:text-rose-300!"
            onClick={p.onRemove}
            disabled={!p.onRemove}
            aria-label={`Delete step ${n}`}
            title={p.onRemove ? 'Delete' : 'A sequence needs at least one step'}
            icon={<Trash2 />}
          />
          {p.onClose && (
            <IconButton size="sm" onClick={p.onClose} aria-label="Close and show the sequence details" title="Close" icon={<X />} />
          )}
        </div>
      </div>

      <Section title="Action">
        <div role="radiogroup" aria-label={`Step ${n}: action`} className="grid grid-cols-2 gap-1 rounded-lg border border-slate-800 bg-slate-950 p-1">
          {(
            [
              ['voice', 'AI call', PhoneCall],
              ['sms', 'Text message', MessageSquare],
            ] as const
          ).map(([value, label, Icon]) => {
            const on = step.actionType === value;
            return (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => p.onChannel(value)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-md py-1.5 text-xs font-semibold cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                  on ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${on ? (value === 'sms' ? 'text-cyan-400' : 'text-emerald-400') : ''}`} />
                {label}
              </button>
            );
          })}
        </div>
      </Section>

      <Section title="When">
        <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">
          <span className="text-slate-400">Wait</span>
          <DurationInput value={step.wait.value} unit={step.wait.unit} invalid={waitInvalid} ariaLabel={`Step ${n}: wait`} onChange={p.onWait} />
          <span className="text-slate-400">{first ? 'after they join' : `after step ${p.index}`}</span>
        </div>
        <p className="flex items-start gap-1.5 text-2xs text-slate-500 leading-relaxed">
          <Clock aria-hidden className="w-3 h-3 mt-0.5 shrink-0" />
          <span>Contact hours and days off can move a step later, never earlier.</span>
        </p>
        {!first && previous && (
          <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer w-fit pt-1">
            <input
              type="checkbox"
              checked={conditional}
              onChange={(e) => p.onOnlyIf(e.target.checked)}
              className="mt-0.5 w-4 h-4 rounded border-slate-600 bg-slate-950 accent-emerald-500 cursor-pointer"
            />
            <span>
              {onlyIfLabel(previous)}
              <span className="block text-2xs text-slate-500 mt-0.5">
                {conditional ? `Skipped if they ${previous === 'voice' ? 'answered' : 'replied'}.` : `Goes out whatever happened at step ${p.index}.`}
              </span>
            </span>
          </label>
        )}
      </Section>

      {sms ? (
        <MessageEditor id={`step-${step.key}-text`} value={step.messageTemplate ?? ''} onChange={p.onText} invalid={!!p.problem && !(step.messageTemplate ?? '').trim()} />
      ) : (
        <>
          <Section title="AI call instructions" hint="Optional. The AI already follows your AI Call Agent script; add anything special about this call.">
            <textarea
              id={`step-${step.key}-note`}
              aria-label={`Step ${n}: AI call instructions`}
              rows={3}
              value={step.voicePrompt ?? ''}
              maxLength={STEP_RULES.maxPromptChars}
              onChange={(e) => p.onNote(e.target.value)}
              placeholder="e.g. Second try. Keep it short and ask if they’re still looking."
              className={area}
            />
            <p className="text-2xs text-slate-500 text-right tabular-nums">
              {(step.voicePrompt ?? '').trim().length} / {STEP_RULES.maxPromptChars}
            </p>
          </Section>
          <Section title="If voicemail picks up">
            <VoicemailChoice value={step.voicemail ?? 'default'} status={p.voicemail} onChange={p.onVoicemail} label={`Step ${n}: if voicemail picks up`} />
          </Section>
        </>
      )}

      {p.problem && (
        <p role="alert" className="text-xs font-semibold text-rose-300 bg-rose-500/5 border border-rose-500/25 rounded-lg px-3 py-2">
          {p.problem}
        </p>
      )}
    </div>
  );
};

/** What a call does on an answering machine: the office setting, or this step's own choice. */
const VoicemailChoice: React.FC<{ value: StepVoicemail; status: VoicemailStatus | null; onChange: (v: StepVoicemail) => void; label: string }> = ({
  value,
  status,
  onChange,
  label,
}) => {
  const detectionOff = status?.detect === false;
  return (
    <div className="space-y-1">
      <Select value={value} disabled={detectionOff} onChange={(e) => onChange(e.target.value as StepVoicemail)} aria-label={label} className={selectClass}>
        <option value="default">{status ? `Your usual setting (${status.enabled ? 'leave a message' : 'hang up'})` : 'Your usual setting'}</option>
        <option value="leave">Leave a voicemail</option>
        <option value="skip">Hang up, leave nothing</option>
      </Select>
      {detectionOff && <p className="text-2xs text-slate-500">Voicemail detection is off in AI Call Agent → Voice &amp; calls, so calls can’t tell.</p>}
    </div>
  );
};
