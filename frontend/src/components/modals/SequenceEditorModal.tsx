import React, { useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { ArrowDown, ArrowUp, FileText, MessageSquare, PhoneCall, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { messageFor } from '../../lib/api';
import {
  CLOSE_OUT_HOURS,
  ENROLL_TRIGGERS,
  createSequence,
  formatDelay,
  replaceSteps,
  updateSequence,
  type ActionType,
  type EnrollTrigger,
  type Sequence,
  type StepDraft,
} from '../../utils/sequencesApi';
import { firstStepProblem, stepProblem } from '../../utils/sequenceSteps';
import { IconButton, Button } from '../common/Button';
import { useConfirmClose } from '../common/SheetModal';

/**
 * Build a follow-up sequence: a name, who joins it automatically, and a short list of steps.
 *
 * Kept deliberately small, the way the simplest CRMs do drips. A step is a text or an AI call
 * and a wait before it ("Day 3"). There are no per-step conditions: a sequence stops on its own
 * when the lead replies, books, talks to the AI on a call, opts out or is taken over, so a text
 * after a call only ever goes when the call was missed. Contact hours and limits are one
 * org-wide setting on AI Settings, not part of a sequence.
 *
 * Saving an edited sequence is two calls (details, then steps); the steps are checked here with
 * the server's rules first so a bad step never leaves the details saved without them.
 */

const DAY = 1440;
const HOUR = 60;

type Unit = 'minutes' | 'hours' | 'days';
const UNIT_MINUTES: Record<Unit, number> = { minutes: 1, hours: HOUR, days: DAY };

/** A step's wait in the largest unit that divides it evenly: 2880 reads "2 days", 90 reads "90 minutes". */
const splitDelay = (minutes: number): { value: number; unit: Unit } => {
  if (minutes > 0 && minutes % DAY === 0) return { value: minutes / DAY, unit: 'days' };
  if (minutes > 0 && minutes % HOUR === 0) return { value: minutes / HOUR, unit: 'hours' };
  return { value: minutes, unit: 'minutes' };
};

/** The situations a sequence can claim. "Hot" is left out: a hot lead goes straight to an agent. */
const SITUATIONS = ENROLL_TRIGGERS.filter((t) => t.value !== 'qualified_hot');

interface Template {
  key: string;
  name: string;
  description: string;
  triggers: EnrollTrigger[];
  steps: StepDraft[];
}

const sms = (delayMinutes: number, messageTemplate: string): StepDraft => ({ actionType: 'sms', delayMinutes, messageTemplate, maxAttempts: 1 });
const call = (delayMinutes: number, voicePrompt: string): StepDraft => ({ actionType: 'voice', delayMinutes, voicePrompt, maxAttempts: 1 });

const TEMPLATES: Template[] = [
  {
    key: 'no-answer',
    name: 'Never reached',
    description: 'A call every few days for leads who never picked up, with a short text when a call is missed.',
    triggers: ['follow_up_no_answer'],
    steps: [
      call(DAY, 'We have not reached them yet. Introduce yourself and ask about their home search.'),
      sms(5, 'Hi {{firstName}}, just tried calling from {{brokerage}}. Reply here whenever suits you.'),
      call(3 * DAY, 'Another try; we still have not reached them. Keep it short.'),
      sms(5, "Hi {{firstName}}, tried you once more. I'll stop reaching out for now. Reply anytime if you want help finding a home."),
    ],
  },
  {
    key: 'not-ready',
    name: 'Not ready yet',
    description: 'Friendly check-ins over a month for leads who talked to us but are months away.',
    triggers: ['follow_up_not_ready', 'qualified_warm'],
    steps: [
      sms(7 * DAY, 'Hi {{firstName}}, great chatting the other day. Anything new on your home search?'),
      sms(14 * DAY, 'Hi {{firstName}}, a few new homes just came on the market. Want me to send some over?'),
      call(9 * DAY, 'They said they were months away. Check whether their timeline has moved and offer a consultation.'),
    ],
  },
  {
    key: 'callback',
    name: 'Call me later',
    description: 'For leads who asked to be called back but did not give a time: a call the next day, then a text if missed.',
    triggers: ['follow_up_callback_requested'],
    steps: [
      call(DAY, 'They asked us to call back later. Mention that, and ask if now suits them.'),
      sms(5, 'Hi {{firstName}}, tried you as promised. When is a good time to talk?'),
    ],
  },
];

const BLANK: Template = {
  key: 'blank',
  name: '',
  description: 'Start with one text and build it yourself.',
  triggers: [],
  steps: [sms(DAY, '')],
};

/** A permanent code for a new sequence, from its name. Never shown: it only has to be unique. */
const codeFor = (name: string) => {
  const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `${/^[A-Z]/.test(base) ? base : `SEQ_${base}`}_${suffix}`.replace(/_+/g, '_').slice(0, 50);
};

const input =
  'w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-600';
const sectionTitle = 'text-xs font-bold text-slate-100';
const sectionHint = 'text-2xs text-slate-400 mt-0.5';

interface Props {
  /** Null creates a new sequence; a sequence edits it. */
  sequence: Sequence | null;
  /** Situations other active sequences already claim, with the claiming sequence's name. */
  claimed: Partial<Record<EnrollTrigger, string>>;
  onClose: () => void;
  onSaved: () => void;
}

/** What an existing step looks like in the editor: only what it shows. */
const draftOf = (s: Sequence['steps'][number]): StepDraft => ({
  actionType: s.actionType,
  delayMinutes: s.delayMinutes,
  messageTemplate: s.messageTemplate ?? '',
  voicePrompt: s.voicePrompt ?? '',
  maxAttempts: 1,
});

export const SequenceEditorModal: React.FC<Props> = ({ sequence, claimed, onClose, onSaved }) => {
  const isNew = sequence === null;
  // A new sequence starts by picking a template (or a blank one); an existing one opens on its form.
  const [picked, setPicked] = useState(!isNew);
  const [name, setName] = useState(sequence?.name ?? '');
  const [active, setActive] = useState(sequence ? sequence.status === 'active' : true);
  const [triggers, setTriggers] = useState<EnrollTrigger[]>(sequence?.enrollTriggers.filter((t) => t !== 'qualified_hot') ?? []);
  const [steps, setSteps] = useState<StepDraft[]>(sequence?.steps.map(draftOf) ?? []);
  const [markUnresponsive, setMarkUnresponsive] = useState(sequence?.closeOutUnresponsive ?? true);
  const [saving, setSaving] = useState(false);
  // Problems show on each step once a save was tried, not on a blank step just added.
  const [checked, setChecked] = useState(false);

  const snapshot = () => JSON.stringify({ name, active, triggers: [...triggers].sort(), steps, markUnresponsive });
  // The state when the form opened, so typing and deleting a character leaves it unchanged.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const initial = useMemo(snapshot, [picked]);
  const dirty = picked && snapshot() !== initial;
  const requestClose = useConfirmClose(dirty, onClose);

  const start = (t: Template) => {
    setName(t.name);
    // A situation another active sequence holds is left for it: saving would be refused otherwise.
    setTriggers(t.triggers.filter((x) => !claimed[x]));
    setSteps(t.steps.map((s) => ({ ...s })));
    setPicked(true);
  };

  const patchStep = (i: number, patch: Partial<StepDraft>) => setSteps((prev) => prev.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: number) =>
    setSteps((prev) => {
      const j = i + by;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  const addStep = (actionType: ActionType) =>
    setSteps((prev) => [...prev, actionType === 'sms' ? sms(prev.length ? 2 * DAY : DAY, '') : call(prev.length ? 2 * DAY : DAY, '')]);
  const toggle = (t: EnrollTrigger) => setTriggers((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  let running = 0;
  const landsOn = steps.map((s) => (running += s.delayMinutes || 0));
  const dayOf = (minutes: number) => Math.floor(minutes / DAY) + 1;
  const totalDays = steps.length ? dayOf(landsOn[landsOn.length - 1]) : 0;

  const save = async () => {
    if (!name.trim()) {
      setChecked(true);
      toast.error('Give the sequence a name.');
      return;
    }
    const problem = firstStepProblem(steps);
    if (problem) {
      setChecked(true);
      toast.error(problem.index >= 0 ? `Step ${problem.index + 1}: ${problem.message}` : problem.message);
      return;
    }
    setSaving(true);
    // Only what a step shows is sent: no conditions, no per-step voicemail (the AI Settings one applies).
    const payloadSteps: StepDraft[] = steps.map((s) => ({
      actionType: s.actionType,
      delayMinutes: s.delayMinutes,
      maxAttempts: 1,
      ...(s.actionType === 'sms' ? { messageTemplate: s.messageTemplate ?? '' } : { voicePrompt: s.voicePrompt ?? '' }),
    }));
    // Switching off keeps an archived sequence archived rather than reviving it as merely paused.
    const status = active ? 'active' : sequence?.status === 'archived' ? 'archived' : 'inactive';
    try {
      if (isNew) {
        await createSequence({
          name: name.trim(),
          code: codeFor(name),
          status,
          enrollTriggers: triggers,
          closeOutHours: CLOSE_OUT_HOURS.default,
          closeOutUnresponsive: markUnresponsive,
          steps: payloadSteps,
        });
      } else {
        await updateSequence(sequence.id, { name: name.trim(), status, enrollTriggers: triggers, closeOutUnresponsive: markUnresponsive });
        try {
          await replaceSteps(sequence.id, payloadSteps);
        } catch (e) {
          onSaved();
          toast.error(`The details were saved, but the steps were not. ${messageFor(e)}`);
          return;
        }
      }
      toast.success(isNew ? 'Sequence created.' : 'Sequence saved.');
      onSaved();
      onClose();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-scrim backdrop-blur-[2px] flex items-center justify-center p-3 md:p-6">
      <div className="bg-slate-950 border border-slate-800 rounded-2xl w-full max-w-3xl shadow-2xl flex flex-col max-h-full">
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-4 px-6 py-4 border-b border-slate-800">
          <div className="min-w-0">
            <h3 className="text-base font-bold text-white truncate">{isNew ? 'New follow-up sequence' : sequence.name}</h3>
            <p className="text-xs text-slate-400 mt-0.5">
              {picked ? 'Texts and AI calls that go out over the days after a lead joins.' : 'Start from a template. You can change everything after.'}
            </p>
          </div>
          <IconButton onClick={requestClose} aria-label="Close" className="shrink-0" icon={<X />} />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto no-scrollbar p-5 md:p-6 space-y-6">
          {!picked ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[...TEMPLATES, BLANK].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => start(t)}
                  className="text-left bg-slate-900/80 border border-slate-800 hover:border-emerald-600/60 rounded-xl p-4 transition-colors cursor-pointer space-y-2"
                >
                  <span className="flex items-center gap-2 text-sm font-bold text-white">
                    {t.key === 'blank' ? <Plus className="w-4 h-4 text-emerald-400" /> : <FileText className="w-4 h-4 text-emerald-400" />}
                    {t.key === 'blank' ? 'Start from scratch' : t.name}
                  </span>
                  <span className="block text-xs text-slate-400 leading-relaxed">{t.description}</span>
                  {t.key !== 'blank' && (
                    <span className="block text-2xs text-slate-500">
                      {t.steps.filter((s) => s.actionType === 'voice').length} calls · {t.steps.filter((s) => s.actionType === 'sms').length} texts
                    </span>
                  )}
                </button>
              ))}
            </div>
          ) : (
            <>
              {/* Name and on/off */}
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <label className="flex-1 block">
                  <span className={sectionTitle}>Name</span>
                  <input
                    className={`${input} mt-1.5 ${checked && !name.trim() ? '!border-rose-500/70' : ''}`}
                    value={name}
                    maxLength={100}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Not ready yet"
                    autoFocus={isNew}
                  />
                </label>
                <button
                  type="button"
                  role="switch"
                  aria-checked={active}
                  onClick={() => setActive((v) => !v)}
                  className="flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-800 bg-slate-900/60 text-xs font-semibold cursor-pointer"
                  title={active ? 'Sending. Switch off to stop sending and stop new leads joining.' : 'Off: sends nothing and takes no new leads.'}
                >
                  <span className={`w-9 h-5 rounded-full relative shrink-0 transition-colors ${active ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent shadow transition-all ${active ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                  <span className={active ? 'text-emerald-300' : 'text-slate-400'}>{active ? 'On' : 'Off'}</span>
                </button>
              </div>

              {/* Who joins */}
              <div>
                <p className={sectionTitle}>Who joins automatically</p>
                <p className={sectionHint}>Leads in these situations are added on their own. You can also add leads by hand at any time.</p>
                <div className="flex flex-wrap gap-2 mt-2.5">
                  {SITUATIONS.map((t) => {
                    const on = triggers.includes(t.value);
                    const holder = claimed[t.value];
                    const locked = !!holder && !on;
                    return (
                      <button
                        key={t.value}
                        type="button"
                        aria-pressed={on}
                        disabled={locked}
                        onClick={() => toggle(t.value)}
                        title={locked ? `Already used by "${holder}". A situation can belong to one active sequence.` : t.hint}
                        className={`px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
                          locked
                            ? 'border-slate-800 text-slate-600 cursor-not-allowed'
                            : on
                              ? 'border-emerald-600/60 bg-emerald-600/15 text-emerald-300 cursor-pointer'
                              : 'border-slate-800 text-slate-300 hover:border-slate-700 cursor-pointer'
                        }`}
                      >
                        {t.group === 'qualified' ? t.label.replace('Qualified as ', '').replace(/^./, (c) => c.toUpperCase()) + ' lead' : t.label}
                      </button>
                    );
                  })}
                </div>
                {triggers.length === 0 && <p className="text-2xs text-slate-500 mt-2">Nothing picked: leads only join when you add them.</p>}
              </div>

              {/* Steps */}
              <div>
                <div className="flex items-end justify-between gap-3">
                  <div>
                    <p className={sectionTitle}>Steps</p>
                    <p className={sectionHint}>
                      {steps.length} step{steps.length === 1 ? '' : 's'} over {totalDays} day{totalDays === 1 ? '' : 's'}. Each wait counts from the step before.
                    </p>
                  </div>
                </div>

                <ol className="mt-3 space-y-3">
                  {steps.map((step, i) => {
                    const problem = checked ? stepProblem(step) : null;
                    const { value, unit } = splitDelay(step.delayMinutes);
                    const isText = step.actionType === 'sms';
                    return (
                      <li key={i} className={`bg-slate-900/70 border rounded-xl p-3.5 space-y-3 ${problem ? 'border-rose-500/60' : 'border-slate-800'}`}>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-2xs font-bold text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-full px-2 py-0.5 shrink-0">
                            Day {dayOf(landsOn[i])}
                          </span>

                          {/* Text or AI call */}
                          <div className="inline-flex rounded-lg border border-slate-800 p-0.5 bg-slate-950">
                            {(['sms', 'voice'] as const).map((type) => (
                              <button
                                key={type}
                                type="button"
                                aria-pressed={step.actionType === type}
                                onClick={() => patchStep(i, { actionType: type })}
                                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-md text-2xs font-semibold cursor-pointer ${
                                  step.actionType === type ? 'bg-slate-800 text-white' : 'text-slate-400 hover:text-slate-200'
                                }`}
                              >
                                {type === 'sms' ? <MessageSquare className="w-3 h-3" /> : <PhoneCall className="w-3 h-3" />}
                                {type === 'sms' ? 'Text' : 'AI call'}
                              </button>
                            ))}
                          </div>

                          <span className="text-xs text-slate-400">{i === 0 ? 'after joining, wait' : 'then wait'}</span>
                          <input
                            type="number"
                            min={1}
                            aria-label="Wait"
                            className={`${input} !w-16 text-center !py-1`}
                            value={value || ''}
                            onChange={(e) => patchStep(i, { delayMinutes: Math.round(Number(e.target.value) * UNIT_MINUTES[unit]) })}
                          />
                          <select
                            aria-label="Unit"
                            className={`${input} !w-auto !py-1`}
                            value={unit}
                            onChange={(e) => patchStep(i, { delayMinutes: Math.max(1, value) * UNIT_MINUTES[e.target.value as Unit] })}
                          >
                            <option value="minutes">minutes</option>
                            <option value="hours">hours</option>
                            <option value="days">days</option>
                          </select>

                          <span className="ml-auto flex items-center">
                            <IconButton size="sm" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up" icon={<ArrowUp />} />
                            <IconButton size="sm" onClick={() => move(i, 1)} disabled={i === steps.length - 1} aria-label="Move down" icon={<ArrowDown />} />
                            <IconButton
                              size="sm"
                              className="hover:text-rose-300!"
                              onClick={() => setSteps((p) => p.filter((_, idx) => idx !== i))}
                              disabled={steps.length === 1}
                              aria-label="Remove step"
                              icon={<Trash2 />}
                            />
                          </span>
                        </div>

                        <textarea
                          className={`${input} h-16 resize-none leading-relaxed`}
                          value={(isText ? step.messageTemplate : step.voicePrompt) ?? ''}
                          onChange={(e) => patchStep(i, isText ? { messageTemplate: e.target.value } : { voicePrompt: e.target.value })}
                          placeholder={isText ? 'Hi {{firstName}}, …' : 'What should the AI talk about? e.g. check if their timeline has moved'}
                        />
                        <p className="text-2xs text-slate-500">
                          {isText
                            ? '{{firstName}} and {{brokerage}} are filled in when it sends.'
                            : 'The AI uses your agent setup and is told this as the reason for the call.'}
                          {i > 0 && steps[i - 1].actionType === 'voice' && isText && ' Goes only if the call before was not answered.'}
                        </p>
                        {problem && (
                          <p role="alert" className="text-2xs text-rose-300">
                            {problem}
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ol>

                <div className="flex gap-2 mt-3">
                  <Button variant="outline" size="sm" onClick={() => addStep('sms')} icon={<MessageSquare />}>
                    Add text
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => addStep('voice')} icon={<PhoneCall />}>
                    Add AI call
                  </Button>
                </div>
              </div>

              {/* What always happens, and the one choice at the end */}
              <div className="bg-slate-900/60 border border-slate-800 rounded-xl p-4 space-y-3">
                <p className="text-xs text-slate-300 flex items-start gap-2 leading-relaxed">
                  <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    Stops on its own when the lead replies, books a meeting, talks to the AI on a call, opts out, or an agent takes
                    over. Steps only go out in your contact hours.
                  </span>
                </p>
                <label className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                  <span>If they never respond, {formatDelay((sequence?.closeOutHours ?? CLOSE_OUT_HOURS.default) * 60)} after the last step</span>
                  <select
                    className={`${input} !w-auto !py-1`}
                    value={markUnresponsive ? 'unresponsive' : 'keep'}
                    onChange={(e) => setMarkUnresponsive(e.target.value === 'unresponsive')}
                  >
                    <option value="unresponsive">mark them Unresponsive</option>
                    <option value="keep">keep them in Follow-up</option>
                  </select>
                </label>
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="shrink-0 flex items-center justify-between gap-4 px-6 py-3.5 border-t border-slate-800 bg-slate-950 rounded-b-2xl">
          {picked && isNew ? (
            <Button variant="ghost" onClick={() => setPicked(false)}>
              Back to templates
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={requestClose}>
              Cancel
            </Button>
            {picked && (
              <Button onClick={() => void save()} loading={saving}>
                {saving ? 'Saving…' : isNew ? 'Create sequence' : 'Save changes'}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
