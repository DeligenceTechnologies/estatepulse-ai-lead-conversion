import React from 'react';
import { ArrowRight, CalendarX, ChevronRight, PhoneForwarded, PhoneMissed, Plus, Snowflake, Sun, UserRound } from 'lucide-react';
import { ENROLL_TRIGGERS, TRIGGER_LABELS, type EnrollTrigger, type Sequence } from '../../utils/sequencesApi';
import { SEQUENCE_PRESETS, type SequencePreset } from '../../utils/journey';
import { planSummary } from '../../utils/sequenceEditor';
import { SheetModal } from '../common/SheetModal';

/** One picture per situation, so they can be told apart at a glance. */
export const SITUATION_ICONS: Partial<Record<EnrollTrigger, React.ComponentType<{ className?: string }>>> = {
  follow_up_no_answer: PhoneMissed,
  qualified_warm: Sun,
  qualified_cold: Snowflake,
  follow_up_callback_requested: PhoneForwarded,
  follow_up_appointment_canceled: CalendarX,
};
export const situationIcon = (t: EnrollTrigger) => SITUATION_ICONS[t] ?? UserRound;

/** The lead categories offered, in order (the retired ones only show on a sequence that still has them). */
export const OFFERED_SITUATIONS = ENROLL_TRIGGERS.filter((t) => !t.legacy);

/** Which situations a sequence that is on already holds, and that sequence. */
export function situationOwners(sequences: Sequence[], except?: string): Map<EnrollTrigger, Sequence> {
  const map = new Map<EnrollTrigger, Sequence>();
  for (const s of sequences) {
    if (s.id === except || s.status !== 'active') continue;
    for (const t of s.enrollTriggers) map.set(t, s);
  }
  return map;
}

/** How a new sequence starts: from a ready-made template, or empty. */
export type NewSequenceStart = { kind: 'template'; preset: SequencePreset } | { kind: 'scratch' };

/**
 * The first screen of a new sequence: two clear choices. A ready-made template
 * (its steps, messages and the leads it is made for, all filled in and all
 * changeable), or start from scratch with an empty timeline.
 *
 * A template's name is the plan; "For" is who it goes to by default. They are
 * shown apart so a template is never mistaken for the audience choice itself.
 */
export const NewSequenceDialog: React.FC<{
  sequences: Sequence[];
  onStart: (start: NewSequenceStart) => void;
  onClose: () => void;
}> = ({ sequences, onStart, onClose }) => {
  const owners = situationOwners(sequences);
  return (
    <SheetModal title="New sequence" subtitle="Start from a ready-made template, or build your own." wide onClose={onClose}>
      <div className="space-y-4">
        <div>
          <h4 className="text-2xs font-bold uppercase tracking-wider text-slate-500 mb-2">Templates</h4>
          <ul className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {SEQUENCE_PRESETS.map((preset) => {
              const audience = preset.triggers[0];
              const Icon = situationIcon(audience);
              const owner = owners.get(audience);
              return (
                <li key={preset.key}>
                  <button
                    type="button"
                    onClick={() => onStart({ kind: 'template', preset })}
                    className="group w-full h-full text-left flex items-start gap-3 rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-3 cursor-pointer transition-colors hover:border-emerald-600/60 hover:bg-emerald-950/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
                  >
                    <span
                      aria-hidden
                      className="w-9 h-9 rounded-lg border border-slate-800 bg-slate-900 text-slate-300 group-hover:text-emerald-300 flex items-center justify-center shrink-0"
                    >
                      <Icon className="w-4 h-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-semibold text-white">{preset.name}</span>
                      <span className="block text-2xs text-slate-400 mt-0.5">
                        For: <span className="text-slate-300">{preset.triggers.map((t) => TRIGGER_LABELS[t] ?? t).join(', ')}</span>
                      </span>
                      <span className="block text-2xs text-slate-500 mt-1">{planSummary(preset.steps())}</span>
                      {owner && <span className="block text-2xs text-amber-300 mt-1">“{owner.name}” already goes to these leads and is on.</span>}
                    </span>
                    <ChevronRight aria-hidden className="mt-2.5 w-4 h-4 text-slate-600 group-hover:text-emerald-300 shrink-0" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>

        <div className="flex items-center gap-3" aria-hidden>
          <span className="h-px flex-1 bg-slate-800" />
          <span className="text-2xs font-semibold text-slate-500">or</span>
          <span className="h-px flex-1 bg-slate-800" />
        </div>

        {/* Start from scratch: set apart by its dashed teal border, the whole card is the button. */}
        <button
          type="button"
          onClick={() => onStart({ kind: 'scratch' })}
          className="group w-full text-left flex items-start gap-3.5 rounded-xl border border-dashed border-emerald-600/60 bg-emerald-950/15 px-4 py-4 cursor-pointer transition-colors hover:bg-emerald-950/30 hover:border-emerald-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
        >
          <span aria-hidden className="w-10 h-10 rounded-lg bg-emerald-600 text-on-accent flex items-center justify-center shrink-0">
            <Plus className="w-5 h-5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-white">Start from scratch</span>
            <span className="block text-xs text-slate-400 mt-0.5 leading-relaxed">
              Build your own follow-up sequence by adding AI calls and text messages, configuring delays and choosing when each step should run.
            </span>
            <span className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300 group-hover:text-emerald-200">
              Build custom sequence
              <ArrowRight className="w-3.5 h-3.5" />
            </span>
          </span>
        </button>
      </div>
    </SheetModal>
  );
};
