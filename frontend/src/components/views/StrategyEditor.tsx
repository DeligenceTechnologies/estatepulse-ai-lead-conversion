import React, { useEffect, useState } from 'react';
import { Loader2, AlertTriangle, LayoutTemplate, Plus, Save } from 'lucide-react';
import { toast } from 'react-toastify';
import { CALL_CONTEXT_MAX_CHARS, DEFAULT_LIMITS, STRATEGY_PRESETS, dailyLimitClash, fitSteps, type ContactLimits, type StepChannel } from '../../utils/journey';
import { CONTACT_RULES_SAVED, Strategy, StrategyStep, getStrategy, saveStrategy, emptyStep } from '../../utils/strategiesApi';
import { describeMinutes, landsAt, runningTotals, toMinutes, type DurationUnit } from '../../utils/duration';
import { StepCard } from '../journey/StepCard';
import { SmsPreview } from '../journey/SmsPreview';
import { BUSINESS_DETAILS_SAVED, getBusinessDetails, type BusinessDetailsView } from '../../utils/smsConversationApi';
import { confirmToast } from '../../lib/toast';
import { messageFor } from '../../lib/api';
import { Select } from '../common/Select';
import { Button } from '../common/Button';
import { useUnsavedChanges } from '../../lib/useUnsavedChanges';
import { MESSAGE_VARIABLES, badPlaceholders } from '../../utils/sequenceSteps';

/** A step's condition depends on the step before it, so every change refits them all. */
const fit = (steps: StrategyStep[]) => fitSteps(steps, (s) => s.channel);

/** The most AI calls the outreach may place to one lead; the server takes 1 to 10. */
const MAX_CALLS = { min: 1, max: 10, default: 3 } as const;

/**
 * A wait as the step card shows it. A step saved in seconds (the old editor
 * offered them) is shown in whole minutes, rounded up; saving keeps that.
 */
function waitOf(step: StrategyStep): { value: number; unit: DurationUnit } {
  if (step.after.unit === 'seconds') return { value: Math.ceil((step.after.value || 0) / 60), unit: 'minutes' };
  return { value: step.after.value, unit: step.after.unit };
}

/** What is wrong with one step; null when it is fine. */
function problemOf(step: StrategyStep): string | null {
  const { value } = waitOf(step);
  if (!Number.isInteger(value) || value < 0) return 'Set how long to wait before this step, as a whole number.';
  if (value > 100_000) return 'That wait is too long. Use a smaller number, or a bigger unit.';
  if (step.channel === 'sms' && !(step.message || '').trim()) return 'Write the text this step sends.';
  return placeholderProblem(step);
}

/** Shown as soon as it is typed, not only after Save: a placeholder we cannot fill in would be dropped from the text or sent as typed. */
function placeholderProblem(step: StrategyStep): string | null {
  const bad = step.channel === 'sms' ? badPlaceholders(step.message || '') : [];
  if (bad.length) {
    const known = MESSAGE_VARIABLES.map((v) => `{{${v}}}`).join(', ');
    return `${bad.join(', ')} ${bad.length === 1 ? 'isn’t a detail' : 'aren’t details'} we can fill in. Remove ${bad.length === 1 ? 'it' : 'them'} or use one of: ${known}.`;
  }
  return null;
}

/**
 * The new-lead outreach: the texts and AI calls every new lead gets in its
 * first minutes and days. Built from the same step card as a follow-up
 * sequence, so the two read the same way.
 */
export const StrategyEditor: React.FC<{
  /** Whether the AI answers texts from leads; null while that is not known yet. */
  aiAnswersTexts?: boolean | null;
  /** Opens the "Let the AI answer texts from leads" switch, which sits on another tab. */
  onShowTextingSwitch?: () => void;
}> = ({ aiAnswersTexts = null, onShowTextingSwitch }) => {
  const [steps, setStepsRaw] = useState<StrategyStep[]>([]);
  const [maxCalls, setMaxCalls] = useState<number>(MAX_CALLS.default);
  // The daily limits from Contact rules, to warn when the steps plan more on one day.
  const [limits, setLimits] = useState<ContactLimits>(DEFAULT_LIMITS);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const [details, setDetails] = useState<BusinessDetailsView | null>(null);
  const setSteps = (next: (ss: StrategyStep[]) => StrategyStep[]) => setStepsRaw((ss) => fit(next(ss)));

  // What the server holds, to tell when the steps on screen differ from it (QA M-7: edits were lost without a word).
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const keyOf = (ss: StrategyStep[], calls: number) => JSON.stringify([ss, calls]);
  const dirty = savedKey !== null && keyOf(steps, maxCalls) !== savedKey;
  useUnsavedChanges(dirty, 'Your changes to New-lead outreach are not saved. Leave without saving them?');

  const apply = (s: Strategy) => {
    const fitted = fit(s.steps || []);
    setStepsRaw(fitted);
    const attempts = s.guardrails?.maxVoiceAttempts;
    setMaxCalls(typeof attempts === 'number' ? attempts : MAX_CALLS.default);
    setSavedKey(keyOf(fitted, typeof attempts === 'number' ? attempts : MAX_CALLS.default));
    setLimits({ ...DEFAULT_LIMITS, ...(s.guardrails?.limits ?? {}) });
  };

  const load = () => {
    setLoading(true);
    setLoadFailed(false);
    getStrategy()
      .then(apply)
      .catch(() => setLoadFailed(true))
      .finally(() => setLoading(false));
  };
  useEffect(load, []);

  useEffect(() => {
    getBusinessDetails()
      .then(setDetails)
      .catch(() => undefined);
    const saved = (e: Event) => setDetails((e as CustomEvent<BusinessDetailsView>).detail);
    window.addEventListener(BUSINESS_DETAILS_SAVED, saved);
    return () => window.removeEventListener(BUSINESS_DETAILS_SAVED, saved);
  }, []);

  useEffect(() => {
    const saved = (e: Event) => setLimits((e as CustomEvent<ContactLimits>).detail);
    window.addEventListener(CONTACT_RULES_SAVED, saved);
    return () => window.removeEventListener(CONTACT_RULES_SAVED, saved);
  }, []);

  const setStep = (i: number, patch: Partial<StrategyStep>) => setSteps((ss) => ss.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const move = (i: number, dir: number) =>
    setSteps((ss) => {
      const j = i + dir;
      if (j < 0 || j >= ss.length) return ss;
      const copy = ss.slice();
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });
  const addStep = (channel: StepChannel) =>
    setSteps((ss) => [...ss, { ...emptyStep(), channel, action: channel === 'voice' ? 'ai_call' : 'send_sms', after: { value: ss.length ? 5 : 0, unit: 'minutes' } }]);
  const removeStep = (i: number) => setSteps((ss) => ss.filter((_, k) => k !== i));
  const applyPreset = async (key: string) => {
    const preset = STRATEGY_PRESETS.find((p) => p.key === key);
    if (!preset) return;
    const question = `Replace your ${steps.length} step${steps.length === 1 ? '' : 's'} with the "${preset.name}" template? Nothing changes until you save.`;
    if (steps.length > 0 && !(await confirmToast(question, 'Replace'))) return;
    setSteps(() => preset.steps());
  };

  const callSteps = steps.filter((s) => s.channel === 'voice').length;
  const maxCallsValid = Number.isInteger(maxCalls) && maxCalls >= MAX_CALLS.min && maxCalls <= MAX_CALLS.max;

  const save = async () => {
    if (steps.length === 0) {
      toast.error('Add at least one text or AI call.');
      return;
    }
    const bad = steps.findIndex((s) => problemOf(s));
    if (bad >= 0) {
      setChecked(true);
      toast.error(`Step ${bad + 1}: ${problemOf(steps[bad])}`);
      return;
    }
    if (!maxCallsValid) {
      toast.error(`Most AI calls must be a whole number from ${MAX_CALLS.min} to ${MAX_CALLS.max}.`);
      return;
    }
    setSaving(true);
    try {
      // Seconds are shown and saved as whole minutes; the server only merges the guardrail key sent.
      const clean = steps.map((s) => (s.after.unit === 'seconds' ? { ...s, after: waitOf(s) } : s));
      apply(await saveStrategy({ steps: clean, guardrails: { maxVoiceAttempts: maxCalls } }));
      setChecked(false);
      toast.success('New-lead outreach saved.');
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-slate-400 pt-1">
        <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading your outreach steps…
      </div>
    );
  }
  if (loadFailed) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-amber-400 pt-1">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span className="flex-1">Couldn't load your outreach steps. Check your connection and try again.</span>
        <Button variant="outline" size="sm" onClick={load}>
          Retry
        </Button>
      </div>
    );
  }

  // The outreach's first text is normally the first text a new lead gets.
  const firstSms = steps.findIndex((s) => s.channel === 'sms');
  const totals = runningTotals(steps.map((s) => toMinutes(waitOf(s))));
  const clash = dailyLimitClash(steps.map((s, i) => ({ channel: s.channel, at: totals[i] ?? 0 })), limits);

  return (
    <div className="space-y-3 pt-1">
      <div className="flex items-center gap-2 text-xs flex-wrap">
        <LayoutTemplate className="w-3.5 h-3.5 text-slate-500" />
        <Select
          value=""
          onChange={(e) => void applyPreset(e.target.value)}
          aria-label="Start from a template"
          // Fixed width: the options carry long descriptions, and a native select grows to the widest one.
          className="w-64 max-w-full bg-slate-950 border border-slate-800 rounded-lg pl-2.5 pr-7 py-1.5 text-slate-300 text-xs focus:outline-none focus:border-emerald-500"
        >
          <option value="">Start from a template…</option>
          {STRATEGY_PRESETS.map((p) => (
            <option key={p.key} value={p.key} title={p.description}>
              {p.name}: {p.description}
            </option>
          ))}
        </Select>
        <span className="text-2xs text-slate-500">A template fills in the steps below; change anything before saving.</span>
      </div>

      {details && !details.complete && steps.some((s) => s.channel === 'sms') && (
        <div className="flex items-start gap-1.5 text-2xs text-amber-200 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
          <span>
            Your mailing address is missing. Canada's anti-spam law wants texts to say who sends them; add it under{' '}
            <a href="#business-details" className="underline hover:text-amber-100">
              Business details for texts
            </a>
            . Texts still go out.
          </span>
        </div>
      )}

      {/* T2: a text step invites a reply. With the AI not answering texts, that reply waits for a person
          and pauses the lead's outreach (backend: inbound-sms.service.ts, onHumanReply). */}
      {aiAnswersTexts === false && steps.some((s) => s.channel === 'sms') && (
        <div role="status" className="flex items-start gap-1.5 text-2xs text-amber-200 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-1.5">
          <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" />
          <span>
            Your outreach sends a text, but the AI does not answer texts. A lead who replies gets no answer until a person
            replies, and outreach to that lead pauses.{' '}
            {onShowTextingSwitch && (
              <button type="button" onClick={onShowTextingSwitch} className="underline font-semibold hover:text-amber-100 cursor-pointer">
                Let the AI answer texts
              </button>
            )}
          </span>
        </div>
      )}

      {steps.length === 0 && <p className="text-xs text-slate-500">No steps yet. Pick a template above, or add a text or an AI call below.</p>}

      <ol className="space-y-2.5">
        {steps.map((step, i) => (
          <li key={step.id}>
            <StepCard
              index={i}
              total={steps.length}
              channel={step.channel}
              onChannel={(channel) => setStep(i, { channel, action: channel === 'voice' ? 'ai_call' : 'send_sms' })}
              wait={waitOf(step)}
              waitInvalid={!Number.isInteger(waitOf(step).value) || waitOf(step).value < 0}
              onWait={(value, unit) => setStep(i, { after: { value, unit } })}
              startLabel="the lead comes in"
              // The pill counts from the lead's arrival, the Wait box from the step before: the pill says so (O3).
              lands={(totals[i] ?? 0) > 0 && (totals[i] ?? 0) < 1440 ? `${describeMinutes(totals[i] ?? 0)} after the lead comes in` : landsAt(totals[i] ?? 0)}
              previous={steps[i - 1]?.channel}
              onlyIf={step.onlyIf}
              onOnlyIf={(onlyIf) => setStep(i, { onlyIf })}
              aiAnswersTexts={aiAnswersTexts}
              voicemail={step.voicemail}
              onVoicemail={(voicemail) => setStep(i, { voicemail })}
              text={step.message || ''}
              onText={(message) => setStep(i, { message })}
              preview={<SmsPreview template={step.message || ''} first={i === firstSms} details={details} />}
              callReason={step.context || ''}
              onCallReason={(context) => setStep(i, { context: context.slice(0, CALL_CONTEXT_MAX_CHARS) })}
              callReasonMax={CALL_CONTEXT_MAX_CHARS}
              onMove={(by) => move(i, by)}
              onRemove={() => removeStep(i)}
              problem={checked ? problemOf(step) : placeholderProblem(step)}
            />
          </li>
        ))}
      </ol>

      <div className="flex items-center gap-2 flex-wrap">
        <Button variant="outline" size="sm" onClick={() => addStep('sms')} icon={<Plus />}>
          Add a text
        </Button>
        <Button variant="outline" size="sm" onClick={() => addStep('voice')} icon={<Plus />}>
          Add an AI call
        </Button>
      </div>

      {clash && (
        <p className="flex items-start gap-2 text-2xs text-amber-300 bg-amber-500/5 border border-amber-500/20 rounded-lg px-3 py-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
          <span>{clash} Spread the steps out, or change the limit in Contact rules below.</span>
        </p>
      )}

      {callSteps > 0 && (
        <div className="bg-slate-950/40 border border-slate-800 rounded-xl px-3.5 py-2.5 space-y-1">
          <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">
            <span className="font-semibold text-slate-200">Safety limit:</span>
            <span>stop after</span>
            <input
              type="number"
              inputMode="numeric"
              min={MAX_CALLS.min}
              max={MAX_CALLS.max}
              step={1}
              value={Number.isFinite(maxCalls) ? maxCalls : ''}
              onChange={(e) => setMaxCalls(e.target.value === '' ? NaN : Number(e.target.value))}
              aria-label="Most AI calls to one new lead"
              aria-invalid={!maxCallsValid || undefined}
              className={`bg-slate-950 border border-slate-800 rounded-lg px-2 py-1.5 text-xs text-white w-16 text-center focus:outline-none focus:border-emerald-600 ${maxCallsValid ? '' : '!border-rose-500/70'}`}
            />
            <span>AI calls to the same new lead</span>
          </div>
          <p className={`text-2xs ${maxCallsValid ? 'text-slate-500' : 'text-rose-300 font-semibold'}`}>
            {!maxCallsValid
              ? `Use a whole number from ${MAX_CALLS.min} to ${MAX_CALLS.max}.`
              : callSteps > maxCalls
                ? `Your steps have ${callSteps} calls, so the last ${callSteps - maxCalls} will be skipped. Raise this or remove a call.`
                : 'Call steps past this number are skipped. Follow-up sequences don’t count toward it.'}
          </p>
        </div>
      )}


      <div className="flex items-center justify-end gap-3 pt-1 flex-wrap">
        {/* A lead already in outreach keeps the steps it started with (O13). */}
        <span className="text-2xs text-slate-500 mr-auto">Changes apply to leads that come in after you save.</span>
        {dirty && !saving && <span className="text-xs text-amber-300">Unsaved changes</span>}
        <Button size="sm" onClick={() => void save()} loading={saving} icon={<Save />}>
          {saving ? 'Saving…' : 'Save outreach'}
        </Button>
      </div>
    </div>
  );
};
