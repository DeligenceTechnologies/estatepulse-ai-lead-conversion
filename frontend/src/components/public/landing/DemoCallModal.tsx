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
  company: string;
  email: string;
  website: string;
}
const EMPTY: FormFields = { firstName: '', lastName: '', country: 'US', phone: '', company: '', email: '', website: '' };

/** The server words its own refusals for the visitor ("We already called this number today"). */
function errorText(err: unknown): string {
  if (err instanceof ApiError && err.code !== 'VALIDATION_ERROR' && err.message) return err.message;
  return messageFor(err);
}

/**
 * "Let the AI agent call me": a button that opens the demo call in a dialog. The visitor plays a home
 * buyer and RealtyVA's AI agent calls them once, the way it calls a new lead, on behalf of the company
 * they enter (RealtyVA when they leave it empty; backend: demo-call).
 *
 * Built like BookDemoButton: a native <dialog> rendered at the page's root (.lp), so it keeps the
 * page's light or dark look, with the same backdrop, card and header. Escape, the close button or a
 * click outside the card closes it.
 */
export const DemoCallButton: React.FC<{ className?: string; children?: React.ReactNode }> = ({
  className = 'lp-btn lp-btn-primary',
  children = (
    <>
      <PhoneCall /> Let the AI agent call me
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
      ...(form.company.trim() ? { company: form.company.trim() } : {}),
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
                  <h2 id={titleId}>{state.kind === 'sent' ? 'Your demo call is on its way' : 'Let our AI agent call you'}</h2>
                  <p>A free product demo, not a sales call. One call per number a day.</p>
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
                      Your phone should ring within a minute. You’re the home buyer: tell the AI what you’re looking for, or
                      ask it anything.
                    </p>
                    <button type="button" className="lp-btn lp-btn-primary" onClick={close}>
                      Done
                    </button>
                  </div>
                ) : (
                  <form onSubmit={submit}>
                    <p className="lp-dc-lede">How the demo works:</p>
                    <ol className="lp-dc-flow">
                      <li>
                        <strong>You play a home buyer</strong> who just asked about a home on your website.
                      </li>
                      <li>
                        <strong>Our AI agent calls you within a minute,</strong> speaking for the company you enter below.
                      </li>
                      <li>
                        <strong>It asks what a buyer gets asked:</strong> area, budget, timeline, bedrooms and financing.
                        Answer as a buyer would, or ask it anything.
                      </li>
                    </ol>
                    <p className="lp-dc-try">Your details</p>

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
                      By tapping “Call me now” you agree to one demo call from RealtyVA’s AI agent at this number. It’s a product
                      demo, not a sales call, and the AI says it’s an AI. We don’t share your details. See our{' '}
                      <Link to="/privacy">Privacy Policy</Link>.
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

/** The call chapter's "try it yourself": the button and what to expect. */
export const TryTheCall: React.FC = () => (
  <div className="lp-dc-cta">
    <DemoCallButton />
    <span className="lp-dc-note">You play the buyer · Free product demo · US and Indian numbers</span>
  </div>
);
