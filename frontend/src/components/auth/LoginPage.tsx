import React, { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { CheckCircle2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ApiError, consumeSessionEndReason, messageFor, type SessionEndReason } from '../../lib/api';
import type { CheckEmailState } from './CheckEmailPage';
import { AuthLayout, Checkbox, Field, FormNotice, PasswordField, SubmitButton } from './AuthLayout';
import { Button } from '../common/Button';

/** What a page can hand the sign-in page. */
export interface LoginLocationState {
  /** The page the guard interrupted, to land back on. */
  from?: { pathname?: string; search?: string };
  /** Fills the email field in. */
  email?: string;
  /** Just verified the email (the "Check your email" tab): says so, and asks for the password. */
  verified?: boolean;
}

const END_REASON_NOTICES: Record<SessionEndReason, string> = {
  expired: 'Your session has expired. Please sign in again.',
  security: 'For your security you were signed out on all devices. Please sign in again.',
  password_changed: 'Your password was changed. Sign in with your new password.',
  password_set: 'Your password is set. Sign in with your email and new password.',
  signed_out_everywhere: 'You have been signed out on all devices.',
  suspended: 'This account is turned off. Ask your office owner to reactivate it, or check your email for a message from RealtyVA.',
};

export const LoginPage: React.FC = () => {
  const { status, login, restoreError, retryRestore } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const state = (location.state as LoginLocationState | null) ?? {};
  const [email, setEmail] = useState(state.email ?? '');
  const [password, setPassword] = useState('');
  const [keepSignIn, setKeepSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  // Read once: the reason belongs to this visit of the page, not to the next.
  const [notice] = useState(() => {
    const reason = consumeSessionEndReason();
    return reason ? END_REASON_NOTICES[reason] : null;
  });
  const justVerified = Boolean(state.verified);

  // The owner comes back to this tab from the verify tab: the tab's title says it is ready.
  useEffect(() => {
    if (!justVerified) return;
    const previous = document.title;
    document.title = '✓ Email verified · Sign in to RealtyVA';
    return () => {
      document.title = previous;
    };
  }, [justVerified]);

  // Land back on whatever the guard interrupted.
  const from = state.from;
  // The query string too: an emailed link such as /leads?lead=<id> must survive signing in.
  const target = from?.pathname ? `${from.pathname}${from.search ?? ''}` : '/';

  if (status === 'authed') return <Navigate to={target} replace />;

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    try {
      await login(email.trim(), password, keepSignIn);
      navigate(target, { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'EMAIL_NOT_VERIFIED') {
        navigate('/check-email', { state: { email: email.trim(), from: 'login' } satisfies CheckEmailState });
        return;
      }
      toast.error(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Sign in"
      subtitle={justVerified ? 'Your account is active. Sign in to get started.' : 'Access your lead conversion workspace.'}
      footer={
        <>
          No account yet?{' '}
          <Link to="/signup" className="text-emerald-400 hover:text-emerald-300 font-medium">
            Create one
          </Link>
        </>
      }
    >
      {restoreError && (
        <div role="alert" className="mb-4 px-3 py-2.5 rounded-lg bg-amber-950/40 border border-amber-900/60 text-sm text-amber-200">
          {restoreError}{' '}
          <Button variant="link" onClick={retryRestore}>
            Retry
          </Button>
        </div>
      )}
      {justVerified && <VerifiedNotice />}
      <FormNotice message={notice} />
      <form onSubmit={onSubmit} className="space-y-4">
        <Field
          label="Email"
          name="email"
          type="email"
          value={email}
          autoComplete="email"
          onChange={setEmail}
          disabled={busy}
          required
        />
        <PasswordField
          label="Password"
          name="password"
          value={password}
          autoComplete="current-password"
          onChange={setPassword}
          autoFocus={justVerified}
          disabled={busy}
          required
        />
        <div className="-mt-2 text-right">
          <Link to="/forgot-password" className="text-xs text-emerald-400 hover:text-emerald-300 font-medium">
            Forgot password?
          </Link>
        </div>
        <Checkbox
          label="Keep me signed in"
          hint="Stay signed in on this device for 30 days. Don't use on a shared computer."
          checked={keepSignIn}
          onChange={setKeepSignIn}
          disabled={busy}
        />
        <SubmitButton busy={busy}>Sign in</SubmitButton>
      </form>
    </AuthLayout>
  );
};

/** Shown when the sign-up tab arrives here right after the email was verified. */
const VerifiedNotice: React.FC = () => (
  <div
    role="status"
    className="mb-4 px-3 py-3 rounded-lg bg-emerald-950/40 border border-emerald-800/70 text-sm text-emerald-200 flex items-start gap-2.5"
  >
    <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" />
    <span>
      <span className="font-semibold text-emerald-100">Email verified.</span> Enter your password to sign in to your new
      workspace.
    </span>
  </div>
);
