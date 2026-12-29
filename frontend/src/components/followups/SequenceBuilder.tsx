import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'react-toastify';
import { AlertTriangle, ArrowLeft, Pencil } from 'lucide-react';
import { messageFor } from '../../lib/api';
import { confirmToast } from '../../lib/toast';
import {
  CLOSE_OUT_HOURS,
  ENROLL_TRIGGERS,
  TRIGGER_LABELS,
  createSequence,
  getSenderReadiness,
  matchingLeads,
  readinessNotice,
  replaceSteps,
  liveSaveMessage,
  type Rescheduled,
  sequencePhase,
  startMatchingLeads,
  updateSequence,
  type EnrollTrigger,
  type MatchingLeads,
  type Sequence,
  type SequenceStatus,
  type StepDraft,
} from '../../utils/sequencesApi';
import { dailyLimitClash, type StepChannel } from '../../utils/journey';
import { getStrategy, type Guardrails } from '../../utils/strategiesApi';
import { getBusinessDetails, type BusinessDetailsView } from '../../utils/smsConversationApi';
import { useVoicemailStatus } from '../../utils/voicemailApi';
import { STEP_RULES } from '../../utils/sequenceSteps';
import {
  CLOSE_OUT_CHOICES,
  STOP_RULES,
  TEXT_BACK_NOTE,
  branchLabel,
  closeOutLabel,
  contactRulesOf,
  firstStepIssue,
  freeName,
  hasMissedText,
  isBranch,
  isEmptyStep,
  launchLine,
  missedTextFor,
  newStep,
  orderSteps,
  patchStep,
  removeStep,
  sendingWindowLine,
  setDay,
  situationLabels,
  situationOwners,
  stepIssue,
  stepTimes,
  stepsFromPreset,
  stepsFromSequence,
  stepsLine,
  toPayload,
  type EditorStep,
} from '../../utils/sequenceEditor';
import { Button, IconButton } from '../common/Button';
import { Select } from '../common/Select';
import { StartScreen, type NewSequenceStart } from './StartScreen';
import { StepCard, badgeClass } from './StepCard';
import { LaunchDialog } from './LaunchDialog';

/**
 * Create or change a follow-up sequence, full screen, in three pages at most:
 *
 *   1. Start (a new sequence only): start from scratch, or from a playbook.
 *   2. The builder, one page with three numbered sections: who gets it, the steps on a day
 *      timeline (each opens in place to edit), and what happens if they never reply.
 *   3. The launch dialog.
 *
 * A sequence that is not live (a draft, or one paused after it ran) saves itself as it is edited
 * ("Draft · saved"): a new one is created on the server at the first change. A live one waits for
 * "Save changes", so a half-typed text never reaches a lead. Launch is the one primary button
 * before it is live, and says what is missing while it can't be pressed.
 *
 * Nothing about how a sequence runs is decided here: the step shape, the condition rule and the
 * checks are the server's (sequenceEditor.ts, sequenceSteps.ts).
 *
 * It covers the whole screen because the app's router has no blocker: leaving by the sidebar
 * would lose changes without a question.
 */

interface Props {
  /** Null makes a new sequence (the start page first); a sequence edits it. */
  sequence: Sequence | null;
  /** Every sequence of the office: a category another live one holds shows the clash. */
  sequences: Sequence[];
  onClose: () => void;
  /** Something was saved: the list behind refreshes. */
  onSaved: () => void;
}

export const SequenceBuilder: React.FC<Props> = ({ sequence, sequences, onClose, onSaved }) => {
  const [start, setStart] = useState<{ choice: NewSequenceStart; n: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // The page behind does not scroll, and the keyboard starts here.
  useEffect(() => {
    rootRef.current?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, []);

  const onStartPage = sequence === null && start === null;
  useEffect(() => {
    if (!onStartPage) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onStartPage, onClose]);

  return createPortal(
    <div
      ref={rootRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={sequence ? `Edit ${sequence.name}` : 'New follow-up sequence'}
      className="fixed inset-0 z-50 bg-slate-950 flex flex-col text-slate-100 outline-none"
    >
      {onStartPage ? (
        <>
          <TopBar onBack={onClose}>
            <span className="text-base font-bold text-white">New sequence</span>
          </TopBar>
          <main className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
            <StartScreen onStart={(choice) => setStart((s) => ({ choice, n: (s?.n ?? 0) + 1 }))} />
          </main>
        </>
      ) : (
        <Builder
          key={start ? `new-${start.n}` : sequence?.id}
          sequence={sequence}
          start={start?.choice}
          sequences={sequences}
          onBackToStart={() => setStart(null)}
          onClose={onClose}
          onSaved={onSaved}
        />
      )}
    </div>,
    document.body,
  );
};

/** The bar across the top: back, where you are, and the page's own controls. */
const TopBar: React.FC<{ onBack: () => void; children: React.ReactNode; right?: React.ReactNode }> = ({ onBack, children, right }) => (
  <header className="shrink-0 border-b border-slate-800 bg-slate-900">
    <div className="flex items-center gap-3 px-3 md:px-6 py-2.5 min-h-16">
      <IconButton variant="ghost" onClick={onBack} aria-label="Back" title="Back" icon={<ArrowLeft />} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-slate-500">Follow-up sequences</p>
        <div className="flex items-center gap-2.5 min-w-0">{children}</div>
      </div>
      {right}
    </div>
  </header>
);

const Num: React.FC<{ n: number }> = ({ n }) => (
  <span aria-hidden className="inline-flex w-6 h-6 items-center justify-center rounded-full bg-slate-100 text-slate-950 text-xs font-bold shrink-0">
    {n}
  </span>
);

const section = 'rounded-2xl border border-slate-800 bg-slate-900/90 px-4 md:px-5.5 py-5';
const selectClass = 'max-w-full min-w-0 bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-8 h-9 text-sm text-white focus:outline-none focus:border-emerald-600';

/** The details the server keeps apart from the steps, as one comparable string. */
const detailsKey = (d: { name: string; triggers: EnrollTrigger[]; closeOutHours: number; closeOutUnresponsive: boolean }) =>
  JSON.stringify({ n: d.name.trim(), t: [...d.triggers].sort(), co: d.closeOutHours, cu: d.closeOutUnresponsive });
/** The steps as they would be saved, without the ids the server hands out (they change nothing). */
const stepsKey = (steps: EditorStep[]) => JSON.stringify(toPayload(steps).map(({ id: _id, ...rest }) => rest));

const UNTITLED = 'Untitled sequence';

const Builder: React.FC<{
  sequence: Sequence | null;
  start?: NewSequenceStart;
  sequences: Sequence[];
  onBackToStart: () => void;
  onClose: () => void;
  onSaved: () => void;
}> = ({ sequence, start, sequences, onBackToStart, onClose, onSaved }) => {
  const isNew = sequence === null;

  // ---------------------------------------------------------------- state
  const [initial] = useState(() => {
    if (sequence) {
      return {
        name: sequence.name,
        triggers: sequence.enrollTriggers,
        steps: stepsFromSequence(sequence),
        closeOutHours: sequence.closeOutHours,
        closeOutUnresponsive: sequence.closeOutUnresponsive,
      };
    }
    const taken = sequences.filter((s) => s.status !== 'archived').map((s) => s.name);
    const playbook = start?.kind === 'playbook' ? start.preset : null;
    return {
      name: freeName(playbook?.name ?? UNTITLED, taken),
      triggers: playbook ? [...playbook.triggers] : ([] as EnrollTrigger[]),
      steps: playbook ? stepsFromPreset(playbook) : ([] as EditorStep[]),
      closeOutHours: CLOSE_OUT_HOURS.default as number,
      closeOutUnresponsive: true,
    };
  });
  const [name, setName] = useState(initial.name);
  const [editingName, setEditingName] = useState(false);
  const [triggers, setTriggers] = useState<EnrollTrigger[]>(initial.triggers);
  /** "Move it here": categories to take from the live sequence that holds them, when this one launches or saves. */
  const [take, setTake] = useState<EnrollTrigger[]>([]);
  const [steps, setSteps] = useState<EditorStep[]>(initial.steps);
  const [closeOutHours, setCloseOutHours] = useState(initial.closeOutHours);
  const [closeOutUnresponsive, setCloseOutUnresponsive] = useState(initial.closeOutUnresponsive);
  const [status, setStatus] = useState<SequenceStatus>(sequence?.status ?? 'inactive');
  const [serverId, setServerId] = useState<string | null>(sequence?.id ?? null);

  const [savedDetails, setSavedDetails] = useState(() => detailsKey(initial));
  const [savedSteps, setSavedSteps] = useState(() => stepsKey(initial.steps));
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'error'>('idle');
  const [saveError, setSaveError] = useState<string | null>(null);

  const [open, setOpen] = useState<string | null>(null);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [checked, setChecked] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [launchOpen, setLaunchOpen] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [matching, setMatching] = useState<MatchingLeads | null>(null);
  const [guardrails, setGuardrails] = useState<Guardrails | null>(null);
  const [details, setDetails] = useState<BusinessDetailsView | null>(null);
  const [launchNotice, setLaunchNotice] = useState<string | null>(null);
  const voicemail = useVoicemailStatus();

  const addRef = useRef<HTMLDivElement>(null);
  const whoRef = useRef<HTMLElement>(null);
  const stepsRef = useRef<HTMLElement>(null);

  useEffect(() => {
    // Whether texts and calls can go out at all, said in the launch dialog before anyone starts.
    getSenderReadiness()
      .then((r) => setLaunchNotice(readinessNotice(r)?.text ?? null))
      .catch(() => undefined);
    // The contact rules (sending window, daily-limit warning) and the brokerage name, for the previews.
    getStrategy()
      .then((s) => setGuardrails(s.guardrails ?? {}))
      .catch(() => undefined);
    getBusinessDetails()
      .then(setDetails)
      .catch(() => undefined);
  }, []);
  const rules = useMemo(() => contactRulesOf(guardrails), [guardrails]);
  const brokerage = details?.brokerage || 'Your brokerage';

  // ------------------------------------------------------- derived values
  const everRan = sequence ? sequencePhase(sequence) !== 'draft' : false;
  const live = status === 'active';
  const phaseWord = live ? 'Live' : everRan ? 'Paused' : 'Draft';

  const ordered = useMemo(() => orderSteps(steps), [steps]);
  const times = useMemo(() => stepTimes(steps), [steps]);
  const issue = useMemo(() => firstStepIssue(steps), [steps]);
  const owners = useMemo(() => situationOwners(sequences, serverId), [sequences, serverId]);
  const clashing = triggers.filter((t) => owners.has(t));
  const unresolved = clashing.filter((t) => !take.includes(t));
  const label = (t: EnrollTrigger) => TRIGGER_LABELS[t] ?? t;

  const curDetails = detailsKey({ name, triggers, closeOutHours, closeOutUnresponsive });
  const curSteps = useMemo(() => stepsKey(steps), [steps]);
  const dirty = curDetails !== savedDetails || curSteps !== savedSteps;

  /** Saving is possible: every step is fine, and a live sequence keeps a step and no clash (the server refuses those). */
  const savable = !issue && (!live || (steps.length > 0 && unresolved.length === 0));

  /** Why Launch (before live) or Save changes (live) can't be pressed, and where to go to fix it. */
  const block: { text: string; fix: () => void } | null = (() => {
    const verb = live ? 'save' : 'launch';
    if (!live && triggers.length === 0) return { text: `Pick who gets it to ${verb}`, fix: () => whoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) };
    if (steps.length === 0) return { text: `Add a step to ${verb}`, fix: () => stepsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) };
    if (issue) return { text: issue.number ? `Fix step ${issue.number} to ${verb}` : issue.message, fix: () => issue.key && openStep(issue.key, true) };
    if (unresolved.length) return { text: `${label(unresolved[0])} is in another live sequence`, fix: () => whoRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) };
    return null;
  })();

  // ------------------------------------------------------------- saving
  // The save reads the latest state through this ref: saves run one after another, each with what is on screen then.
  const latest = useRef({ name, triggers, steps, closeOutHours, closeOutUnresponsive, take, owners, live, savable });
  latest.current = { name, triggers, steps, closeOutHours, closeOutUnresponsive, take, owners, live, savable };
  const saved = useRef({ details: savedDetails, steps: savedSteps });
  const idRef = useRef<string | null>(serverId);
  const errorRef = useRef<string | null>(null);
  /** From the last steps save: leads already in the live sequence that moved to the new days (for the save message). */
  const rescheduledRef = useRef<Rescheduled | null>(null);
  const chain = useRef<Promise<boolean>>(Promise.resolve(true));

  /** Gives the steps the ids the server handed out, by their place in what was sent. */
  const assignIds = (keys: string[], fromServer: StepDraft[]) =>
    setSteps((prev) =>
      prev.map((s) => {
        const id = fromServer[keys.indexOf(s.key)]?.id;
        return id && s.id !== id ? { ...s, id } : s;
      }),
    );

  const doSave = async (force: boolean): Promise<boolean> => {
    const st = latest.current;
    const d = detailsKey(st);
    const s = stepsKey(st.steps);
    const needDetails = d !== saved.current.details;
    const needSteps = s !== saved.current.steps;
    if (!needDetails && !needSteps && (idRef.current || !force)) return true;
    if (!st.savable) return false;
    setSaveState('saving');
    const keys = orderSteps(st.steps).map((x) => x.key);
    const payload = toPayload(st.steps);
    const body = { name: st.name.trim(), enrollTriggers: st.triggers, closeOutHours: st.closeOutHours, closeOutUnresponsive: st.closeOutUnresponsive };
    try {
      if (!idRef.current) {
        const created = await createSequence({ ...body, status: 'inactive', steps: payload });
        idRef.current = created.id;
        setServerId(created.id);
        assignIds(keys, created.steps);
      } else {
        if (needDetails) {
          const takeNow = st.live ? st.take.filter((t) => st.triggers.includes(t) && st.owners.has(t)) : [];
          await updateSequence(idRef.current, { ...body, ...(takeNow.length ? { takeTriggers: takeNow } : {}) });
          // Saved even if the steps fail next: only the steps are then still to save.
          saved.current = { ...saved.current, details: d };
          setSavedDetails(d);
        }
        if (needSteps) {
          const out = await replaceSteps(idRef.current, payload);
          rescheduledRef.current = out.rescheduled ?? null;
          assignIds(keys, out.steps);
        }
      }
      saved.current = { details: d, steps: s };
      setSavedDetails(d);
      setSavedSteps(s);
      setSaveState('idle');
      setSaveError(null);
      errorRef.current = null;
      return true;
    } catch (e) {
      errorRef.current = messageFor(e);
      setSaveError(errorRef.current);
      setSaveState('error');
      return false;
    }
  };
  /** Saves now, after any save still running. `force` creates a new sequence even with nothing changed. */
  const save = (force = false) => (chain.current = chain.current.then(() => doSave(force)));

  // Not live: it saves itself a moment after each change.
  useEffect(() => {
    if (live || !dirty || !savable) return;
    const t = setTimeout(() => void save(), 700);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [curDetails, curSteps, live, savable]);

  // Leads in each category now, and in the ones picked (each once).
  const triggersKey = [...triggers].sort().join(',');
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      matchingLeads(triggers, serverId)
        .then((m) => alive && setMatching(m))
        .catch(() => alive && setMatching(null));
    }, 250);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [triggersKey, serverId]);

  // ------------------------------------------------------- leaving
  const finish = () => {
    if (idRef.current) onSaved();
    onClose();
  };

  const leave = async () => {
    await chain.current;
    const st = latest.current;
    const stillDirty = detailsKey(st) !== saved.current.details || stepsKey(st.steps) !== saved.current.steps;
    if (st.live) {
      if (stillDirty && !(await confirmToast('Discard your changes? The live sequence keeps what was saved.', 'Discard'))) return;
      return finish();
    }
    // A new sequence nobody changed was never saved: back to choosing how to start.
    if (isNew && !idRef.current && !stillDirty) return onBackToStart();
    if (stillDirty) {
      const ok = st.savable && (await save());
      if (!ok) {
        const why = errorRef.current ?? firstStepIssue(st.steps)?.message;
        if (!(await confirmToast(`Your last changes aren’t saved${why ? `: ${why.replace(/[.\s]+$/, '')}` : ''}. Leave anyway?`, 'Leave'))) return;
      }
    }
    finish();
  };

  // Escape closes what is on top first: the add menu, the open step, then the page.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || launchOpen) return;
      if (addOpen) setAddOpen(false);
      else if (open) closeStep(open);
      else void leave();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Closing the tab or reloading with unsaved changes asks the browser's own question.
  useEffect(() => {
    if (!dirty) return;
    const onUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [dirty]);

  // The add menu closes on a click anywhere else.
  useEffect(() => {
    if (!addOpen) return;
    const onPointer = (e: MouseEvent) => {
      if (!addRef.current?.contains(e.target as Node)) setAddOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [addOpen]);

  // ------------------------------------------------------------ editing
  const markTouched = (key: string) => setTouched((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
  const closeStep = (key: string) => {
    markTouched(key);
    setOpen((o) => (o === key ? null : o));
  };
  const openStep = (key: string, check = false) => {
    if (open && open !== key) markTouched(open);
    if (check) markTouched(key);
    setOpen(key);
    requestAnimationFrame(() => document.getElementById(`step-${key}-card`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
  };
  const toggleStep = (key: string) => (open === key ? closeStep(key) : openStep(key));

  const addStep = (channel: StepChannel) => {
    setAddOpen(false);
    const step = newStep(channel, steps);
    setSteps((prev) => [...prev, step]);
    openStep(step.key);
  };

  const addMissed = (callKey: string) => {
    const call = steps.find((s) => s.key === callKey);
    if (!call || hasMissedText(steps, callKey) || steps.length >= STEP_RULES.maxSteps) return;
    const text = missedTextFor(call);
    setSteps((prev) => [...prev, text]);
    openStep(text.key);
  };

  const deleteStep = async (key: string) => {
    const target = steps.find((s) => s.key === key);
    if (!target) return;
    const withText = steps.some((s) => s.missed && s.parentKey === key);
    if (withText || !isEmptyStep(target)) {
      const question = withText
        ? 'Delete this AI call and the text sent if they don’t pick up?'
        : `Delete this ${target.actionType === 'sms' ? 'text message' : 'AI call'}?`;
      if (!(await confirmToast(question, 'Delete'))) return;
    }
    setSteps((prev) => removeStep(prev, key));
    setOpen(null);
  };

  const toggleTrigger = (t: EnrollTrigger) => {
    const on = triggers.includes(t);
    setTriggers((prev) => (on ? prev.filter((x) => x !== t) : [...prev, t]));
    if (on) setTake((prev) => prev.filter((x) => x !== t));
  };

  const commitName = (value: string) => {
    const next = value.trim() || UNTITLED;
    setEditingName(false);
    // Two sequences with one name cannot be told apart in the list or on a lead. The server checks again.
    const clash = sequences.find((s) => s.status !== 'archived' && s.id !== idRef.current && s.name.trim().toLowerCase() === next.toLowerCase());
    if (clash) {
      toast.error(`You already have a sequence named “${clash.name}”. The name stays “${name}”. Give this one a different name.`, { toastId: 'sequence-name-taken' });
      return;
    }
    setName(next);
  };

  // ------------------------------------------------------------ launching
  // The leads the launch dialog lists: the ones in the categories picked on screen, as they are saved at launch.
  const loadMatchingLeads = useCallback(async () => (await matchingLeads(triggers, idRef.current ?? serverId, true)).leads ?? [], [triggersKey, serverId]); // eslint-disable-line react-hooks/exhaustive-deps
  const launch = async (includeToday: boolean, onlyLeadIds?: string[]) => {
    setLaunching(true);
    try {
      if (!(await save(true)) || !idRef.current) {
        toast.error(errorRef.current ?? issue?.message ?? 'The sequence could not be saved.');
        return;
      }
      const id = idRef.current;
      const takeNow = take.filter((t) => triggers.includes(t) && owners.has(t));
      await updateSequence(id, { status: 'active', ...(takeNow.length ? { takeTriggers: takeNow } : {}) });
      setStatus('active');
      let note = 'New leads will start automatically.';
      if (includeToday) {
        try {
          const { enrolled } = await startMatchingLeads(id, onlyLeadIds);
          note = enrolled ? `${enrolled} ${enrolled === 1 ? 'lead starts' : 'leads start'} today.` : 'No lead matched today; new leads will start automatically.';
        } catch (e) {
          toast.error(`It’s live, but today’s leads couldn’t be started. ${messageFor(e)}`);
        }
      }
      toast.success(`Live. ${note}`);
      setLaunchOpen(false);
      onSaved();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setLaunching(false);
    }
  };

  const saveLive = async () => {
    setChecked(true);
    if (block) return block.fix();
    rescheduledRef.current = null;
    if (await save()) {
      toast.success(liveSaveMessage(rescheduledRef.current));
      onSaved();
    } else {
      toast.error(errorRef.current ?? 'Your changes could not be saved.');
    }
  };

  // ----------------------------------------------------------------- page
  const pill = live ? (
    <span className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 shrink-0">
      <span aria-hidden className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
      Live
    </span>
  ) : (
    <span
      title={saveState === 'error' ? (saveError ?? undefined) : dirty && !savable ? issue?.message : undefined}
      className={`inline-flex items-center text-xs font-semibold px-2.5 py-0.5 rounded-full shrink-0 ${
        saveState === 'error' ? 'bg-rose-500/15 text-rose-300' : dirty && !savable ? 'bg-amber-500/15 text-amber-300' : 'bg-slate-800 text-slate-400'
      }`}
    >
      {phaseWord} ·{' '}
      {saveState === 'error' ? 'not saved' : dirty && !savable ? 'not saved yet' : saveState === 'saving' || dirty ? 'saving…' : 'saved'}
    </span>
  );

  const right = (
    <div className="flex items-center gap-3 shrink-0">
      {live && dirty && !block && <span className="hidden sm:block text-xs text-amber-300">Unsaved changes</span>}
      {block && (live ? dirty : true) && (
        <button type="button" onClick={block.fix} className="hidden sm:block text-xs text-amber-300 hover:text-amber-200 cursor-pointer text-right">
          {block.text}
        </button>
      )}
      {live ? (
        dirty ? (
          <Button onClick={() => void saveLive()} loading={saveState === 'saving'} disabled={!!block} title={block?.text}>
            Save changes
          </Button>
        ) : (
          <Button disabled>Launched</Button>
        )
      ) : (
        <Button
          onClick={() => {
            setChecked(true);
            setLaunchOpen(true);
          }}
          disabled={!!block}
          title={block?.text}
        >
          Launch
        </Button>
      )}
    </div>
  );

  const shownTriggers = ENROLL_TRIGGERS.filter((t) => !t.legacy || triggers.includes(t.value));
  const clash = useMemo(
    () => dailyLimitClash(ordered.map((s, i) => ({ channel: s.actionType, at: times[i] ?? 0 })), rules.limits, 0),
    [ordered, times, rules.limits],
  );
  const full = steps.length >= STEP_RULES.maxSteps;
  const closeOutOptions = CLOSE_OUT_CHOICES.includes(closeOutHours) ? CLOSE_OUT_CHOICES : [...CLOSE_OUT_CHOICES, closeOutHours].sort((a, b) => a - b);
  const matchTotal = matching ? matching.total : null;

  return (
    <>
      <TopBar onBack={() => void leave()} right={right}>
        {editingName ? (
          <input
            autoFocus
            defaultValue={name}
            maxLength={100}
            aria-label="Sequence name"
            onFocus={(e) => e.currentTarget.select()}
            onBlur={(e) => commitName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') {
                e.preventDefault();
                setEditingName(false);
              }
            }}
            className="w-full max-w-xs h-8.5 px-2.5 rounded-lg bg-slate-950 border border-emerald-600 ring-3 ring-emerald-500/15 text-base font-bold text-white focus:outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => setEditingName(true)}
            aria-label={`Rename sequence: ${name}`}
            title="Rename"
            className="group min-w-0 inline-flex items-center gap-1.5 text-left rounded-md cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50"
          >
            <span className="text-base font-bold text-white truncate">{name}</span>
            <Pencil aria-hidden className="w-3.5 h-3.5 text-slate-500 group-hover:text-emerald-300 shrink-0" />
          </button>
        )}
        {pill}
      </TopBar>
      {block && (live ? dirty : true) && (
        <button type="button" onClick={block.fix} className="sm:hidden px-4 py-2 text-left text-xs text-amber-300 bg-slate-900 border-b border-slate-800 cursor-pointer">
          {block.text}
        </button>
      )}

      <main className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        <div className="max-w-[54rem] mx-auto px-4 md:px-7 pt-7 pb-28 space-y-5">
          {/* 1. Who gets it */}
          <section ref={whoRef} aria-labelledby="who-gets-it" className={section}>
            <div className="flex items-baseline gap-2.5 mb-3.5">
              <Num n={1} />
              <h2 id="who-gets-it" className="text-base font-bold text-white">
                Who gets it
              </h2>
              <span className="ml-auto text-sm text-slate-400" aria-live="polite">
                <strong className="font-bold text-white">{matchTotal ?? '–'}</strong> {matchTotal === 1 ? 'lead matches' : 'leads match'} now
              </span>
            </div>
            <div className="flex flex-wrap gap-2" role="group" aria-label="Who gets it">
              {shownTriggers.map((t) => {
                const on = triggers.includes(t.value);
                const count = matching?.byTrigger[t.value];
                return (
                  <button
                    key={t.value}
                    type="button"
                    aria-pressed={on}
                    title={t.hint}
                    onClick={() => toggleTrigger(t.value)}
                    className={`inline-flex items-center gap-1.5 h-9.5 px-3.5 rounded-full border text-sm cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/50 ${
                      on ? 'bg-emerald-600 border-emerald-600 text-on-accent' : 'bg-slate-900 border-slate-700 text-slate-200 hover:border-slate-500'
                    }`}
                  >
                    {on && <span aria-hidden>✓</span>}
                    {t.label}
                    {count !== undefined && <small className={`text-xs ${on ? 'opacity-80' : 'text-slate-500'}`}>{count}</small>}
                  </button>
                );
              })}
            </div>
            {checked && triggers.length === 0 && !live && <p className="mt-3 text-xs text-rose-300">Pick at least one category: these leads join it by themselves.</p>}
            {clashing.map((t) => {
              const owner = owners.get(t)!;
              const moving = take.includes(t);
              return (
                <div key={t} className="mt-3 flex flex-wrap items-start gap-2 text-xs text-amber-200 bg-amber-500/5 border border-amber-500/25 rounded-lg px-3 py-2">
                  <AlertTriangle aria-hidden className="w-3.5 h-3.5 mt-px shrink-0 text-amber-300" />
                  <span className="flex-1 min-w-48">
                    {moving
                      ? `${label(t)} moves here from “${owner.name}” when you ${live ? 'save' : 'launch'}.`
                      : `“${owner.name}” is live and already gets ${label(t)} leads. A lead can be in only one live sequence.`}
                  </span>
                  {moving ? (
                    <button type="button" onClick={() => toggleTrigger(t)} className="font-semibold text-amber-100 underline underline-offset-2 cursor-pointer">
                      Keep it there
                    </button>
                  ) : (
                    <button type="button" onClick={() => setTake((prev) => [...prev, t])} className="font-semibold text-amber-100 underline underline-offset-2 cursor-pointer">
                      Move it here
                    </button>
                  )}
                </div>
              );
            })}
          </section>

          {/* 2. Follow-up steps */}
          <section ref={stepsRef} aria-labelledby="follow-up-steps" className={section}>
            <div className="flex items-baseline gap-2.5 mb-3.5">
              <Num n={2} />
              <h2 id="follow-up-steps" className="text-base font-bold text-white">
                Follow-up steps
              </h2>
              <span className="ml-auto text-sm text-slate-400">{stepsLine(steps)}</span>
            </div>

            {ordered.length === 0 ? (
              <div className={`rounded-xl border-[1.5px] border-dashed px-5 py-6 text-center ${checked ? 'border-rose-500/60' : 'border-slate-700'}`}>
                <p className="text-sm font-semibold text-white">No steps yet</p>
                <p className="text-sm text-slate-400 mt-1">Most agents start with an AI call on Day 0.</p>
                <div className="flex flex-wrap justify-center gap-2.5 mt-3.5">
                  <Button onClick={() => addStep('voice')}>+ AI call</Button>
                  <Button variant="secondary" onClick={() => addStep('sms')}>
                    + Text message
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <ol aria-label="Follow-up steps">
                  {ordered.map((s, i) => {
                    const showDay = i === 0 || ordered[i - 1].day !== s.day;
                    const branch = isBranch(ordered, i);
                    const card = (
                      <StepCard
                        step={s}
                        number={i + 1}
                        prev={ordered[i - 1]}
                        open={open === s.key}
                        problem={checked || touched.has(s.key) || open === s.key ? stepIssueShown(ordered, i, touched.has(s.key) || checked) : null}
                        brokerage={brokerage}
                        voicemail={voicemail}
                        canAddMissed={s.actionType === 'voice' && !hasMissedText(steps, s.key) && !full}
                        onToggle={() => toggleStep(s.key)}
                        onChange={(patch) => setSteps((prev) => patchStep(prev, s.key, patch))}
                        onDay={(day) => setSteps((prev) => setDay(prev, s.key, day))}
                        onAddMissed={() => addMissed(s.key)}
                        onDelete={() => void deleteStep(s.key)}
                        onDone={() => closeStep(s.key)}
                      />
                    );
                    return (
                      <li key={s.key} className="grid grid-cols-[3.5rem_minmax(0,1fr)] sm:grid-cols-[4rem_minmax(0,1fr)] gap-3 mb-2.5">
                        <div className="pt-3.5 text-sm font-bold text-white">{showDay ? `Day ${s.day}` : ''}</div>
                        {branch ? (
                          <div className="min-w-0 ml-3 sm:ml-7 pl-3.5 border-l-2 border-dashed border-slate-700">
                            <span className="inline-block mb-1.5 text-xs font-semibold px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300">{branchLabel(ordered, i)}</span>
                            {card}
                          </div>
                        ) : (
                          <div className="min-w-0">{card}</div>
                        )}
                      </li>
                    );
                  })}
                </ol>

                <div ref={addRef} className="relative ml-[4.25rem] sm:ml-[4.75rem]">
                  <Button variant="secondary" size="sm" onClick={() => setAddOpen((o) => !o)} disabled={full} aria-haspopup="menu" aria-expanded={addOpen}>
                    + Add step
                  </Button>
                  {full && <span className="ml-2 text-xs text-slate-500">{STEP_RULES.maxSteps} steps at most.</span>}
                  {addOpen && (
                    <div role="menu" aria-label="Add a step" className="absolute z-30 top-full left-0 mt-1.5 min-w-52 p-1.5 rounded-xl bg-slate-900 border border-slate-800 shadow-2xl shadow-black/30">
                      {(
                        [
                          ['voice', 'AI call'],
                          ['sms', 'Text message'],
                        ] as const
                      ).map(([channel, text]) => (
                        <button
                          key={channel}
                          type="button"
                          role="menuitem"
                          onClick={() => addStep(channel)}
                          className="w-full flex items-center gap-2.5 h-10 px-2.5 rounded-lg text-left text-sm text-slate-200 cursor-pointer hover:bg-slate-800 focus:bg-slate-800 focus:outline-none"
                        >
                          <span aria-hidden className={`inline-flex w-10 h-6.5 items-center justify-center rounded-md text-xs font-bold ${badgeClass(channel)}`}>
                            {channel === 'voice' ? 'Call' : 'Text'}
                          </span>
                          {text}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                {clash && (
                  <p className="flex items-start gap-2 mt-3 text-xs text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
                    <AlertTriangle aria-hidden className="w-3.5 h-3.5 shrink-0 mt-px" />
                    <span>{clash}</span>
                  </p>
                )}
              </>
            )}
          </section>

          {/* 3. If they never reply */}
          <section aria-labelledby="never-reply" className={section}>
            <div className="flex items-baseline gap-2.5 mb-3.5">
              <Num n={3} />
              <h2 id="never-reply" className="text-base font-bold text-white">
                If they never reply
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[0.9375rem] text-slate-200">
              <span>After the last step, wait</span>
              <Select value={String(closeOutHours)} onChange={(e) => setCloseOutHours(Number(e.target.value))} aria-label="Wait after the last step" className={selectClass}>
                {closeOutOptions.map((h) => (
                  <option key={h} value={h}>
                    {closeOutLabel(h)}
                  </option>
                ))}
              </Select>
              <span>then</span>
              <Select
                value={closeOutUnresponsive ? 'unresponsive' : 'keep'}
                onChange={(e) => setCloseOutUnresponsive(e.target.value === 'unresponsive')}
                aria-label="Then"
                className={selectClass}
              >
                <option value="unresponsive">mark them Unresponsive</option>
                <option value="keep">leave them in Follow-up</option>
              </Select>
            </div>
            <div className="mt-3.5 text-sm text-slate-400">
              Stops on its own the moment they:
              <ul className="flex flex-wrap gap-2 mt-1.5">
                {STOP_RULES.map((r) => (
                  <li key={r} className="text-xs text-slate-200 bg-slate-950/70 border border-slate-800/70 rounded-full px-2.5 py-0.5">
                    {r}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-500">{TEXT_BACK_NOTE}</p>
            </div>
            <p className="mt-3 text-sm text-slate-400">{sendingWindowLine(rules)}</p>
          </section>
        </div>
      </main>

      {launchOpen && (
        <LaunchDialog
          name={name}
          audience={situationLabels(triggers).join(' + ')}
          plan={launchLine(steps)}
          matching={matching}
          moves={take.filter((t) => triggers.includes(t) && owners.has(t)).map((t) => `${label(t)} moves here from “${owners.get(t)!.name}”.`)}
          notice={launchNotice}
          launching={launching}
          onCancel={() => setLaunchOpen(false)}
          loadLeads={loadMatchingLeads}
          onLaunch={(includeToday, onlyLeadIds) => void launch(includeToday, onlyLeadIds)}
        />
      )}
    </>
  );
};

/**
 * A step's problem as it should show: an empty new step says nothing until it was closed once (or
 * a launch was tried), but a problem in what was written shows while typing.
 */
function stepIssueShown(ordered: EditorStep[], i: number, strict: boolean): string | null {
  const problem = stepIssue(ordered, i);
  if (!problem || strict) return problem;
  return isEmptyStep(ordered[i]) && ordered[i].actionType === 'sms' ? null : problem;
}
