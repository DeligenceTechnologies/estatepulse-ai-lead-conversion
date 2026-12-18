import React from 'react';
import { Plus } from 'lucide-react';
import { SEQUENCE_PRESETS, type SequencePreset } from '../../utils/journey';
import { presetTags } from '../../utils/sequenceEditor';

/** How a new sequence starts: from a playbook (its steps and lead category filled in), or empty. */
export type NewSequenceStart = { kind: 'playbook'; preset: SequencePreset } | { kind: 'scratch' };

const TAG_TONE = {
  call: 'bg-emerald-500/15 text-emerald-300',
  text: 'bg-sky-500/15 text-sky-300',
  missed: 'bg-amber-500/15 text-amber-300',
} as const;

const card =
  'text-left rounded-2xl border border-slate-800 bg-slate-900 cursor-pointer transition-colors hover:border-emerald-600/70 hover:ring-3 hover:ring-emerald-500/15 focus:outline-none focus-visible:border-emerald-600/70 focus-visible:ring-3 focus-visible:ring-emerald-500/25';

/**
 * The first page of a new sequence: start from scratch on top, then the playbooks, each showing
 * its steps by day. Everything a playbook fills in can be changed in the builder after.
 */
export const StartScreen: React.FC<{ onStart: (start: NewSequenceStart) => void }> = ({ onStart }) => (
  <div className="max-w-[54rem] mx-auto px-4 md:px-7 pt-7 pb-24">
    <h1 className="text-2xl md:text-[1.75rem] font-bold text-white tracking-tight">How do you want to follow up?</h1>
    <p className="text-sm text-slate-400 mt-1.5">Start fresh or pick a proven playbook. You can change everything after.</p>

    <button type="button" onClick={() => onStart({ kind: 'scratch' })} className={`${card} w-full mt-6 flex items-center gap-3.5 px-4.5 py-4 border-dashed`}>
      <span aria-hidden className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-300 flex items-center justify-center shrink-0">
        <Plus className="w-5 h-5" />
      </span>
      <span className="min-w-0">
        <span className="block text-base font-bold text-white">Start from scratch</span>
        <span className="block text-sm text-slate-400">Build your own steps from an empty plan</span>
      </span>
    </button>

    <h2 className="mt-6 text-xs font-semibold text-slate-400">Or start from a playbook</h2>
    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 mt-2.5">
      {SEQUENCE_PRESETS.map((preset) => (
        <li key={preset.key}>
          <button type="button" onClick={() => onStart({ kind: 'playbook', preset })} className={`${card} w-full h-full flex flex-col gap-2.5 p-4.5`}>
            <span className="text-base font-bold text-white">{preset.name}</span>
            <span className="text-sm text-slate-400 leading-snug">{preset.description}</span>
            <span className="flex flex-wrap gap-1.5 mt-auto pt-0.5">
              {presetTags(preset).map((tag, i) => (
                <span key={i} className={`text-xs font-medium rounded-lg px-2 py-0.5 ${TAG_TONE[tag.tone]}`}>
                  {tag.label}
                </span>
              ))}
            </span>
          </button>
        </li>
      ))}
    </ul>
  </div>
);
