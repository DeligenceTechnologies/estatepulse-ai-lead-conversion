import React, { useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { ApiError, consumeSessionEndReason, messageFor, type SessionEndReason } from '../../lib/api';
import type { CheckEmailState } from './CheckEmailPage';
import { AuthLayout, Checkbox, Field, FormNotice, PasswordField, SubmitButton } from './AuthLayout';
import { Button } from '../common/Button';

interface FromState {
  from?: { pathname?: string; search?: string };
}

const END_REASON_NOTICES: Record<SessionEndReason, string> = {
  expired: 'Your session has expired. Please sign in again.',
  security: 'For your security you were signed out on all devices. Please sign in again.',
  password_changed: 'Your password was changed. Sign in with your new password.',
  password_set: 'Your password is set. Sign in with your email and new password.',
  signed_out_everywhere: 'You have been signed out on all devices.',
  suspended: 'This account has been suspended. Check your email for details, or contact RealtyVA.',
};

export const LoginPage: React.FC = () => {
  const { status, login, restoreError, retryRestore } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [keepSignIn, setKeepSignIn] = useState(false);
  const [busy, setBusy] = useState(false);
  // Read once: the reason belongs to this visit of the page, not to the next.
  const [notice] = useState(() => {
    const reason = consumeSessionEndReason();
    return reason ? END_REASON_NOTICES[reason] : null;
  });

  // Land back on whatever the guard interrupted.
  const from = (location.state as FromState | null)?.from;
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
      subtitle="Access your lead conversion workspace."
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
