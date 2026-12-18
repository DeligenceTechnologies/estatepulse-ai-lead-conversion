import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'react-toastify';
import { AlertTriangle, ArrowLeft, Check, Eye, Flag, MessageSquare, Pencil, PhoneCall, Plus, UserPlus, X } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { confirmToast } from '../../lib/toast';
import {
  CLOSE_OUT_HOURS,
  ENROLL_TRIGGERS,
  createSequence,
  replaceSteps,
  updateSequence,
  type EnrollTrigger,
  type Sequence,
  type SequenceStatus,
} from '../../utils/sequencesApi';
import { dailyLimitClash, type StepChannel } from '../../utils/journey';
import { getStrategy, type Guardrails } from '../../utils/strategiesApi';
import { splitMinutes, toMinutes, type Duration, type DurationUnit } from '../../utils/duration';
import { firstStepProblem, stepProblem, STEP_RULES } from '../../utils/sequenceSteps';
import { getBusinessDetails, type BusinessDetailsView } from '../../utils/smsConversationApi';
import { useVoicemailStatus } from '../../utils/voicemailApi';
import {
  STOP_RULES,
  TEXT_BACK_NOTE,
  closeOutSentence,
  contactRulesOf,
  dayLabel,
  duplicateStep,
  freeName,
  insertStep,
  isEmptyStep,
  moveStep,
  newStep,
  patchStep,
  planSummary,
  removeStep,
  situationLabels,
  stepsFromPreset,
  stepsFromSequence,
  summarizeSteps,
  toPayload,
  waitPatch,
  type EditorStep,
} from '../../utils/sequenceEditor';
import { useConfirmClose } from '../common/SheetModal';
import { Button, IconButton } from '../common/Button';
import { Select } from '../common/Select';
import { DurationInput } from '../journey/DurationInput';
import { situationIcon, situationOwners, type NewSequenceStart } from './NewSequenceDialog';
import { TimelineMarker, TimelineStep, timelineCard } from './TimelineStep';
import { StepSettings } from './StepSettings';
import { SequencePreview } from './SequencePreview';

/**
 * Build or change a follow-up sequence, full screen.
 *
 * Left, the timeline, read top to bottom like the lead lives it: who receives
 * it, each step (number, type, day, wait, condition, one line of what it says),
 * and what happens if they never reply. Right, a side panel with the settings of
 * whatever is picked on the timeline, so the timeline stays in view while
 * editing; with nothing picked it shows the sequence's name, notes and summary.
 * On a narrow screen the panel opens right under the picked item instead.
 *
 * A new sequence starts from a template (its steps, messages and audience filled
 * in) or from scratch (an empty timeline). Both build the same thing.
 *
 * Nothing about how a sequence runs is decided here. The step shape, the
 * condition rule and the checks are the server's (sequenceEditor.ts,
 * sequenceSteps.ts), and saving makes the same calls as before: a POST for a new
 * one; for an edit, a PATCH of the details and a PUT that replaces the steps.
 *
 * It covers the whole screen because the app's router has no blocker: leaving by
 * the sidebar would lose the changes without a question. Escape, the back arrow
 * and Cancel all ask before discarding them.
 */

interface Props {
  /** Null creates a new sequence; a sequence edits it. */
  sequence: Sequence | null;
  /** A new sequence: the template picked, or start from scratch. */
  start?: NewSequenceStart;
  /** Every sequence of the office: a lead category another one that is on holds is shown as taken. */
  sequences?: Sequence[];
  onClose: () => void;
  onSaved: () => void;
}

/** What the side panel shows: the sequence's details, who receives it, the ending, or a step (by key). */
type Panel = 'details' | 'audience' | 'end' | string;

const CLOSE_OUT_UNITS: readonly DurationUnit[] = ['hours', 'days'];
const card = 'bg-slate-900/90 border border-slate-800 rounded-2xl shadow-xl';
const input =
  'w-full bg-slate-950 border rounded-lg px-3 py-2 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-600';
const selectClass = 'bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-7 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600';

/** Wide enough for the timeline and the side panel next to each other. */
function useWide(): boolean {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return wide;
}

const PanelHeading: React.FC<{ icon: React.ReactNode; title: string; hint?: string; onClose?: () => void }> = ({ icon, title, hint, onClose }) => (
  <div className="flex items-start gap-3 pb-4 border-b border-slate-800">
    <span aria-hidden className="w-9 h-9 rounded-full bg-slate-900 border border-slate-700 text-slate-300 flex items-center justify-center shrink-0">
      {icon}
    </span>
    <div className="min-w-0 flex-1">
      <h3 className="text-sm font-bold text-white">{title}</h3>
      {hint && <p className="text-2xs text-slate-400 mt-0.5 leading-relaxed">{hint}</p>}
    </div>
    {onClose && <IconButton size="sm" onClick={onClose} aria-label="Close and show the sequence details" title="Close" icon={<X />} />}
  </div>
);

const StopRules: React.FC = () => (
  <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
    <p className="text-xs font-semibold text-slate-300">The sequence stops automatically when the lead:</p>
    <ul className="flex flex-wrap gap-1.5">
      {STOP_RULES.map((s) => (
        <li key={s} className="text-2xs text-slate-300 bg-slate-900 border border-slate-800 rounded-md px-2 py-1">
          {s}
        </li>
      ))}
    </ul>
    <p className="text-2xs text-slate-500">{TEXT_BACK_NOTE}</p>
  </div>
);

export const SequenceBuilder: React.FC<Props> = ({ sequence, start, sequences = [], onClose, onSaved }) => {
  const isNew = sequence === null;
  const scratch = isNew && start?.kind === 'scratch';
  const wide = useWide();

  // ------------------------------------------------------------------ state
  // A template brings its steps, its name and the leads it is made for; scratch starts empty.
  const [initialValues] = useState(() => {
    if (!isNew) return { name: sequence.name, description: sequence.description ?? '', steps: stepsFromSequence(sequence), triggers: sequence.enrollTriggers };
    if (start?.kind === 'template') {
      const otherNames = sequences.filter((s) => s.status !== 'archived').map((s) => s.name);
      return { name: freeName(start.preset.name, otherNames), description: '', steps: stepsFromPreset(start.preset), triggers: [...start.preset.triggers] };
    }
    return { name: '', description: '', steps: [] as EditorStep[], triggers: [] as EnrollTrigger[] };
  });
  const [name, setName] = useState(initialValues.name);
  const [description, setDescription] = useState(initialValues.description);
  const [status, setStatus] = useState<SequenceStatus>(sequence?.status ?? 'active');
  const [triggers, setTriggers] = useState<EnrollTrigger[]>(initialValues.triggers);
  const [steps, setSteps] = useState<EditorStep[]>(initialValues.steps);
  const [closeOut, setCloseOut] = useState<Duration>(() => splitMinutes((sequence?.closeOutHours ?? CLOSE_OUT_HOURS.default) * 60, CLOSE_OUT_UNITS));
  const [closeOutUnresponsive, setCloseOutUnresponsive] = useState<boolean>(sequence?.closeOutUnresponsive ?? true);

  /** The item picked on the timeline. Null: nothing (a wide screen then shows the details). */
  const [panel, setPanel] = useState<Panel | null>(scratch ? 'details' : null);
  const [addOpen, setAddOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [guardrails, setGuardrails] = useState<Guardrails | null>(null);
  const [details, setDetails] = useState<BusinessDetailsView | null>(null);
  const [saving, setSaving] = useState(false);
  // Problems show once a save was tried, not on a blank step just added.
  const [checked, setChecked] = useState(false);

  const voicemail = useVoicemailStatus();
  const rootRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const emptyRef = useRef<HTMLDivElement>(null);
  const addRef = useRef<HTMLDivElement>(null);
  const savingRef = useRef(false);

  useEffect(() => {
    // The contact rules (the daily-limit warning, the contact-hours line) and the brokerage, for the preview.
    getStrategy()
      .then((s) => setGuardrails(s.guardrails ?? {}))
      .catch(() => undefined);
    getBusinessDetails()
      .then(setDetails)
      .catch(() => undefined);
  }, []);
  const rules = useMemo(() => contactRulesOf(guardrails), [guardrails]);

  // ------------------------------------------------------- derived values
  const shown: Panel | null = panel ?? (wide ? 'details' : null);
  const isActive = status === 'active';
  // Switching off a sequence that arrived archived keeps it archived, rather than reviving it as merely off.
  const offStatus: SequenceStatus = sequence?.status === 'archived' ? 'archived' : 'inactive';
  const owners = useMemo(() => situationOwners(sequences, sequence?.id), [sequences, sequence?.id]);
  /** Categories ticked here that another sequence which is on holds: the server refuses to switch this one on with them. */
  const clashing = isActive ? triggers.filter((t) => owners.has(t)) : [];

  const closeOutHours = toMinutes(closeOut) / 60;
  const closeOutValid =
    Number.isInteger(closeOut.value) && Number.isInteger(closeOutHours) && closeOutHours >= CLOSE_OUT_HOURS.min && closeOutHours <= CLOSE_OUT_HOURS.max;

  const summary = summarizeSteps(steps);
  const clash = dailyLimitClash(
    steps.map((s, i) => ({ channel: s.actionType, at: summary.totals[i] ?? 0 })),
    rules.limits,
  );
  const full = steps.length >= STEP_RULES.maxSteps;
  const joiners = situationLabels(triggers);
  const invalidSteps = useMemo(() => new Set(checked ? steps.filter((s) => stepProblem(s)).map((s) => s.key) : []), [checked, steps]);

  /** Compared against what was on screen at open, so typing a character and deleting it again leaves it unchanged. */
  const snapshot = () =>
    JSON.stringify({ n: name, d: description, s: status, t: [...triggers].sort(), st: toPayload(steps), co: closeOutHours, cu: closeOutUnresponsive });
  const initial = useMemo(
    snapshot,
    // Deliberately empty: this is the snapshot at open, not a live value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const dirty = snapshot() !== initial;
  const requestClose = useConfirmClose(dirty, onClose);

  // ------------------------------------------------------ page behaviour
  // Escape closes what is on top first: the add menu, the preview, then (asking when there are changes) the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (addOpen) setAddOpen(false);
      else if (previewOpen) setPreviewOpen(false);
      else requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [addOpen, previewOpen, requestClose]);

  // The add menu closes on a click anywhere else.
  useEffect(() => {
    if (!addOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (!addRef.current?.contains(e.target as Node)) setAddOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [addOpen]);

  // The page behind does not scroll, and the keyboard starts here: on the name, for a sequence built from scratch.
  useEffect(() => {
    rootRef.current?.focus();
    if (scratch) requestAnimationFrame(() => nameRef.current?.focus());
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [scratch]);

  // Closing the tab or reloading with changes asks the browser's own question.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  // ------------------------------------------------------------ editing
  /** Picks an item and brings it (and, on a narrow screen, its settings under it) into view. */
  const pick = (id: Panel) => {
    setPanel(id);
    requestAnimationFrame(() => document.querySelector(`[data-item="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };
  /** Clicking the picked item again puts it down. */
  const toggle = (id: Panel) => (panel === id ? setPanel(null) : pick(id));

  const editDetails = () => {
    pick('details');
    requestAnimationFrame(() => nameRef.current?.focus());
  };

  const updateStep = (key: string, patch: Partial<EditorStep>) =>
    setSteps((prev) => {
      const i = prev.findIndex((s) => s.key === key);
      return i < 0 ? prev : patchStep(prev, i, patch);
    });

  const addStep = (channel: StepChannel) => {
    setAddOpen(false);
    const step = newStep(channel);
    setSteps((prev) => insertStep(prev, step, prev.length));
    pick(step.key);
  };

  const duplicate = (key: string) => {
    const i = steps.findIndex((s) => s.key === key);
    if (i < 0 || full) return;
    const next = duplicateStep(steps, i);
    setSteps(next);
    if (next[i + 1]) pick(next[i + 1].key);
  };

  const move = (key: string, by: -1 | 1) => setSteps((prev) => moveStep(prev, prev.findIndex((s) => s.key === key), by));

  const remove = async (key: string) => {
    const target = steps.find((s) => s.key === key);
    if (!target) return;
    if (!isEmptyStep(target)) {
      const what = target.actionType === 'sms' ? 'text message' : 'AI call';
      if (!(await confirmToast(`Delete this ${what}? Nothing changes until you ${isNew ? 'create the sequence' : 'save'}.`, 'Delete'))) return;
    }
    // By key, not position: the list may have changed while the question was open.
    // A new sequence may go back to no steps; a saved one keeps at least one.
    setSteps((prev) => {
      const at = prev.findIndex((s) => s.key === key);
      if (at < 0) return prev;
      return isNew && prev.length === 1 ? [] : removeStep(prev, at);
    });
    setPanel(null);
  };

  const toggleTrigger = (t: EnrollTrigger) => setTriggers((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  // ---------------------------------------------------------- saving
  /** The first thing that stops a save, with where to fix it; null when it can go. */
  const firstProblem = (): { message: string; fix: () => void } | null => {
    if (!name.trim()) return { message: 'Give the sequence a name.', fix: editDetails };
    if (triggers.length === 0) return { message: 'No categories selected. Choose at least one lead category to continue.', fix: () => pick('audience') };
    if (steps.length === 0) {
      return {
        message: 'Add at least one step: an AI call or a text message.',
        fix: () => {
          setPanel(null);
          emptyRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        },
      };
    }
    const sp = firstStepProblem(steps);
    if (sp) {
      return {
        message: sp.index >= 0 ? `Step ${sp.index + 1}: ${sp.message}` : sp.message,
        fix: () => sp.index >= 0 && steps[sp.index] && pick(steps[sp.index].key),
      };
    }
    if (!closeOutValid) return { message: 'If the lead doesn’t respond: use a whole number from 1 hour to 30 days.', fix: () => pick('end') };
    if (clashing.length) {
      const holder = owners.get(clashing[0])?.name;
      return {
        message: `“${holder}” already goes to “${situationLabels([clashing[0]])[0]}” and is on. Change who receives this one, or switch it off.`,
        fix: () => pick('audience'),
      };
    }
    return null;
  };

  const save = async () => {
    if (savingRef.current) return;
    const problem = firstProblem();
    if (problem) {
      setChecked(true);
      problem.fix();
      toast.error(problem.message);
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const payloadSteps = toPayload(steps);
      const base = { name: name.trim(), status, enrollTriggers: triggers, closeOutHours, closeOutUnresponsive };
      if (isNew) {
        await createSequence({ ...base, description: description.trim() || undefined, steps: payloadSteps });
      } else {
        await updateSequence(sequence.id, { ...base, description: description.trim() || null });
        try {
          await replaceSteps(sequence.id, payloadSteps);
        } catch (e) {
          // The details did save: say so, refresh the list, and keep the page open for the steps.
          onSaved();
          toast.error(`The details were saved, but the steps were not. ${messageFor(e)}`);
          return;
        }
      }
      toast.success(isNew ? (isActive ? 'Sequence created and switched on.' : 'Sequence created, switched off.') : 'Sequence saved.');
      onSaved();
      onClose();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  // ----------------------------------------------------------- panels
  /** The side panel closes back to the details; a narrow screen has its own Done button instead. */
  const closePanel = wide ? () => setPanel(null) : undefined;
  const detailsPanel = (
    <div className="space-y-5">
      <PanelHeading icon={<Pencil className="w-4 h-4" />} title="Sequence details" hint="Only your team sees these. Leads never do." />
      <div className="space-y-1.5">
        <label htmlFor="sequence-name" className="block text-xs font-semibold text-slate-300">
          Name
        </label>
        <input
          id="sequence-name"
          ref={nameRef}
          className={`${input} ${checked && !name.trim() ? 'border-rose-500/70' : 'border-slate-800'}`}
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Open house follow-up"
          aria-invalid={(checked && !name.trim()) || undefined}
        />
      </div>
      <div className="space-y-1.5">
        <label htmlFor="sequence-notes" className="block text-xs font-semibold text-slate-300">
          Description <span className="font-normal text-slate-500">(optional)</span>
        </label>
        <textarea
          id="sequence-notes"
          className={`${input} border-slate-800 h-20 resize-none leading-relaxed`}
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What it’s for, who looks after it…"
        />
      </div>
      <dl className="grid grid-cols-3 gap-2 text-center">
        {(
          [
            ['AI calls', String(summary.calls)],
            ['Texts', String(summary.texts)],
            ['Last step', steps.length ? dayLabel(summary.span) : '—'],
          ] as const
        ).map(([label, value]) => (
          <div key={label} className="rounded-xl border border-slate-800 bg-slate-950/60 px-2 py-2.5">
            <dd className="text-sm font-bold text-white">{value}</dd>
            <dt className="text-2xs text-slate-400">{label}</dt>
          </div>
        ))}
      </dl>
      <StopRules />
      <p className="text-2xs text-slate-500 leading-relaxed">
        Texts and calls go out only from {rules.hours}
        {rules.days === 'Every day' ? '' : ` (${rules.days})`}, in the lead’s own time zone. Change this in AI Call Agent → Outreach → Contact rules.
      </p>
    </div>
  );

  const audiencePanel = (
    <div className="space-y-4">
      <PanelHeading
        icon={<UserPlus className="w-4 h-4" />}
        title="Choose which leads enter this sequence"
        hint="Automatically add leads when they match any of the selected categories."
        onClose={closePanel}
      />
      <div className="space-y-1.5" role="group" aria-label="Choose which leads enter this sequence">
        {ENROLL_TRIGGERS.filter((t) => !t.legacy || triggers.includes(t.value)).map((t) => {
          const on = triggers.includes(t.value);
          const owner = owners.get(t.value);
          // Taken only matters while this one is on: each lead category can be in one active sequence at a time.
          const locked = !on && isActive && !!owner;
          const Icon = situationIcon(t.value);
          return (
            <label
              key={t.value}
              className={`flex items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors ${
                locked
                  ? 'border-slate-800/60 opacity-60 cursor-not-allowed'
                  : on
                    ? 'border-emerald-600/60 bg-emerald-950/20 cursor-pointer'
                    : 'border-slate-800 hover:border-slate-700 cursor-pointer'
              } has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-emerald-500/50`}
            >
              <input type="checkbox" className="sr-only" checked={on} disabled={locked} onChange={() => toggleTrigger(t.value)} />
              <span
                aria-hidden
                className={`mt-0.5 w-4 h-4 rounded border flex items-center justify-center shrink-0 ${on ? 'bg-emerald-600 border-emerald-600 text-on-accent' : 'border-slate-600'}`}
              >
                {on && <Check className="w-3 h-3" strokeWidth={3} />}
              </span>
              <Icon aria-hidden className="mt-0.5 w-4 h-4 text-slate-400 shrink-0" />
              <span className="min-w-0">
                <span className="block text-xs font-semibold text-slate-100">{t.label}</span>
                <span className="block text-2xs text-slate-500">{t.hint}</span>
                {owner && (
                  <span className="block text-2xs text-amber-300 mt-0.5">{on ? `“${owner.name}” also has it and is on.` : `In “${owner.name}”, which is on`}</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
      <p className="text-2xs text-slate-500">Each lead category can only be assigned to one active sequence at a time.</p>
    </div>
  );

  const endPanel = (
    <div className="space-y-5">
      <PanelHeading icon={<Flag className="w-4 h-4" />} title="If the lead doesn’t respond" hint="Choose what happens after the final follow-up if the lead doesn’t respond." onClose={closePanel} />
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
          <span>Wait</span>
          <DurationInput
            value={closeOut.value}
            unit={closeOut.unit}
            units={CLOSE_OUT_UNITS}
            min={1}
            invalid={!closeOutValid}
            ariaLabel="Time to reply after the last step"
            onChange={(value, unit) => setCloseOut({ value, unit })}
          />
          <span>for a response, then</span>
          <Select
            className={selectClass}
            value={closeOutUnresponsive ? 'unresponsive' : 'keep'}
            onChange={(e) => setCloseOutUnresponsive(e.target.value === 'unresponsive')}
            aria-label="Then"
          >
            <option value="unresponsive">Mark as Unresponsive</option>
            <option value="keep">Keep in Follow-up</option>
          </Select>
        </div>
        {closeOutValid ? (
          <p className="text-2xs text-slate-500">Leads who respond or speak with the AI won’t be marked as unresponsive.</p>
        ) : (
          <p role="alert" className="text-2xs font-semibold text-rose-300">
            Use a whole number from 1 hour to 30 days.
          </p>
        )}
      </div>
      <StopRules />
    </div>
  );

  const stepIndex = shown ? steps.findIndex((s) => s.key === shown) : -1;
  const picked = stepIndex >= 0 ? steps[stepIndex] : null;
  const stepPanel = picked ? (
    <StepSettings
      key={picked.key}
      steps={steps}
      index={stepIndex}
      at={summary.totals[stepIndex] ?? 0}
      problem={checked ? stepProblem(picked) : null}
      voicemail={voicemail}
      onChannel={(actionType) => updateStep(picked.key, { actionType })}
      onWait={(value, unit) => updateStep(picked.key, waitPatch(value, unit))}
      onText={(messageTemplate) => updateStep(picked.key, { messageTemplate })}
      onNote={(voicePrompt) => updateStep(picked.key, { voicePrompt })}
      onOnlyIf={(on) => updateStep(picked.key, { onlyIf: on ? { lastCallMissed: true, noReply: true } : undefined })}
      onVoicemail={(v) => updateStep(picked.key, { voicemail: v })}
      onMove={(by) => move(picked.key, by)}
      onDuplicate={full ? undefined : () => duplicate(picked.key)}
      onRemove={isNew || steps.length > 1 ? () => void remove(picked.key) : undefined}
      onClose={closePanel}
    />
  ) : null;

  const panelFor = (id: Panel | null): React.ReactNode =>
    id === 'details' ? detailsPanel : id === 'audience' ? audiencePanel : id === 'end' ? endPanel : id && picked?.key === id ? stepPanel : null;

  /** On a narrow screen, the settings open right under the item picked. */
  const inline = (id: Panel) =>
    !wide && panel === id ? (
      <div className={`${card} p-4 mt-2 space-y-4`}>
        {panelFor(id)}
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={() => setPanel(null)}>
            Done
          </Button>
        </div>
      </div>
    ) : null;

  // ----------------------------------------------------------- page
  const statusNote = isNew ? 'Draft' : dirty ? 'Unsaved changes' : 'All changes saved';

  return createPortal(
    <div
      ref={rootRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 bg-slate-950 flex flex-col text-slate-100 outline-none"
      role="dialog"
      aria-modal="true"
      aria-label={isNew ? 'Create follow-up sequence' : `Edit ${sequence.name}`}
    >
      {/* Top bar: the name (edited in Details), whether it is saved, Preview, on or off, and the one button that saves. */}
      <header className="shrink-0 border-b border-slate-800 bg-slate-950">
        <div className="max-w-[82.5rem] mx-auto px-4 md:px-6 py-3 flex flex-wrap items-center gap-x-4 gap-y-2">
          <IconButton onClick={requestClose} aria-label="Back to Follow-ups" title="Back to Follow-ups" icon={<ArrowLeft />} />
          <div className="min-w-0 flex-1 basis-56">
            <p className="text-2xs text-slate-500">{isNew ? 'Create follow-up sequence' : 'Follow-ups'}</p>
            <button
              type="button"
              onClick={editDetails}
              title="Edit the name and description"
              className="group max-w-full inline-flex items-center gap-1.5 text-left rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 cursor-pointer"
            >
              <span className={`text-base font-bold truncate ${name.trim() ? 'text-white' : 'text-slate-500 italic'}`}>{name.trim() || 'Untitled sequence'}</span>
              <Pencil aria-hidden className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-300 shrink-0" />
            </button>
            <p className="text-2xs text-slate-400">
              {isNew ? 'Build an automated follow-up plan for your leads using AI calls and text messages.' : planSummary(steps)}
            </p>
          </div>

          <span className="hidden md:flex items-center gap-1.5 text-2xs text-slate-400" aria-live="polite">
            {(isNew || dirty) && <span aria-hidden className={`w-2 h-2 rounded-full ${dirty ? 'bg-amber-400' : 'bg-slate-600'}`} />}
            {statusNote}
          </span>
          <Button variant="secondary" size="sm" onClick={() => setPreviewOpen(true)} icon={<Eye />}>
            Preview
          </Button>
          <button
            type="button"
            role="switch"
            aria-checked={isActive}
            onClick={() => setStatus(isActive ? offStatus : 'active')}
            className="flex items-center gap-2 text-xs font-semibold cursor-pointer rounded-lg px-1 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
            title={isActive ? 'On: leads join it and get its steps' : 'Off: nothing is sent. Leads in it wait, and carry on when you switch it on'}
          >
            <span className={`w-9 h-5 rounded-full relative shrink-0 transition-colors ${isActive ? 'bg-emerald-600' : 'bg-slate-700'}`}>
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent shadow transition-all ${isActive ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
            <span className={isActive ? 'text-emerald-300' : 'text-slate-400'}>{isActive ? 'On' : 'Off'}</span>
          </button>
          <Button variant="secondary" size="sm" onClick={requestClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={() => void save()} loading={saving} disabled={saving || (!isNew && !dirty)}>
            {isNew ? (saving ? 'Creating…' : 'Create sequence') : saving ? 'Saving…' : 'Save changes'}
          </Button>
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <div className="max-w-[82.5rem] mx-auto px-4 md:px-6 py-6 grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_25rem] xl:grid-cols-[minmax(0,1fr)_27.5rem] gap-6 items-start">
          {/* The timeline. */}
          <div className="min-w-0">
            {inline('details')}
            <ol
              aria-label="Sequence timeline"
              className={`relative space-y-3 before:absolute before:left-[17px] before:top-6 before:bottom-6 before:w-px before:bg-slate-800 ${
                !wide && panel === 'details' ? 'mt-4' : ''
              }`}
            >
              {/* Who receives it. */}
              <li className="relative pl-12" data-item="audience">
                <TimelineMarker>
                  <UserPlus className="w-4 h-4" />
                </TimelineMarker>
                <button
                  type="button"
                  onClick={() => toggle('audience')}
                  aria-current={shown === 'audience' ? 'step' : undefined}
                  className={timelineCard(shown === 'audience', checked && triggers.length === 0)}
                >
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white">Choose which leads enter this sequence</span>
                    <span className="ml-auto text-2xs font-semibold text-emerald-300 shrink-0">Change</span>
                  </span>
                  <span className="flex flex-wrap gap-1.5 mt-1.5">
                    {joiners.length ? (
                      joiners.map((label) => (
                        <span
                          key={label}
                          className="text-2xs font-semibold text-emerald-200 bg-emerald-950/40 border border-emerald-700/50 rounded-full px-2.5 py-0.5"
                        >
                          {label}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-amber-300">No categories selected. Choose at least one lead category to continue.</span>
                    )}
                  </span>
                </button>
                {clashing.length > 0 && (
                  <div role="alert" className="mt-2 flex items-start gap-2 text-2xs text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                    <AlertTriangle aria-hidden className="w-3.5 h-3.5 shrink-0 mt-px" />
                    <span className="flex-1">
                      “{owners.get(clashing[0])?.name}” already goes to “{situationLabels([clashing[0]])[0]}” and is on. Each lead category can only be assigned to one
                      active sequence at a time.
                    </span>
                    <button type="button" onClick={() => setStatus(offStatus)} className="font-semibold text-amber-200 underline underline-offset-2 cursor-pointer shrink-0">
                      Switch this one off
                    </button>
                  </div>
                )}
                {inline('audience')}
              </li>

              {/* The steps. */}
              {steps.map((step, i) => (
                <li key={step.key} className="relative pl-12" data-item={step.key}>
                  <TimelineStep
                    steps={steps}
                    index={i}
                    at={summary.totals[i] ?? 0}
                    selected={shown === step.key}
                    invalid={invalidSteps.has(step.key)}
                    onSelect={() => toggle(step.key)}
                  />
                  {inline(step.key)}
                </li>
              ))}

              {/* No steps yet: the two actions, right where the first step will go. */}
              {steps.length === 0 && (
                <li className="relative pl-12">
                  <TimelineMarker>
                    <Plus className="w-4 h-4" />
                  </TimelineMarker>
                  <div
                    ref={emptyRef}
                    className={`rounded-xl border border-dashed px-4 py-6 text-center space-y-3 ${
                      checked ? 'border-rose-500/60 bg-rose-500/5' : 'border-slate-700 bg-slate-900/40'
                    }`}
                  >
                    <div>
                      <p className="text-sm font-semibold text-white">Build your follow-up plan</p>
                      <p className="text-xs text-slate-400 mt-0.5">Choose how you’d like to follow up with your leads. Add AI calls, text messages, or both.</p>
                    </div>
                    <div className="flex items-center justify-center gap-2 flex-wrap">
                      <Button size="sm" onClick={() => addStep('voice')} icon={<PhoneCall />}>
                        Add AI Call
                      </Button>
                      <Button size="sm" onClick={() => addStep('sms')} icon={<MessageSquare />}>
                        Add Text Message
                      </Button>
                    </div>
                    <p className="text-2xs text-slate-500">You can add multiple actions and rearrange them anytime.</p>
                  </div>
                </li>
              )}

              {/* Add a step: one button, then the two supported actions. */}
              {steps.length > 0 && (
                <li className="relative pl-12">
                  <span aria-hidden className="absolute left-[11px] top-2 z-10 w-3.5 h-3.5 rounded-full bg-slate-900 border border-dashed border-slate-600" />
                  <div ref={addRef} className="relative inline-flex items-center">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setAddOpen((o) => !o)}
                      disabled={full}
                      icon={<Plus />}
                      aria-haspopup="menu"
                      aria-expanded={addOpen}
                    >
                      Add step
                    </Button>
                    {full && <span className="ml-2 text-2xs text-slate-500">{STEP_RULES.maxSteps} steps at most.</span>}
                    {addOpen && (
                      <div
                        role="menu"
                        aria-label="Add a step"
                        className="absolute z-30 top-full mt-1.5 left-0 w-64 py-1.5 bg-slate-900 border border-slate-700/80 rounded-xl shadow-2xl shadow-black/40"
                      >
                        {(
                          [
                            ['voice', 'AI call', 'Your AI Call Agent calls them', PhoneCall, 'text-emerald-400'],
                            ['sms', 'Text message', 'A text from your number', MessageSquare, 'text-cyan-400'],
                          ] as const
                        ).map(([channel, label, hint, Icon, tone]) => (
                          <button
                            key={channel}
                            type="button"
                            role="menuitem"
                            onClick={() => addStep(channel)}
                            className="w-full text-left flex items-start gap-2.5 px-3 py-2 hover:bg-slate-800 focus:bg-slate-800 focus:outline-none cursor-pointer"
                          >
                            <Icon className={`w-4 h-4 mt-0.5 ${tone}`} />
                            <span>
                              <span className="block text-xs font-semibold text-slate-100">{label}</span>
                              <span className="block text-2xs text-slate-400">{hint}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {clash && (
                    <p className="flex items-start gap-2 mt-3 text-2xs text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                      <AlertTriangle aria-hidden className="w-3.5 h-3.5 shrink-0 mt-px" />
                      <span>{clash}</span>
                    </p>
                  )}
                </li>
              )}

              {/* The end. */}
              <li className="relative pl-12" data-item="end">
                <TimelineMarker>
                  <Flag className="w-4 h-4" />
                </TimelineMarker>
                <button
                  type="button"
                  onClick={() => toggle('end')}
                  aria-current={shown === 'end' ? 'step' : undefined}
                  className={timelineCard(shown === 'end', !closeOutValid)}
                >
                  <span className="flex items-center gap-2">
                    <span className="text-sm font-semibold text-white">Set what happens if there’s no response</span>
                    {/* "Change", as on the card above, so it reads as something to click. */}
                    <span className="ml-auto flex items-center gap-3 text-2xs font-semibold shrink-0">
                      {steps.length > 0 && <span className="text-slate-400">After {dayLabel(summary.span)}</span>}
                      <span className="text-emerald-300">Change</span>
                    </span>
                  </span>
                  <span className="block text-xs text-slate-400 mt-1">{closeOutSentence(closeOutHours, closeOutUnresponsive)}</span>
                </button>
                {inline('end')}
              </li>
            </ol>
          </div>

          {/* The side panel: the settings of what is picked, beside the timeline. */}
          {wide && (
            <aside aria-label="Settings" className={`${card} p-5 min-w-0 sticky top-0 max-h-[calc(100dvh-8.5rem)] overflow-y-auto custom-scrollbar`}>
              {panelFor(shown)}
            </aside>
          )}
        </div>
      </main>

      {previewOpen && (
        <PreviewDrawer title={name.trim() || 'Untitled sequence'} unsaved={!isNew && dirty} summary={planSummary(steps)} onClose={() => setPreviewOpen(false)}>
          <SequencePreview
            joiners={joiners}
            steps={steps}
            totals={summary.totals}
            closeOutHours={closeOutHours}
            closeOutUnresponsive={closeOutUnresponsive}
            details={details}
            voicemail={voicemail}
            rules={rules}
          />
        </PreviewDrawer>
      )}
    </div>,
    document.body,
  );
};

/** The whole sequence read back, over the editor: what a lead would get, including the changes not saved yet. */
const PreviewDrawer: React.FC<{ title: string; unsaved: boolean; summary: string; onClose: () => void; children: React.ReactNode }> = ({
  title,
  unsaved,
  summary,
  onClose,
  children,
}) => {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => closeRef.current?.focus(), []);
  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div className="absolute inset-0 bg-scrim backdrop-blur-[2px] animate-fade-in" onClick={onClose} aria-hidden />
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="sequence-preview-title"
        className="relative w-full max-w-xl h-full bg-slate-950 border-l border-slate-800 shadow-2xl flex flex-col animate-slide-in-right"
      >
        <div className="shrink-0 px-5 py-4 border-b border-slate-800 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold uppercase tracking-wider text-slate-500">Preview</p>
            <h2 id="sequence-preview-title" className="text-base font-bold text-white truncate">
              {title}
            </h2>
            <p className="text-2xs text-slate-400 mt-1">
              {summary}
              {unsaved && <span className="text-amber-300"> · includes unsaved changes</span>}
            </p>
          </div>
          <IconButton ref={closeRef} onClick={onClose} aria-label="Close preview" icon={<X />} />
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-5">{children}</div>
      </aside>
    </div>
  );
};
