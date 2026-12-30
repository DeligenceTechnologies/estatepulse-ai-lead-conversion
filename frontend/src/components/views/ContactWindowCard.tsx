import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Clock, Loader2, ShieldCheck } from 'lucide-react';
import { toast } from 'react-toastify';
import { CASL_LIMITS, DEFAULT_CASL_POLICY, DEFAULT_LIMITS, HHMM, LEGAL_WINDOW, WEEKDAYS, consentPolicyOf, contactWindowOf, type CaslPolicy, type ConsentPolicy, type ContactLimits } from '../../utils/journey';
import { messageFor } from '../../lib/api';
import { CONTACT_RULES_SAVED, getStrategy, saveStrategy, type Guardrails } from '../../utils/strategiesApi';
import { splitMinutes, toMinutes, type Duration, type DurationUnit } from '../../utils/duration';
import { DurationInput } from '../journey/DurationInput';
import { Button } from '../common/Button';
import { HowThisWorks } from '../common/HowThisWorks';
import { DAILY_LIMIT_MAX, DAILY_LIMIT_MIN, dailyLimitField, dailyLimitOk, dailyLimitStored, type DailyLimitField } from '../../utils/dailyLimit';

/**
 * The contact rules, as one org-wide setting: when the AI may call or text a
 * lead, how often, and when it holds back.
 *
 * Both schedulers obey it: the new-lead outreach and every follow-up sequence
 * read the same `strategy.guardrails`. A step's wait says when it is due; these
 * rules say when it may go, so they never cancel a step, only delay it.
 *
 * There is no "space them out" any more: within one lead the step waits already
 * space its touches, and the gap only stretched them (a text 5 minutes after
 * another became 10). The server keeps a fixed gap between two lead records
 * with the same number instead (DUPLICATE_GAP_MINUTES).
 *
 * Written as the questions an office actually asks ("between what hours?",
 * "how many calls a day?") with the answer's unit next to it, never a raw
 * number of minutes.
 *
 * What is stored is unchanged: the quiet hours are the inverse of the contact
 * hours shown here (contact 08:00 to 21:00 is quiet 21:00 to 08:00), and the
 * days are stored as the days OFF. The old "quiet hours off" switch is gone:
 * off only ever meant the legal 08:00 to 21:00, which is what the hours show
 * then, so nothing changes for an office that had it off.
 */

/** The law's widest window, on the lead's clock; an office may only narrow it. */
const LEGAL = LEGAL_WINDOW;
/** The longest wait the server keeps for the gap and the two holds, in minutes (24 hours). */
const MAX_WAIT = 1440;
const WAIT_UNITS: readonly DurationUnit[] = ['minutes', 'hours'];

const field =
  'bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-40';

/** The window as stored (quiet hours), turned into the hours shown; shared with the sequence editor's read-only copy. */
const windowOf = (g: Guardrails) => contactWindowOf(g);

/** What is wrong with the hours, in words; null when they are fine. */
function hoursProblem(from: string, to: string): string | null {
  if (!HHMM.test(from) || !HHMM.test(to)) return 'Pick a start and an end time.';
  if (from < LEGAL.from) return 'Contact hours can’t start before 8 AM: the law doesn’t allow calls or texts earlier.';
  if (to > LEGAL.to) return 'Contact hours can’t end after 9 PM: the law doesn’t allow calls or texts later.';
  if (from >= to) return 'The start time has to be before the end time.';
  return null;
}

const waitOk = (d: Duration) => Number.isInteger(d.value) && d.value >= 0 && toMinutes(d) <= MAX_WAIT;
/** One rule: its question on the left, the answer on the right, a plain hint under it. */
const Row: React.FC<{ title: string; hint: React.ReactNode; children: React.ReactNode; error?: string | null; more?: React.ReactNode }> = ({ title, hint, children, error, more }) => (
  <div className="grid grid-cols-1 md:grid-cols-[12rem_1fr] gap-x-6 gap-y-1.5 py-3.5 border-t border-slate-800 first:border-t-0">
    <div className="text-xs font-semibold text-slate-200 md:pt-1.5">{title}</div>
    <div className="space-y-1.5 min-w-0">
      <div className="flex items-center gap-2 flex-wrap text-xs text-slate-300">{children}</div>
      {error ? <p className="text-2xs font-semibold text-rose-300">{error}</p> : <p className="text-2xs text-slate-500 leading-relaxed">{hint}</p>}
      {more}
    </div>
  </div>
);

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="bg-slate-950/40 border border-slate-800 rounded-xl px-4 py-1">
    <div className="text-2xs font-bold uppercase tracking-wider text-slate-500 pt-3 pb-1">{title}</div>
    {children}
  </div>
);

const Count: React.FC<{ value: number; label: string; onChange: (n: number) => void; min?: number; max?: number; disabled?: boolean }> = ({ value, label, onChange, min = 0, max = 20, disabled }) => {
  // A switched-off box is not checked: its number is not used.
  const ok = disabled || (Number.isInteger(value) && value >= min && value <= max);
  return (
    <input
      type="number"
      inputMode="numeric"
      min={min}
      max={max}
      step={1}
      value={Number.isFinite(value) ? value : ''}
      aria-label={label}
      aria-invalid={!ok || undefined}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))}
      className={`${field} w-16 text-center ${ok ? '' : '!border-rose-500/70'}`}
    />
  );
};

interface Props {
  /** Why this setting is on THIS page, phrased for the page it is on. */
  blurb: string;
}

export const ContactWindowCard: React.FC<Props> = ({ blurb }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  // The saved settings could not be read: nothing is shown to edit, because the defaults in their
  // place would look real and Save would write them over the office's own.
  const [loadError, setLoadError] = useState<string | null>(null);

  const [from, setFrom] = useState<string>(LEGAL.from);
  const [to, setTo] = useState<string>(LEGAL.to);
  const [skipDays, setSkipDays] = useState<number[]>([]);
  // Each daily limit is a number from 1 to 20, or "No daily limit" (saved as 0, as before).
  const [calls, setCalls] = useState<DailyLimitField>(dailyLimitField(DEFAULT_LIMITS.callsPerDay, DEFAULT_LIMITS.callsPerDay));
  const [texts, setTexts] = useState<DailyLimitField>(dailyLimitField(DEFAULT_LIMITS.smsPerDay, DEFAULT_LIMITS.smsPerDay));
  const [redial, setRedial] = useState<Duration>(splitMinutes(DEFAULT_LIMITS.redialGapMinutes, WAIT_UNITS));
  const [chatQuiet, setChatQuiet] = useState<Duration>(splitMinutes(DEFAULT_LIMITS.chatQuietMinutes, WAIT_UNITS));
  // Whose consent each channel needs: off = every lead but those who withdrew it, on = consent on record.
  const [smsRecorded, setSmsRecorded] = useState(false);
  const [voiceRecorded, setVoiceRecorded] = useState(false);
  const [importsRecorded, setImportsRecorded] = useState(false);
  const [casl, setCasl] = useState<CaslPolicy>(DEFAULT_CASL_POLICY);
  /** What was loaded, so Save knows when there is nothing to save. */
  const [saved, setSaved] = useState<string>('');

  const snapshot = () => JSON.stringify([from, to, [...skipDays].sort(), dailyLimitStored(calls), dailyLimitStored(texts), toMinutes(redial), toMinutes(chatQuiet), smsRecorded, voiceRecorded, importsRecorded, casl]);
  const consent = (): ConsentPolicy => ({
    sms: smsRecorded ? 'recorded' : 'any',
    voice: voiceRecorded ? 'recorded' : 'any',
    imports: importsRecorded ? 'recorded' : 'any',
    casl,
  });
  const monthsOk = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
  const caslOk = monthsOk(casl.inquiryMonths, CASL_LIMITS.inquiryMonths) && monthsOk(casl.relationshipMonths, CASL_LIMITS.relationshipMonths);

  const apply = (g: Guardrails) => {
    const w = windowOf(g);
    const limits: ContactLimits = { ...DEFAULT_LIMITS, ...(g.limits ?? {}) };
    const days = Array.isArray(g.skipDays) ? [...g.skipDays].sort() : [];
    const policy = consentPolicyOf(g.consent);
    setFrom(w.from);
    setTo(w.to);
    setSkipDays(days);
    // An office with 0 saved has no daily limit: the box shows ticked, and the default waits in the number box.
    setCalls(dailyLimitField(limits.callsPerDay, DEFAULT_LIMITS.callsPerDay));
    setTexts(dailyLimitField(limits.smsPerDay, DEFAULT_LIMITS.smsPerDay));
    setRedial(splitMinutes(limits.redialGapMinutes, WAIT_UNITS));
    setChatQuiet(splitMinutes(limits.chatQuietMinutes, WAIT_UNITS));
    setSmsRecorded(policy.sms === 'recorded');
    setVoiceRecorded(policy.voice === 'recorded');
    setImportsRecorded(policy.imports === 'recorded');
    setCasl(policy.casl);
    setSaved(
      JSON.stringify([w.from, w.to, days, limits.callsPerDay, limits.smsPerDay, limits.redialGapMinutes, limits.chatQuietMinutes, policy.sms === 'recorded', policy.voice === 'recorded', policy.imports === 'recorded', policy.casl]),
    );
  };

  const load = useCallback(() => {
    setLoading(true);
    setLoadError(null);
    getStrategy()
      .then((s) => apply(s.guardrails ?? {}))
      .catch((e) => setLoadError(`Could not load your contact rules. ${messageFor(e)}`))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const hoursError = hoursProblem(from, to);
  const daysError = skipDays.length >= 7 ? 'Keep at least one day open, or no one is ever contacted.' : null;
  const countError = dailyLimitOk(calls) && dailyLimitOk(texts) ? null : `Use a whole number from ${DAILY_LIMIT_MIN} to ${DAILY_LIMIT_MAX}, or tick "No daily limit".`;
  const waitError = (d: Duration) => (waitOk(d) ? null : 'Use a whole number, up to 24 hours.');
  const valid = !hoursError && !daysError && !countError && waitOk(redial) && waitOk(chatQuiet) && (!casl.enabled || caslOk);
  const dirty = snapshot() !== saved;

  const toggleDay = (d: number) => setSkipDays((days) => (days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort()));

  const save = async () => {
    if (loadError || !valid) return;
    setSaving(true);
    try {
      // Read-modify-write: guardrails holds keys this card does not show
      // (maxVoiceAttempts, stopOn, anything added later), and a blind PUT would drop them.
      const current = await getStrategy();
      const limits: ContactLimits = {
        ...DEFAULT_LIMITS,
        ...(current.guardrails?.limits ?? {}),
        callsPerDay: dailyLimitStored(calls),
        smsPerDay: dailyLimitStored(texts),
        redialGapMinutes: toMinutes(redial),
        chatQuietMinutes: toMinutes(chatQuiet),
      };
      const next = await saveStrategy({
        ...current,
        guardrails: {
          ...(current.guardrails ?? {}),
          respectQuietHours: true,
          // Stored as the hours NOT to contact.
          quietHours: { start: to, end: from },
          limits,
          skipDays,
          consent: consent(),
        },
      });
      apply(next.guardrails ?? {});
      window.dispatchEvent(new CustomEvent<ContactLimits>(CONTACT_RULES_SAVED, { detail: { ...DEFAULT_LIMITS, ...(next.guardrails?.limits ?? {}) } }));
      toast.success('Contact rules saved.');
    } catch (e) {
      toast.error(messageFor(e) || 'Could not save your contact rules.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
      <div className="flex items-start gap-3">
        <span className="w-9 h-9 rounded-xl bg-amber-500/10 border border-amber-500/25 flex items-center justify-center shrink-0">
          <Clock className="w-4 h-4 text-amber-400" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-bold text-white">Contact rules</h3>
          <p className="text-xs text-slate-400 mt-0.5">{blurb}</p>
        </div>
        {/* Save is up here and again at the foot of the card (R2): the card is long, and at the foot alone
            the floating assistant button can cover it. */}
        {!loading && !loadError && (
          <div className="flex items-center gap-2 shrink-0">
            {dirty && <span className="text-2xs text-amber-300 hidden sm:inline">Unsaved changes</span>}
            <Button size="sm" onClick={() => void save()} disabled={!valid || !dirty} loading={saving}>
              {saving ? 'Saving…' : 'Save contact rules'}
            </Button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="w-3.5 h-3.5 animate-spin" />
          Loading…
        </div>
      ) : loadError ? (
        <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 flex items-start gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
          <div className="text-xs text-rose-200 flex-1">
            {loadError} Your saved rules are unchanged; they can be edited once they load.
          </div>
          <Button variant="danger-soft" size="sm" onClick={load}>
            Retry
          </Button>
        </div>
      ) : (
        <>
          <Section title="When">
            <Row
              title="Contact hours"
              hint="In each lead’s own time zone. A step due outside these hours waits until they open; nothing is skipped."
              error={hoursError}
            >
              <span>From</span>
              <input type="time" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Contact hours start" className={`${field} w-32 text-center`} />
              <span>to</span>
              <input type="time" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Contact hours end" className={`${field} w-32 text-center`} />
            </Row>
            <Row
              title="Contact days"
              hint="Tap a day to turn it off. A step due on a day off waits for the next open day. A callback the lead asked for still goes out."
              error={daysError}
            >
              {WEEKDAYS.map((day, d) => {
                const on = !skipDays.includes(d);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={on}
                    aria-label={`${day}: ${on ? 'leads are contacted' : 'no contact'}`}
                    onClick={() => toggleDay(d)}
                    className={`w-11 py-1.5 rounded-lg border text-2xs font-semibold cursor-pointer transition-colors ${
                      on
                        ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300 hover:border-emerald-500/60'
                        : 'border-slate-800 bg-transparent text-slate-500 hover:border-slate-700'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </Row>
          </Section>

          <Section title="Limits">
            <Row
              title="Most per lead, per day"
              hint="Counted per phone number, per day. A step over the limit waits until the next day."
              error={countError}
              more={
                <HowThisWorks>
                  <p>The day runs from midnight to midnight in the lead’s time zone.</p>
                  <p>The AI’s replies in a text chat do not count. A callback the lead asked for counts as a call, but is never held back.</p>
                  <p>With “No daily limit” ticked, no step waits for this limit.</p>
                </HowThisWorks>
              }
            >
              <div className="flex flex-col gap-2">
                {(
                  [
                    { field: calls, set: setCalls, noun: 'AI calls' },
                    { field: texts, set: setTexts, noun: 'texts' },
                  ] as const
                ).map(({ field: limit, set, noun }) => (
                  <div key={noun} className="flex items-center gap-2 flex-wrap">
                    <span>Up to</span>
                    <Count
                      value={limit.value}
                      min={DAILY_LIMIT_MIN}
                      max={DAILY_LIMIT_MAX}
                      disabled={limit.noLimit}
                      label={`Most ${noun} per phone number per day`}
                      onChange={(value) => set({ ...limit, value })}
                    />
                    <span className="w-14">{noun}</span>
                    <label className="flex items-center gap-1.5 cursor-pointer w-fit">
                      <input
                        type="checkbox"
                        checked={limit.noLimit}
                        onChange={(e) => set({ ...limit, noLimit: e.target.checked })}
                        aria-label={`No daily limit on ${noun}`}
                        className="accent-emerald-500"
                      />
                      No daily limit
                    </label>
                  </div>
                ))}
              </div>
            </Row>
          </Section>

          <Section title="Waits">
            <Row
              title="After a declined call"
              hint="If the lead declines or is busy, the next AI call waits at least this long, even when a step is due sooner. A callback they asked for isn’t held."
              error={waitError(redial)}
            >
              <span>Wait</span>
              <DurationInput value={redial.value} unit={redial.unit} units={WAIT_UNITS} invalid={!waitOk(redial)} ariaLabel="Wait after a declined call" onChange={(value, unit) => setRedial({ value, unit })} />
              <span>before calling them again</span>
            </Row>
            <Row
              title="While a lead is texting"
              hint="Follow-up sequences only. When the lead texts back, the AI chats with them; the next step waits until they’ve been quiet this long, so it never interrupts."
              error={waitError(chatQuiet)}
            >
              <span>Wait until they’ve been quiet for</span>
              <DurationInput value={chatQuiet.value} unit={chatQuiet.unit} units={WAIT_UNITS} invalid={!waitOk(chatQuiet)} ariaLabel="Quiet time after the lead's last text" onChange={(value, unit) => setChatQuiet({ value, unit })} />
            </Row>
          </Section>

          <Section title="Consent">
            <Row
              title="Who may be contacted"
              hint="Off: leads from forms, webhooks and CRMs are contacted unless they withdrew consent. On: they also need consent on record (a consent box ticked, approved in consent review, or they texted START). Follow-up steps for a lead without it wait, and the lead is listed in consent review; new-lead texts are skipped. A callback they ask for isn't made by the AI either: an agent is asked to call them."
            >
              <div className="flex flex-col gap-1.5">
                <label className="flex items-center gap-2 cursor-pointer w-fit">
                  <input type="checkbox" checked={smsRecorded} onChange={(e) => setSmsRecorded(e.target.checked)} className="accent-emerald-500" />
                  Text only leads with recorded consent
                </label>
                <label className="flex items-center gap-2 cursor-pointer w-fit">
                  <input type="checkbox" checked={voiceRecorded} onChange={(e) => setVoiceRecorded(e.target.checked)} className="accent-emerald-500" />
                  AI-call only leads with recorded consent
                </label>
                <label className="flex items-center gap-2 cursor-pointer w-fit">
                  <input type="checkbox" checked={importsRecorded} onChange={(e) => setImportsRecorded(e.target.checked)} className="accent-emerald-500" />
                  Imported leads (CRM, spreadsheet, file) only with recorded consent
                </label>
              </div>
            </Row>
            <Row
              title="Canadian numbers (CASL)"
              hint="Implied consent to text runs out: an inquiry gives it for up to 6 months, a purchase, lease or contract for up to 24. When it has run out, texts to that lead are skipped and the lead is listed in consent review until consent is recorded. Your lawyer should confirm which basis applies to your leads."
              error={!casl.enabled || caslOk ? undefined : `Inquiry: 1 to ${CASL_LIMITS.inquiryMonths} months. Business relationship: 1 to ${CASL_LIMITS.relationshipMonths} months.`}
            >
              <div className="flex flex-col gap-1.5">
                <label className="flex items-center gap-2 cursor-pointer w-fit">
                  <input type="checkbox" checked={casl.enabled} onChange={(e) => setCasl({ ...casl, enabled: e.target.checked })} className="accent-emerald-500" />
                  Stop texting when implied consent runs out
                </label>
                {casl.enabled && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                    <label className="flex items-center gap-2">
                      Inquiry lasts
                      <Count value={casl.inquiryMonths} min={1} max={CASL_LIMITS.inquiryMonths} label="Months an inquiry gives implied consent" onChange={(n) => setCasl({ ...casl, inquiryMonths: n })} />
                      months
                    </label>
                    <label className="flex items-center gap-2">
                      Business relationship lasts
                      <Count value={casl.relationshipMonths} min={1} max={CASL_LIMITS.relationshipMonths} label="Months a business relationship gives implied consent" onChange={(n) => setCasl({ ...casl, relationshipMonths: n })} />
                      months
                    </label>
                  </div>
                )}
              </div>
            </Row>
          </Section>

          <p className="text-xs text-slate-400 flex items-start gap-1.5 pt-1">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              The law always comes first: no calls or texts before 8 AM or after 9 PM in the lead’s time zone (stricter hours and days where
              a state or province requires them), and never to anyone who asked not to be contacted.
            </span>
          </p>

          <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-800">
            {dirty && <span className="text-2xs text-amber-300">Unsaved changes</span>}
            <Button size="sm" onClick={() => void save()} disabled={!valid || !dirty} loading={saving}>
              {saving ? 'Saving…' : 'Save contact rules'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
};
