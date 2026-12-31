import React, { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { StepVoicemail } from '../../utils/journey';
import type { VoicemailStatus } from '../../utils/voicemailApi';
import { FOLLOW_UP_SAMPLE, OPT_OUT_LINE, previewTemplate } from '../../utils/smsCompliance';
import { STEP_RULES } from '../../utils/sequenceSteps';
import { MAX_DAY, type EditorStep } from '../../utils/sequenceEditor';
import { Button } from '../common/Button';
import { Select } from '../common/Select';
import { MessageEditor } from './MessageEditor';

const SAMPLE_NAME = FOLLOW_UP_SAMPLE.firstName;

/** A message as the sample lead would get it. */
export const sampleText = (template: string, brokerage: string): string => previewTemplate(template, brokerage, FOLLOW_UP_SAMPLE);

/** What a call does when voicemail picks up, in one sentence; null when the AI can't tell (detection off). */
export function voicemailSentence(choice: StepVoicemail | undefined, vm: VoicemailStatus | null): string | null {
  if (vm && !vm.detect) return null;
  const leaves = choice === 'leave' ? true : choice === 'skip' ? false : vm ? vm.enabled : null;
  if (leaves === null) return 'Voicemail as in your Call Assistant settings.';
  return leaves ? 'Leaves a voicemail if no one answers.' : 'Leaves no voicemail.';
}

/** The line under a step's title when it is closed. */
export function stepSummary(step: EditorStep, brokerage: string, vm: VoicemailStatus | null): string {
  if (step.actionType === 'voice') {
    const note = step.voicePrompt.trim();
    return note || ['Uses your AI agent script.', voicemailSentence(step.voicemail, vm)].filter(Boolean).join(' ');
  }
  const text = step.messageTemplate.trim();
  return text ? `“${sampleText(text, brokerage)}”` : 'Write a message…';
}

export const badgeClass = (channel: 'sms' | 'voice') =>
  channel === 'voice' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-sky-500/15 text-sky-300';

/** Day N, typed: only a whole day from 0 to MAX_DAY is taken; anything else goes back to the day it was. */
const DayInput: React.FC<{ value: number; label: string; onChange: (day: number) => void }> = ({ value, label, onChange }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input
      type="number"
      inputMode="numeric"
      min={0}
      max={MAX_DAY}
      step={1}
      value={text}
      aria-label={label}
      onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value.trim() !== '' && Number.isInteger(n) && n >= 0 && n <= MAX_DAY) onChange(n);
      }}
      onBlur={() => setText(String(value))}
      className="w-16 h-9 bg-slate-950 border border-slate-800 rounded-lg px-2.5 text-sm text-white tabular-nums focus:outline-none focus:border-emerald-600"
    />
  );
};

const checkbox = 'mt-0.5 w-4 h-4 rounded border-slate-600 bg-slate-950 accent-emerald-500 cursor-pointer';

export interface StepCardProps {
  step: EditorStep;
  /** Its place in the list, from 1: the number "Fix step 5 to launch" speaks of (QA L-26). */
  number?: number;
  /** The step that runs right before it. */
  prev?: EditorStep;
  open: boolean;
  /** What to fix, when it should be shown. */
  problem: string | null;
  brokerage: string;
  voicemail: VoicemailStatus | null;
  /** A call without its "if they don't pick up" text yet. */
  canAddMissed: boolean;
  onToggle: () => void;
  onChange: (patch: Partial<EditorStep>) => void;
  onDay: (day: number) => void;
  onAddMissed: () => void;
  onDelete: () => void;
  onDone: () => void;
}

/**
 * One step: closed, one line (type, what it says); clicked, it opens in place to edit, with what
 * the lead sees (a text) or what the AI does (a call) beside it. No side panel.
 */
export const StepCard: React.FC<StepCardProps> = (p) => {
  const { step } = p;
  const call = step.actionType === 'voice';
  const what = call ? 'AI call' : 'Text message';
  const summary = stepSummary(step, p.brokerage, p.voicemail);
  const editorId = `step-${step.key}`;
  const detectionOff = p.voicemail?.detect === false;

  return (
    <div
      id={`step-${step.key}-card`}
      className={`w-full min-w-0 rounded-xl border bg-slate-900 overflow-hidden transition-colors ${
        p.open ? 'border-emerald-600/70 ring-3 ring-emerald-500/15' : p.problem ? 'border-rose-500/50' : 'border-slate-800 hover:border-slate-700'
      }`}
    >
      <button
        type="button"
        onClick={p.onToggle}
        aria-expanded={p.open}
        aria-controls={p.open ? editorId : undefined}
        className="w-full flex items-center gap-3 px-3.5 py-3 text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/50"
      >
        <span aria-hidden className={`inline-flex w-11 h-7 items-center justify-center rounded-lg text-xs font-bold shrink-0 ${badgeClass(step.actionType)}`}>
          {call ? 'Call' : 'Text'}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold text-white">
            {p.number ? <span className="font-normal text-slate-400">Step {p.number} · </span> : null}
            {what}
          </span>
          <span className={`block text-xs truncate ${!call && !step.messageTemplate.trim() ? 'text-slate-500 italic' : 'text-slate-400'}`}>{summary}</span>
          {!p.open && p.problem && <span className="block text-xs text-rose-300 mt-0.5 truncate">{p.problem}</span>}
        </span>
        {step.noReply && p.prev?.actionType === 'sms' && (
          <span className="hidden sm:inline text-2xs font-semibold text-slate-300 bg-slate-800/70 rounded-full px-2 py-0.5 shrink-0">If no reply yet</span>
        )}
        <ChevronDown aria-hidden className={`w-4 h-4 text-slate-500 shrink-0 transition-transform ${p.open ? 'rotate-180' : ''}`} />
      </button>

      {p.open && (
        <div id={editorId} className="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_15rem] gap-4 px-3.5 pb-4 pt-3.5 border-t border-slate-800">
          <div className="min-w-0 space-y-3.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex items-center gap-2 text-sm text-slate-300">
                {call ? 'Call on Day' : 'Send on Day'}
                <DayInput value={step.day} label={`${what}: ${call ? 'call' : 'send'} on day`} onChange={p.onDay} />
              </label>
              {!call && (step.missed || step.parentKey) && (
                <label className="flex items-start gap-2 text-sm text-slate-300 cursor-pointer">
                  <input type="checkbox" className={checkbox} checked={step.missed} onChange={(e) => p.onChange({ missed: e.target.checked })} />
                  Only if the call was missed
                </label>
              )}
            </div>

            {/* Never on the first step: it has nothing before it to wait on, so it always runs. */}
            {step.showNoReply && p.prev && (
              <label className="flex items-start gap-2 text-sm text-slate-300 cursor-pointer w-fit">
                <input type="checkbox" className={checkbox} checked={step.noReply} onChange={(e) => p.onChange({ noReply: e.target.checked })} />
                <span>
                  Only if they haven’t texted back
                  {p.prev?.actionType !== 'sms' && <span className="block text-2xs text-slate-500">Applies only when a text comes right before it.</span>}
                </span>
              </label>
            )}

            {call ? (
              <>
                <div>
                  <label htmlFor={`${editorId}-note`} className="block text-xs font-semibold text-slate-200 mb-1.5">
                    Anything special for the AI on this call? <span className="font-normal text-slate-500">(optional)</span>
                  </label>
                  <textarea
                    id={`${editorId}-note`}
                    rows={3}
                    value={step.voicePrompt}
                    maxLength={STEP_RULES.maxPromptChars}
                    onChange={(e) => p.onChange({ voicePrompt: e.target.value })}
                    placeholder="e.g. Second try. Keep it short and offer a showing this week."
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2.5 text-sm text-white placeholder:text-slate-600 focus:outline-none focus:border-emerald-600 resize-y leading-relaxed"
                  />
                </div>
                <label className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                  If voicemail picks up
                  <Select
                    value={step.voicemail ?? 'default'}
                    disabled={detectionOff}
                    onChange={(e) => p.onChange({ voicemail: e.target.value as StepVoicemail })}
                    aria-label={`${what}: if voicemail picks up`}
                    className="max-w-full min-w-0 bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-7 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50"
                  >
                    <option value="default">{p.voicemail ? `Your usual setting (${p.voicemail.enabled ? 'leave a message' : 'leave none'})` : 'Your usual setting'}</option>
                    <option value="leave">Leave a voicemail</option>
                    <option value="skip">Leave no voicemail</option>
                  </Select>
                  {detectionOff && <span className="text-2xs text-slate-500">Voicemail detection is off in Call Assistant → Voice &amp; calls.</span>}
                </label>
                {p.canAddMissed && (
                  <button
                    type="button"
                    onClick={p.onAddMissed}
                    className="inline-flex items-center h-9 px-3.5 rounded-lg border border-dashed border-emerald-600/60 text-sm font-semibold text-emerald-300 cursor-pointer transition-colors hover:bg-emerald-950/30 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                  >
                    + Text them if they don’t pick up
                  </button>
                )}
              </>
            ) : (
              <MessageEditor id={`${editorId}-text`} value={step.messageTemplate} onChange={(messageTemplate) => p.onChange({ messageTemplate })} invalid={!!p.problem} />
            )}

            {p.problem && (
              <p role="alert" className="text-xs font-semibold text-rose-300 bg-rose-500/5 border border-rose-500/25 rounded-lg px-3 py-2">
                {p.problem}
              </p>
            )}

            <div className="flex gap-2 pt-0.5">
              <Button variant="secondary" size="sm" onClick={p.onDelete}>
                Delete
              </Button>
              <Button size="sm" onClick={p.onDone}>
                Done
              </Button>
            </div>
          </div>

          <aside aria-label={call ? 'What the AI does' : `What ${SAMPLE_NAME} sees`} className="rounded-xl bg-slate-950/60 border border-slate-800/60 p-3 self-start">
            <p className="text-2xs font-bold uppercase tracking-wider text-slate-500 mb-2">{call ? 'What the AI does' : `What ${SAMPLE_NAME} sees`}</p>
            <div className="rounded-2xl rounded-bl-sm bg-slate-900 border border-slate-800/60 px-3 py-2.5 text-sm text-slate-200 leading-relaxed whitespace-pre-wrap break-words">
              {call ? (
                <>
                  {step.voicePrompt.trim()
                    ? `Calls ${SAMPLE_NAME} using your Call Assistant instructions, plus: ${step.voicePrompt.trim()}`
                    : `Calls ${SAMPLE_NAME} using your AI agent script.`}
                  {voicemailSentence(step.voicemail, p.voicemail) && <span className="block text-xs text-slate-500 mt-1.5">{voicemailSentence(step.voicemail, p.voicemail)}</span>}
                </>
              ) : step.messageTemplate.trim() ? (
                sampleText(step.messageTemplate, p.brokerage)
              ) : (
                <span className="text-slate-500">Your message will show here</span>
              )}
            </div>
            {!call && (
              <p className="text-2xs text-slate-500 mt-2 leading-relaxed">
                “{OPT_OUT_LINE}” is added to the first text to their number, and your business name and number to texts to Canada.
              </p>
            )}
          </aside>
        </div>
      )}
    </div>
  );
};
