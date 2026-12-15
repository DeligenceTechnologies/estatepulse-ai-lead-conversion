import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { MessageSquareQuote, PhoneCall, ShieldCheck, X } from 'lucide-react';
import { api, ApiError, messageFor, type DemoCallInput } from '../../../lib/api';
import { useTheme } from '../../../lib/theme';
import { CountryPicker } from './CountryPicker';
import { loadDemoScenarios, scenarioBySlug, type DemoScenario } from './demoScenarios';
import { CALLS_PER_NUMBER_PER_DAY, COUNTRIES, demoName, demoPhone, rememberCall, rememberUsedUp, usedUpToday, type CountryId } from './demoPhone';
import { ScenarioPicker } from './ScenarioPicker';
import { Turnstile, TURNSTILE_SITE_KEY } from './Turnstile';

/** `field` marks the input the message is about, so it shows as invalid and gets the focus. */
type BadField = 'scenario' | 'firstName' | 'phone';
type State =
  | { kind: 'form' }
  | { kind: 'sending' }
  | { kind: 'sent'; name: string; scenario?: DemoScenario }
  | { kind: 'error'; message: string; field?: BadField };

const USED_UP = `This number already had its ${CALLS_PER_NUMBER_PER_DAY} demo calls today. Try again tomorrow or use another number.`;
const BAD_NAME = 'Enter just your first name, in letters.';
const NO_SCENARIO = 'Choose the demo you’d like to experience first.';
const NO_CAPTCHA = 'Please complete the check above the button, then try again.';

interface FormFields {
  /** The picked scenario's slug; empty until the visitor picks one. */
  scenario: string;
  firstName: string;
  lastName: string;
  country: CountryId;
  phone: string;
  company: string;
  email: string;
  website: string;
}
const EMPTY: FormFields = { scenario: '', firstName: '', lastName: '', country: 'US', phone: '', company: '', email: '', website: '' };

/** The server words its own refusals for the visitor ("We already called this number today"). */
function errorText(err: unknown): string {
  if (err instanceof ApiError && err.code !== 'VALIDATION_ERROR' && err.message) return err.message;
  return messageFor(err);
}

/** The demo-call request. With no scenario picked (the list did not load) the server uses its default. */
export function demoCallBody(form: FormFields, phone: string, captchaToken: string | null): DemoCallInput {
  return {
    firstName: form.firstName.trim(),
    phone,
    ...(form.scenario ? { scenario: form.scenario } : {}),
    ...(form.lastName.trim() ? { lastName: form.lastName.trim() } : {}),
    ...(form.company.trim() ? { company: form.company.trim() } : {}),
    ...(form.email.trim() ? { email: form.email.trim() } : {}),
    ...(form.website ? { website: form.website } : {}),
    ...(captchaToken ? { captchaToken } : {}),
  };
}

/**
 * "Experience AI Agent": a button that opens the demo call in a dialog ("Customize your AI demo"). The
 * visitor picks a real estate scenario (01), enters their details (02), and RealtyVA's AI agent calls
 * them on behalf of the company they enter (RealtyVA when they leave it empty; backend: demo-call),
 * playing that scenario: its own greeting, questions and tools. The scenarios come from the server
 * (demo_scenarios), loaded when the dialog first opens.
 *
 * The details scroll; the button and its fine print stay at the bottom of the card.
 * Built like BookDemoButton: a native <dialog> rendered at the page's root (.lp), so it keeps the
 * page's light or dark look, with the same backdrop, card and header. Escape, the close button or a
 * click outside the card closes it.
 */
export const DemoCallButton: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className = 'lp-btn lp-btn-primary',
  children = (
    <>
      <PhoneCall /> Experience AI Agent
    </>
  ),
}) => {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const scenarioButton = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const phoneInput = useRef<HTMLInputElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormFields>(EMPTY);
  const [state, setState] = useState<State>({ kind: 'form' });
  const [scenarios, setScenarios] = useState<DemoScenario[]>([]);
  const [scenariosFailed, setScenariosFailed] = useState(false);
  // Cloudflare's bot check: a token works once, so each submit asks for a fresh one.
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [theme] = useTheme();
  const titleId = useId();

  useEffect(() => setHost(button.current?.closest<HTMLElement>('.lp') ?? document.body), []);

  // The scenarios, the first time the dialog opens (and again after a failed try).
  useEffect(() => {
    if (!open || scenarios.length) return;
    let live = true;
    setScenariosFailed(false);
    loadDemoScenarios()
      .then((list) => live && setScenarios(list))
      .catch(() => live && setScenariosFailed(true));
    return () => {
      live = false;
    };
  }, [open, scenarios.length]);

  // The page behind stays put while the dialog is open.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = before;
    };
  }, [open]);

  const show = () => {
    // A finished call starts a fresh form; a half-filled one is kept.
    if (state.kind === 'sent') {
      setForm(EMPTY);
      setState({ kind: 'form' });
    }
    setOpen(true);
    dialog.current?.showModal();
    // The form starts with the scenario (01), so the focus does too.
    requestAnimationFrame(() => scenarioButton.current?.focus());
  };
  const close = () => dialog.current?.close();

  const set = (k: Exclude<keyof FormFields, 'scenario' | 'country'>) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const country = COUNTRIES.find((c) => c.id === form.country) ?? COUNTRIES[0];
  // The one the visitor picked; none until they choose.
  const scenario = scenarioBySlug(scenarios, form.scenario);

  const fail = (message: string, field?: BadField) => {
    setState({ kind: 'error', message, field });
    if (field) (field === 'scenario' ? scenarioButton : field === 'firstName' ? first : phoneInput).current?.focus();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.kind === 'sending') return;
    // With the list loaded a demo must be chosen; if it failed to load, the server plays its default.
    if (scenarios.length && !scenario) return fail(NO_SCENARIO, 'scenario');
    if (!demoName(form.firstName)) return fail(BAD_NAME, 'firstName');
    const phone = demoPhone(form.phone, country);
    if (!phone) return fail(`Enter a valid mobile number for ${country.label}, e.g. ${country.code} ${country.example}.`, 'phone');
    if (usedUpToday(phone)) return fail(USED_UP, 'phone');
    if (TURNSTILE_SITE_KEY && !captcha) return fail(NO_CAPTCHA);
    setState({ kind: 'sending' });
    const body = demoCallBody({ ...form, scenario: scenario?.slug ?? '' }, phone, captcha);
    try {
      await api.demoCall(body);
      rememberCall(phone);
      setState({ kind: 'sent', name: body.firstName, scenario });
    } catch (err) {
      const already = err instanceof ApiError && err.code === 'RATE_LIMITED' && /this number/i.test(err.message);
      if (already) rememberUsedUp(phone);
      setState(already ? { kind: 'error', message: USED_UP, field: 'phone' } : { kind: 'error', message: errorText(err) });
    } finally {
      // The server used the token, whatever it answered.
      setCaptchaReset((n) => n + 1);
    }
  };

  const busy = state.kind === 'sending';
  const bad = (field: BadField) => (state.kind === 'error' && state.field === field) || undefined;
  const errorId = `${titleId}-error`;

  return (
    <>
      <button ref={button} type="button" className={className} onClick={show} aria-haspopup="dialog">
        {children}
      </button>
      {host &&
        createPortal(
          <dialog
            ref={dialog}
            className="lp-demo"
            aria-labelledby={titleId}
            onClose={() => setOpen(false)}
            onClick={(e) => e.target === e.currentTarget && close()}
          >
            <div className="lp-demo-card lp-dc-card">
              <header className="lp-demo-head">
                <span className="lp-demo-icon" aria-hidden>
                  <PhoneCall />
                </span>
                <div>
                  <h2 id={titleId}>{state.kind === 'sent' ? 'Your demo call is on its way' : 'Customize your AI demo'}</h2>
                  <p>
                    {state.kind === 'sent'
                      ? 'A free product demo, not a sales call.'
                      : 'Choose a real estate scenario and experience how your AI assistant handles the conversation.'}
                  </p>
                </div>
                <button type="button" className="lp-icon-btn" onClick={close} aria-label="Close">
                  <X />
                </button>
              </header>

              {state.kind === 'sent' ? (
                <div className="lp-dc-body">
                  <div className="lp-dc-sent" role="status">
                    <span className="lp-dc-ring" aria-hidden>
                      <PhoneCall />
                    </span>
                    <h3>Calling you now{state.name ? `, ${state.name}` : ''}.</h3>
                    <p>
                      Your phone should ring within a minute
                      {state.scenario ? (
                        <>
                          {' '}
                          with the <strong>{state.scenario.label}</strong> demo. Play along, or ask it anything.
                        </>
                      ) : (
                        '. Play along with the AI, or ask it anything.'
                      )}
                    </p>
                    {state.scenario?.example && (
                      <p className="lp-dc-example">
                        <MessageSquareQuote aria-hidden />
                        <span>
                          <strong>Example:</strong> {state.scenario.example}
                        </span>
                      </p>
                    )}
                    <button type="button" className="lp-btn lp-btn-primary" onClick={close}>
                      Done
                    </button>
                  </div>
                </div>
              ) : (
                <form className="lp-dc-form" onSubmit={submit}>
                  <div className="lp-dc-body">
                    <section className="lp-dc-sec" aria-labelledby={`${titleId}-s1`}>
                      <h3 className="lp-dc-sec-head" id={`${titleId}-s1`}>
                        <span className="lp-dc-num" aria-hidden>
                          01
                        </span>
                        Choose your demo scenario
                      </h3>
                      <ScenarioPicker
                        scenarios={scenarios}
                        value={scenario?.slug ?? ''}
                        onChange={(id) => setForm((f) => ({ ...f, scenario: id }))}
                        labelledBy={`${titleId}-s1`}
                        disabled={busy}
                        buttonRef={scenarioButton}
                      />
                      <div className="lp-dc-scenario" aria-live="polite">
                        {scenario ? (
                          <>
                            <p>{scenario.description}</p>
                            {scenario.example && (
                              <p className="lp-dc-example">
                                <MessageSquareQuote aria-hidden />
                                <span>
                                  <strong>Example:</strong> {scenario.example}
                                </span>
                              </p>
                            )}
                          </>
                        ) : (
                          <p>
                            {scenariosFailed
                              ? 'The scenarios didn’t load. You can still request the standard demo call below.'
                              : scenarios.length
                                ? `Pick one of ${scenarios.length} demos above. Each call plays out differently, so you hear exactly the feature you choose.`
                                : 'Loading the scenarios…'}
                          </p>
                        )}
                      </div>
                    </section>

                    <section className="lp-dc-sec" aria-labelledby={`${titleId}-s2`}>
                      <h3 className="lp-dc-sec-head" id={`${titleId}-s2`}>
                        <span className="lp-dc-num" aria-hidden>
                          02
                        </span>
                        Your details
                      </h3>
                      <div className="lp-dc-row">
                        <label>
                          <span>First name *</span>
                          <input
                            ref={first}
                            required
                            maxLength={40}
                            autoComplete="given-name"
                            placeholder="Ryan"
                            value={form.firstName}
                            onChange={set('firstName')}
                            aria-invalid={bad('firstName')}
                            aria-describedby={bad('firstName') ? errorId : undefined}
                          />
                        </label>
                        <label>
                          <span>Last name</span>
                          <input maxLength={40} autoComplete="family-name" placeholder="Mitchell" value={form.lastName} onChange={set('lastName')} />
                        </label>
                      </div>
                      <div className="lp-dc-phone">
                        <span className="lp-dc-label" id={`${titleId}-phone`}>
                          Mobile number *
                        </span>
                        <div className="lp-dc-phone-row">
                          <CountryPicker value={form.country} onChange={(c) => setForm((f) => ({ ...f, country: c }))} />
                          <input
                            ref={phoneInput}
                            required
                            type="tel"
                            inputMode="tel"
                            autoComplete="tel-national"
                            aria-labelledby={`${titleId}-phone`}
                            placeholder={country.placeholder}
                            value={form.phone}
                            onChange={set('phone')}
                            aria-invalid={bad('phone')}
                            aria-describedby={bad('phone') ? errorId : `${titleId}-phone-hint`}
                          />
                        </div>
                        <span className="lp-dc-hint" id={`${titleId}-phone-hint`}>
                          The demo calls US and Indian mobile numbers, up to {CALLS_PER_NUMBER_PER_DAY} times a day each.
                        </span>
                      </div>
                      <label>
                        <span>Company name</span>
                        <input maxLength={40} autoComplete="organization" placeholder="Oakline Realty" value={form.company} onChange={set('company')} />
                        <span className="lp-dc-hint">The AI calls on behalf of this company. Leave it empty to hear RealtyVA.</span>
                      </label>
                      <label>
                        <span>Email</span>
                        <input type="email" maxLength={255} autoComplete="email" placeholder="ryan@example.com" value={form.email} onChange={set('email')} />
                      </label>
                      {/* People never see this field; bots fill it. */}
                      <label className="lp-dc-trap" aria-hidden>
                        Website
                        <input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} />
                      </label>

                      {open && <Turnstile onToken={setCaptcha} resetKey={captchaReset} theme={theme === 'light' ? 'light' : 'dark'} />}
                    </section>
                  </div>

                  <footer className="lp-dc-foot">
                    {state.kind === 'error' && (
                      <p className="lp-dc-error" id={errorId} role="alert">
                        {state.message}
                      </p>
                    )}
                    <button type="submit" className="lp-btn lp-btn-primary lp-dc-submit" disabled={busy} aria-busy={busy}>
                      {busy ? <span className="lp-loader" aria-hidden /> : <PhoneCall />}
                      {busy ? 'Placing the call…' : 'Request My AI Demo Call'}
                    </button>
                    <p className="lp-dc-assure">
                      <ShieldCheck aria-hidden />
                      Free product demonstration. Not a sales call.
                    </p>
                    <p className="lp-dc-fine">
                      By tapping “Request My AI Demo Call” you agree to one demo call from RealtyVA’s AI agent at this number. The
                      AI says it’s an AI, and we don’t share your details. See our <Link to="/privacy">Privacy Policy</Link>.
                    </p>
                  </footer>
                </form>
              )}
            </div>
          </dialog>,
          host,
        )}
    </>
  );
};
