import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MailCheck } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { ApiError, api, messageFor } from '../../lib/api';
import { awaitVerified, forgetSignupClaim, signupClaim } from '../../lib/verifyHandoff';
import type { LoginLocationState } from './LoginPage';
import { AuthLayout, Field, FormError, SubmitButton } from './AuthLayout';

export interface CheckEmailState {
  email?: string;
  /** signup: just registered. login: tried to sign in before confirming. */
  from?: 'signup' | 'login';
}

/** How often the sign-up tab asks whether the link was opened: often at first, then gently. */
// 12 a minute for the first two minutes (most people open the link within them), then 3 a minute.
// The server allows this poll 30 a minute (SIGNUP_CLAIM_PER_MINUTE); coming back to the tab asks at once anyway.
const POLL_FAST_MS = 5_000;
const POLL_SLOW_MS = 20_000;
const FAST_FOR_MS = 2 * 60_000;

/** Matches the server's per-account cooldown, so the button never offers a resend it would drop. */
const RESEND_COOLDOWN_SECONDS = 60;

/**
 * "Confirm your email": after sign-up, after a sign-in refused for an
 * unconfirmed address, or reached directly to ask for a new link. The server
 * answers a resend the same for every address.
 *
 * The emailed link opens in a new tab (or on another device), which only
 * verifies the address. As soon as it is verified this tab turns into "Sign in"
 * with the email filled in, so the owner comes back here and signs in where
 * they signed up:
 *  - same browser: the verify tab tells this one at once (verifyHandoff);
 *  - anywhere else: this tab holds the sign-up claim and asks the server every
 *    few seconds (POST /auth/signup-claim) whether the address is verified.
 */
export const CheckEmailPage: React.FC = () => {
  const state = (useLocation().state as CheckEmailState | null) ?? {};
  const navigate = useNavigate();
  const { claimSignup } = useAuth();
  /** Set once this tab knows the address is verified, so the handoff and the poll never both act. */
  const done = useRef(false);

  const [email, setEmail] = useState(state.email ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A link went out at sign-up, so the first resend waits out the cooldown too.
  const [cooldown, setCooldown] = useState(state.from === 'signup' ? RESEND_COOLDOWN_SECONDS : 0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setTimeout(() => setCooldown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [cooldown]);

  /** Verified: on to "Sign in", with the email filled in and a note saying so. */
  const toSignIn = (verifiedEmail: string): void => {
    if (done.current) return;
    done.current = true;
    forgetSignupClaim();
    navigate('/login', { replace: true, state: { email: verifiedEmail, verified: true } satisfies LoginLocationState });
  };

  // Same browser: the tab that opened the link says so at once.
  useEffect(() => awaitVerified(toSignIn), []);

  // Any browser or device: ask the server until the link is opened, then sign in here.
  useEffect(() => {
    const claim = signupClaim();
    if (!claim) return;
    const startedAt = Date.now();
    let stopped = false;
    let asking = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const ask = async (): Promise<void> => {
      if (stopped || done.current || asking) return;
      asking = true;
      clearTimeout(timer);
      try {
        const verifiedEmail = await claimSignup(claim);
        if (verifiedEmail) {
          if (!stopped) toSignIn(verifiedEmail);
          return;
        }
      } catch (err) {
        // Used, expired or the account switched off: this tab cannot ask any more.
        // The owner signs in as usual once verified. Anything else (network, a busy server) waits for the next try.
        if (err instanceof ApiError && err.status === 400) {
          forgetSignupClaim();
          return;
        }
      } finally {
        asking = false;
      }
      if (!stopped && !done.current) {
        timer = setTimeout(() => void ask(), Date.now() - startedAt < FAST_FOR_MS ? POLL_FAST_MS : POLL_SLOW_MS);
      }
    };

    // Coming back to this tab (from the email or the verify tab) asks at once.
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void ask();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    timer = setTimeout(() => void ask(), POLL_FAST_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, []);

  const resend = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.resendVerification(email.trim());
      toast.success('If that email is waiting to be confirmed, a new link is on its way.');
      setCooldown(RESEND_COOLDOWN_SECONDS);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  const known = Boolean(state.email);

  const title = state.from === 'login' ? 'Confirm your email first' : 'Check your email';

  return (
    <AuthLayout
      title={title}
      subtitle="One more step to activate your account."
      footer={
        <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
          Back to sign in
        </Link>
      }
    >
      <div className="flex items-start gap-3 text-sm text-slate-300 mb-5">
        <MailCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
        <div className="space-y-2">
          {known ? (
            <p>
              We sent a verification link to <span className="font-medium text-slate-100">{state.email}</span>. Click
              it to verify your email, then come back to this tab: it will be ready for you to sign in.
            </p>
          ) : (
            <p>Enter the email you signed up with and we will send a new verification link.</p>
          )}
          <p className="text-slate-400">The link expires in 24 hours. Not there? Check your spam folder.</p>
        </div>
      </div>

      <FormError message={error} />
      <form onSubmit={resend} className="space-y-4">
        {!known && (
          <Field
            label="Email"
            name="email"
            type="email"
            value={email}
            autoComplete="email"
            onChange={setEmail}
            disabled={busy}
            maxLength={255}
            required
          />
        )}
        <SubmitButton busy={busy} disabled={cooldown > 0 || !email.trim()}>
          {cooldown > 0 ? `Resend link in ${cooldown}s` : 'Resend verification link'}
        </SubmitButton>
      </form>
    </AuthLayout>
  );
};
