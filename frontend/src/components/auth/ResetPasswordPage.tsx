import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { api, clearToken, isTransient, messageFor } from '../../lib/api';
import { Button } from '../common/Button';
import { AuthLayout, FormError, MIN_PASSWORD_LENGTH, PasswordField, SubmitButton } from './AuthLayout';

/**
 * `unreachable`: the check itself failed (no connection, a server error), which says nothing about
 * the link. It stays usable and the page offers to check again.
 */
type LinkState =
  | { kind: 'checking' }
  | { kind: 'ready' }
  | { kind: 'invalid'; message: string }
  | { kind: 'unreachable'; message: string };

const requestNewLink = (
  <Link to="/forgot-password" className="text-emerald-400 hover:text-emerald-300 font-medium">
    Request a new link
  </Link>
);

/**
 * Where the reset email lands, and the welcome email of a new member
 * (`&invite=1`: the same one-time token, worded as choosing a first password).
 * The token is read once and dropped from the address bar straight away, so
 * it does not stay in history or get shared with a copied URL. The link is
 * checked before the form is shown.
 */
export const ResetPasswordPage: React.FC = () => {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [token] = useState(() => params.get('token') ?? '');
  const [invite] = useState(() => params.get('invite') === '1');
  const [link, setLink] = useState<LinkState>({ kind: 'checking' });

  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkLink = useCallback(() => {
    let active = true;
    setLink({ kind: 'checking' });
    api
      .validateResetToken(token)
      .then(() => active && setLink({ kind: 'ready' }))
      .catch((err) => active && setLink({ kind: isTransient(err) ? 'unreachable' : 'invalid', message: messageFor(err) }));
    return () => {
      active = false;
    };
  }, [token]);

  useEffect(() => {
    navigate('/reset-password', { replace: true });
    if (!token) {
      setLink({ kind: 'invalid', message: 'This link is incomplete. Open it again from the email.' });
      return;
    }
    return checkLink();
    // Runs once: the token is captured on first render and the URL is then cleared.
  }, []);

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      await api.resetPassword({ token, newPassword: password, confirmPassword: confirm });
      // The server signed this account out everywhere; drop any session this browser still holds.
      // The login page then explains why with its "password changed" notice.
      clearToken(invite ? 'password_set' : 'password_changed');
      navigate('/login', { replace: true });
    } catch (err) {
      setError(messageFor(err));
      setBusy(false);
    }
  };

  const footer = (
    <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
      Back to sign in
    </Link>
  );

  if (link.kind === 'checking') {
    return (
      <AuthLayout title={invite ? 'Choose your password' : 'Reset your password'} subtitle="Checking your link…" footer={footer}>
        <div className="h-24" aria-busy="true" />
      </AuthLayout>
    );
  }

  if (link.kind === 'unreachable') {
    return (
      <AuthLayout
        title={invite ? 'Choose your password' : 'Reset your password'}
        subtitle="We couldn't check your link."
        footer={footer}
      >
        <FormError message={link.message} />
        <p className="text-sm text-slate-400 mb-4">Your link has not been used, so you can try again.</p>
        <Button size="lg" fullWidth icon={<RefreshCw />} onClick={() => void checkLink()}>
          Try again
        </Button>
      </AuthLayout>
    );
  }

  if (link.kind === 'invalid') {
    return (
      <AuthLayout title="Link not valid" subtitle="This link cannot be used." footer={footer}>
        <FormError message={link.message} />
        <p className="text-sm text-slate-400">
          {invite
            ? 'Welcome links work once and expire after 7 days. Ask for a new one with your email:'
            : 'Reset links work once and expire after 30 minutes.'}{' '}
          {requestNewLink}
        </p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title={invite ? 'Choose your password' : 'Choose a new password'}
      subtitle={
        invite
          ? 'Then sign in with your email and this password.'
          : 'You will be signed out on all devices and can sign in with the new password.'
      }
      footer={footer}
    >
      <FormError message={error} />
      <form onSubmit={onSubmit} className="space-y-4">
        <PasswordField
          label={invite ? 'Password' : 'New password'}
          name="new-password"
          value={password}
          autoComplete="new-password"
          onChange={setPassword}
          disabled={busy}
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={128}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
          required
        />
        <PasswordField
          label={invite ? 'Confirm password' : 'Confirm new password'}
          name="confirm-password"
          value={confirm}
          autoComplete="new-password"
          onChange={setConfirm}
          disabled={busy}
          maxLength={128}
          required
        />
        <SubmitButton busy={busy}>{invite ? 'Set password' : 'Update password'}</SubmitButton>
      </form>
    </AuthLayout>
  );
};
