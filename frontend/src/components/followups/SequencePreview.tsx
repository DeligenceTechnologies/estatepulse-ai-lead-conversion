import React from 'react';
import { Flag, MessageSquare, OctagonX, PhoneCall, UserPlus, Voicemail } from 'lucide-react';
import type { BusinessDetailsView } from '../../utils/smsConversationApi';
import type { VoicemailStatus } from '../../utils/voicemailApi';
import {
  STOP_RULES,
  TEXT_BACK_NOTE,
  closeOutSentence,
  dayLabel,
  delayLabel,
  type ContactRulesView,
  type EditorStep,
} from '../../utils/sequenceEditor';
import { SmsPreview } from '../journey/SmsPreview';
import { conditionShort } from './TimelineStep';

/** What a call does on an answering machine, in words; reads the office setting when the step defers to it. */
export function voicemailLabel(step: Pick<EditorStep, 'voicemail'>, vm: VoicemailStatus | null): string {
  if (vm && !vm.detect) return 'Voicemail detection is off, so the AI can’t tell a machine';
  const choice = step.voicemail ?? 'default';
  if (choice === 'leave') return 'Leaves your voicemail message';
  if (choice === 'skip') return 'Hangs up, leaves nothing';
  if (!vm) return 'Voicemail as in AI Call Agent settings';
  return vm.enabled ? 'Leaves your voicemail message (your usual setting)' : 'Hangs up, leaves nothing (your usual setting)';
}

/**
 * The whole sequence as a lead lives it, read-only: who gets it, each step on its
 * day with what it says (texts filled in for a sample lead, with what the law
 * adds), what stops it early, and how it ends. Built from the editor's own
 * state, so it shows what will be saved.
 */
export const SequencePreview: React.FC<{
  joiners: string[];
  steps: EditorStep[];
  totals: number[];
  closeOutHours: number;
  closeOutUnresponsive: boolean;
  details: BusinessDetailsView | null;
  voicemail: VoicemailStatus | null;
  rules: ContactRulesView;
}> = (p) => (
  <div className="space-y-5">
    <ol className="relative space-y-3 before:absolute before:left-[13px] before:top-4 before:bottom-4 before:w-px before:bg-slate-800">
      <li className="relative flex items-start gap-3">
        <span className="relative z-10 w-7 h-7 rounded-full bg-slate-900 border border-slate-700 text-slate-300 flex items-center justify-center shrink-0">
          <UserPlus className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0 pt-0.5">
          <p className="text-xs font-semibold text-slate-100">Day 1 · The lead joins</p>
          <p className="text-2xs text-slate-400 mt-0.5">{p.joiners.length ? p.joiners.join(' · ') : 'No one picked yet'}</p>
        </div>
      </li>

      {p.steps.length === 0 && (
        <li className="relative pl-10 text-xs text-slate-500">No steps added yet.</li>
      )}

      {p.steps.map((s, i) => {
        const sms = s.actionType === 'sms';
        const condition = conditionShort(p.steps, i);
        return (
          <li key={s.key} className="relative flex items-start gap-3">
            <span
              className={`relative z-10 w-7 h-7 rounded-full border flex items-center justify-center shrink-0 bg-slate-950 ${
                sms ? 'border-cyan-500/40 text-cyan-400' : 'border-emerald-500/40 text-emerald-400'
              }`}
            >
              {sms ? <MessageSquare className="w-3.5 h-3.5" /> : <PhoneCall className="w-3.5 h-3.5" />}
            </span>
            <div className="min-w-0 flex-1 rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2.5 space-y-2">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-100">
                    Step {i + 1} · {sms ? 'Text message' : 'AI call'}
                  </span>
                  <span className="ml-auto text-2xs font-semibold text-amber-300">{dayLabel(p.totals[i] ?? 0)}</span>
                </div>
                <p className="text-2xs text-slate-400 mt-0.5">
                  {delayLabel(s.delayMinutes, i)}
                  {condition && <span className="text-emerald-300"> · {condition.toLowerCase()}</span>}
                </p>
              </div>
              {sms ? (
                (s.messageTemplate ?? '').trim() ? (
                  <SmsPreview template={s.messageTemplate ?? ''} first={false} details={p.details} />
                ) : (
                  <p className="text-xs text-rose-300">No message yet.</p>
                )
              ) : (
                <div className="space-y-1">
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {(s.voicePrompt ?? '').trim() || <span className="text-slate-500 italic">Calls with your AI Call Agent’s usual script.</span>}
                  </p>
                  <p className="flex items-center gap-1 text-2xs text-slate-500">
                    <Voicemail className="w-3 h-3" />
                    {voicemailLabel(s, p.voicemail)}
                  </p>
                </div>
              )}
            </div>
          </li>
        );
      })}

      <li className="relative flex items-start gap-3">
        <span className="relative z-10 w-7 h-7 rounded-full bg-slate-900 border border-slate-700 text-slate-300 flex items-center justify-center shrink-0">
          <Flag className="w-3.5 h-3.5" />
        </span>
        <div className="min-w-0 pt-0.5">
          <p className="text-xs font-semibold text-slate-100">If they never reply</p>
          <p className="text-2xs text-slate-400 mt-0.5">After the last step, {closeOutSentence(p.closeOutHours, p.closeOutUnresponsive)}.</p>
        </div>
      </li>
    </ol>

    <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
        <OctagonX className="w-3.5 h-3.5 text-rose-300" />
        It stops by itself when the lead…
      </p>
      <ul className="flex flex-wrap gap-1.5">
        {STOP_RULES.map((s) => (
          <li key={s} className="text-2xs text-slate-300 bg-slate-900 border border-slate-800 rounded-md px-2 py-1">
            {s}
          </li>
        ))}
      </ul>
      <p className="text-2xs text-slate-500">{TEXT_BACK_NOTE}</p>
    </div>

    <p className="text-2xs text-slate-500 leading-relaxed">
      Days are the earliest a step can go. Texts and calls go out only from {p.rules.hours}
      {p.rules.days === 'Every day' ? '' : ` (${p.rules.days})`}, in the lead’s own time zone. Messages show a sample lead.
    </p>
  </div>
);
