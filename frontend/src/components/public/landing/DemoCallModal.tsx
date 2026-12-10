import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { PhoneCall, X } from 'lucide-react';
import { api, ApiError, messageFor, type DemoCallInput } from '../../../lib/api';
import { useTheme } from '../../../lib/theme';
import { CountryPicker } from './CountryPicker';
import { COUNTRIES, calledToday, demoName, demoPhone, rememberCalled, type CountryId } from './demoPhone';
import { Turnstile, TURNSTILE_SITE_KEY } from './Turnstile';

type State = { kind: 'form' } | { kind: 'sending' } | { kind: 'sent'; name: string } | { kind: 'error'; message: string };

const ONE_A_DAY = 'This number already had its demo call today. Each number gets one call a day; try again tomorrow or use another number.';
const BAD_NAME = 'Enter just your first name, in letters.';
const NO_CAPTCHA = 'Please complete the check above the button, then try again.';

interface FormFields {
  firstName: string;
  lastName: string;
  country: CountryId;
  phone: string;
  email: string;
  website: string;
}
const EMPTY: FormFields = { firstName: '', lastName: '', country: 'US', phone: '', email: '', website: '' };

/** The server words its own refusals for the visitor ("We already called this number today"). */
function errorText(err: unknown): string {
  if (err instanceof ApiError && err.code !== 'VALIDATION_ERROR' && err.message) return err.message;
  return messageFor(err);
}

/**
 * "Get a call now": a button that opens the speed-to-lead demo in a dialog. The visitor fills in what
 * a buyer would and RealtyVA's AI calls them once, the way it calls a new lead (backend: demo-call).
 *
 * Built like BookDemoButton: a native <dialog> rendered at the page's root (.lp), so it keeps the
 * page's light or dark look, with the same backdrop, card and header. Escape, the close button or a
 * click outside the card closes it.
 */
export const DemoCallButton: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className = 'lp-btn lp-btn-primary',
  children = (
    <>
      <PhoneCall /> Get a call now
    </>
  ),
}) => {
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const first = useRef<HTMLInputElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<FormFields>(EMPTY);
  const [state, setState] = useState<State>({ kind: 'form' });
  // Cloudflare's bot check: a token works once, so each submit asks for a fresh one.
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaReset, setCaptchaReset] = useState(0);
  const [theme] = useTheme();
  const titleId = useId();

  useEffect(() => setHost(button.current?.closest<HTMLElement>('.lp') ?? document.body), []);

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
    requestAnimationFrame(() => first.current?.focus());
  };
  const close = () => dialog.current?.close();

  const set = (k: keyof FormFields) => (e: React.ChangeEvent<HTMLInputElement>) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const country = COUNTRIES.find((c) => c.id === form.country) ?? COUNTRIES[0];

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (state.kind === 'sending') return;
    if (!demoName(form.firstName)) {
      setState({ kind: 'error', message: BAD_NAME });
      return;
    }
    const phone = demoPhone(form.phone, country);
    if (!phone) {
      setState({ kind: 'error', message: `Enter a valid mobile number for ${country.label}, e.g. ${country.code} ${country.example}.` });
      return;
    }
    if (calledToday(phone)) {
      setState({ kind: 'error', message: ONE_A_DAY });
      return;
    }
    if (TURNSTILE_SITE_KEY && !captcha) {
      setState({ kind: 'error', message: NO_CAPTCHA });
      return;
    }
    setState({ kind: 'sending' });
    const body: DemoCallInput = {
      firstName: form.firstName.trim(),
      phone,
      ...(form.lastName.trim() ? { lastName: form.lastName.trim() } : {}),
      ...(form.email.trim() ? { email: form.email.trim() } : {}),
      ...(form.website ? { website: form.website } : {}),
      ...(captcha ? { captchaToken: captcha } : {}),
    };
    try {
      await api.demoCall(body);
      rememberCalled(phone);
      setState({ kind: 'sent', name: body.firstName });
    } catch (err) {
      const already = err instanceof ApiError && err.code === 'RATE_LIMITED' && /this number/i.test(err.message);
      if (already) rememberCalled(phone);
      setState({ kind: 'error', message: already ? ONE_A_DAY : errorText(err) });
    } finally {
      // The server used the token, whatever it answered.
      setCaptchaReset((n) => n + 1);
    }
  };

  const busy = state.kind === 'sending';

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
                  <h2 id={titleId}>{state.kind === 'sent' ? 'Your demo call is on its way' : 'Hear RealtyVA call a lead'}</h2>
                  <p>A speed-to-lead demo. Free, and one call per number a day.</p>
                </div>
                <button type="button" className="lp-icon-btn" onClick={close} aria-label="Close">
                  <X />
                </button>
              </header>

              <div className="lp-dc-body">
                {state.kind === 'sent' ? (
                  <div className="lp-dc-sent" role="status">
                    <span className="lp-dc-ring" aria-hidden>
                      <PhoneCall />
                    </span>
                    <h3>Calling you now{state.name ? `, ${state.name}` : ''}.</h3>
                    <p>
                      Your phone should ring within a minute. Answer it like a buyer would: tell it what you’re looking for,
                      or ask it anything.
                    </p>
                    <button type="button" className="lp-btn lp-btn-primary" onClick={close}>
                      Done
                    </button>
                  </div>
                ) : (
                  <form onSubmit={submit}>
                    <p className="lp-dc-lede">What happens the moment a lead comes in:</p>
                    <ol className="lp-dc-flow">
                      <li>
                        <strong>A lead fills in your form.</strong> RealtyVA texts them, then its AI calls about a minute
                        later, while the home is still on their mind.
                      </li>
                      <li>
                        <strong>It asks what your agent would.</strong> Area, budget, timeline, bedrooms and financing,
                        then it scores the lead hot, warm or cold.
                      </li>
                      <li>
                        <strong>It hands over a next step.</strong> A meeting booked on your calendar, or the live call put
                        through to an agent when the lead wants a person.
                      </li>
                    </ol>
                    <p className="lp-dc-tagline">The AI makes the first call. Your agents close the deal.</p>
                    <p className="lp-dc-try">
                      Try it: enter your details and RealtyVA will call you just as it would call one of your leads.
                    </p>

                    <div className="lp-dc-row">
                      <label>
                        <span>First name *</span>
                        <input ref={first} required maxLength={40} autoComplete="given-name" placeholder="Ryan" value={form.firstName} onChange={set('firstName')} />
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
                          required
                          type="tel"
                          inputMode="tel"
                          autoComplete="tel-national"
                          aria-labelledby={`${titleId}-phone`}
                          placeholder={country.placeholder}
                          value={form.phone}
                          onChange={set('phone')}
                        />
                      </div>
                      <span className="lp-dc-hint">The demo calls US and Indian mobile numbers, once per number a day.</span>
                    </div>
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

                    {state.kind === 'error' && (
                      <p className="lp-dc-error" role="alert">
                        {state.message}
                      </p>
                    )}

                    <button type="submit" className="lp-btn lp-btn-primary lp-dc-submit" disabled={busy} aria-busy={busy}>
                      {busy ? <span className="lp-loader" aria-hidden /> : <PhoneCall />}
                      {busy ? 'Placing the call…' : 'Call me now'}
                    </button>
                    <p className="lp-dc-fine">
                      By tapping “Call me now” you agree to one call from RealtyVA’s AI at this number, for this demo. The AI
                      says it’s an AI. We don’t share your details. See our <Link to="/privacy">Privacy Policy</Link>.
                    </p>
                  </form>
                )}
              </div>
            </div>
          </dialog>,
          host,
        )}
    </>
  );
};

/**
 * The demo call offered where people decide (the hero): a card that says what happens, with the
 * button. The same dialog as everywhere else.
 */
export const TryCallCard: React.FC<{ className?: string }> = ({ className = '' }) => (
  <div className={`lp-try ${className}`.trim()}>
    <span className="lp-try-icon" aria-hidden>
      <PhoneCall />
    </span>
    <div className="lp-try-text">
      <b>Hear the AI call you</b>
      <span>Enter your number and RealtyVA calls you within seconds, the way it calls a new lead. Free.</span>
    </div>
    <DemoCallButton className="lp-btn lp-btn-primary lp-try-btn" />
  </div>
);

/** The call chapter's "try it yourself": the button and what to expect. */
export const TryTheCall: React.FC = () => (
  <div className="lp-dc-cta">
    <DemoCallButton />
    <span className="lp-dc-note">Hear it on your own phone · Free · US and Indian numbers</span>
  </div>
);
