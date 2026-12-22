import React from 'react';
import { Voicemail } from 'lucide-react';
import type { StepChannel, StepConditions, StepVoicemail } from '../../utils/journey';
import { useVoicemailStatus } from '../../utils/voicemailApi';
import { Select } from '../common/Select';

const select =
  'bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-7 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-50 disabled:cursor-not-allowed';

/**
 * Whether a step runs every time or only in one case. A step's condition is
 * about the step right before it, so the one choice offered depends on that
 * step: after a call, "only if they didn't pick up"; after a text, "only if
 * they haven't texted back". The first step has nothing before it and always
 * runs, so it shows nothing here at all.
 *
 * A pick-up needs no option of its own: when the lead talks to the AI, the
 * rest of the sequence is cancelled and the call's result decides what comes
 * next. The hint under the choice says so, because "what if they answer?" is
 * the first thing anyone building a sequence asks.
 */
export const StepCondition: React.FC<{
  previous: StepChannel;
  onlyIf?: StepConditions;
  onChange: (onlyIf: StepConditions | undefined) => void;
}> = ({ previous, onlyIf, onChange }) => {
  const afterCall = previous === 'voice';
  const on = afterCall ? !!onlyIf?.lastCallMissed : !!onlyIf?.noReply;
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">
        <span className="text-slate-400 w-12 shrink-0">Send</span>
        <Select
          value={on ? 'only' : 'always'}
          onChange={(e) =>
            onChange(e.target.value === 'only' ? (afterCall ? { lastCallMissed: true } : { noReply: true }) : undefined)
          }
          aria-label="When this step is sent"
          className={select}
        >
          <option value="always">Every time</option>
          <option value="only">{afterCall ? 'Only if they didn’t pick up the call' : 'Only if they haven’t texted back'}</option>
        </Select>
      </div>
      <p className="text-2xs text-slate-500 leading-relaxed sm:pl-14">
        {afterCall
          ? on
            ? 'Sent only if they didn’t answer the call before.'
            : 'If they answer, the AI talks to them and the steps stop there anyway.'
          : on
            ? 'Skipped if they replied to a text.'
            : 'Sent even if they replied.'}
      </p>
    </div>
  );
};

/**
 * On a call step: what the AI does when an answering machine picks up. When it
 * leaves a message, the message is shown as set in AI Call Agent → Voice & calls:
 * there is one per office, the same on every call, so it is read here, not edited.
 */
export const StepVoicemailSelect: React.FC<{ voicemail?: StepVoicemail; onChange: (v: StepVoicemail) => void }> = ({ voicemail, onChange }) => {
  const vm = useVoicemailStatus();
  const detectionOff = vm?.detect === false;
  const choice = voicemail ?? 'default';
  // What actually happens on this step: its own choice, or the AI Agent setting it defers to.
  const leaves = !!vm && vm.detect && (choice === 'leave' || (choice === 'default' && vm.enabled));
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">
        <span className="text-slate-400">If voicemail picks up</span>
        <Select
          value={choice}
          disabled={detectionOff}
          onChange={(e) => onChange(e.target.value as StepVoicemail)}
          aria-label="If voicemail picks up"
          className={select}
        >
          <option value="default">{vm ? `As in Call Assistant settings (${vm.enabled ? 'leave a voicemail' : 'hang up'})` : 'As in Call Assistant settings'}</option>
          <option value="leave">Leave a voicemail</option>
          <option value="skip">Hang up, leave nothing</option>
        </Select>
        {detectionOff && <span className="text-2xs text-slate-500">Voicemail detection is off in Call Assistant → Voice &amp; calls, so calls can’t tell.</span>}
      </div>
      {leaves && (
        <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2">
          <div className="flex items-center gap-1.5 text-2xs text-slate-500 mb-1">
            <Voicemail className="w-3 h-3" />
            The AI leaves this message after the beep
          </div>
          <p className="text-xs text-slate-300 whitespace-pre-wrap leading-relaxed">{vm.message}</p>
          <p className="text-2xs text-slate-500 mt-1.5">
            {'{{firstName}}'} and {'{{brokerage}}'} are filled in for each lead. To change it, go to Call Assistant → Voice &amp; calls.
          </p>
        </div>
      )}
    </div>
  );
};
