import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { toast } from 'react-toastify';
import { useAuth } from '../../context/AuthContext';
import { messageFor } from '../../lib/api';
import { rememberSignupClaim } from '../../lib/verifyHandoff';
import type { CheckEmailState } from './CheckEmailPage';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { AuthLayout, Checkbox, Field, FormError, MIN_PASSWORD_LENGTH, PasswordField, SubmitButton } from './AuthLayout';

/** Offered first: the leads RealtyVA calls are in North America. The owner changes it here or later in Settings. */
const DEFAULT_TIMEZONE = 'America/New_York';

export const SignupPage: React.FC = () => {
  const { status, signup } = useAuth();
  const navigate = useNavigate();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [timezone, setTimezone] = useState(DEFAULT_TIMEZONE);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (status === 'authed') return <Navigate to="/" replace />;

  // Only flagged once the user has typed in the confirm box.
  const mismatch = confirmPassword.length > 0 && confirmPassword !== password;

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const { verificationRequired, claim } = await signup({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        organizationName: organizationName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        password,
        timezone,
      });
      if (verificationRequired) {
        if (claim) rememberSignupClaim(claim);
        navigate('/check-email', { replace: true, state: { email: email.trim(), from: 'signup' } satisfies CheckEmailState });
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      toast.error(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Set up RealtyVA for your business. You can add your team later."
      footer={
        <>
            Already have an account?{' '}
            <Link to="/login" className="text-emerald-400 hover:text-emerald-300 font-medium">
              Sign in
            </Link>
        </>
      }
    >
      <FormError message={error} />
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field
            label="First name"
            name="firstName"
            value={firstName}
            autoComplete="given-name"
            onChange={setFirstName}
            disabled={busy}
            required
            maxLength={100}
          />
          <Field
            label="Last name"
            name="lastName"
            value={lastName}
            autoComplete="family-name"
            onChange={setLastName}
            disabled={busy}
            required
            maxLength={100}
          />
        </div>
        <Field
          label="Business name"
          name="organizationName"
          value={organizationName}
          autoComplete="organization"
          onChange={setOrganizationName}
          disabled={busy}
          required
          maxLength={255}
        />
        <Field
          label="Email"
          name="email"
          type="email"
          value={email}
          autoComplete="email"
          onChange={setEmail}
          disabled={busy}
          required
          maxLength={255}
        />
        <Field
          label="Phone"
          name="phone"
          type="tel"
          value={phone}
          autoComplete="tel"
          onChange={setPhone}
          disabled={busy}
          required
          maxLength={50}
          placeholder="+1 416 555 0123"
        />
        {/* A div, not a wrapping <label>: a click anywhere in the open list would otherwise toggle the field. */}
        <div>
          <label id="timezone-label" htmlFor="timezone" className="block text-xs font-medium text-slate-300 mb-1.5">
            Office time zone
          </label>
          <TimezoneSelect
            id="timezone"
            labelledBy="timezone-label"
            value={timezone}
            onChange={setTimezone}
            disabled={busy}
            size="md"
            shape="py-2.5 rounded-lg"
          />
          <span className="block text-2xs text-slate-500 mt-1.5">
            For your reports and calendar. Calls and texts to leads follow each lead's own time zone.
          </span>
        </div>
        <PasswordField
          label="Password"
          name="password"
          value={password}
          autoComplete="new-password"
          onChange={setPassword}
          disabled={busy}
          required
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={128}
          hint={`At least ${MIN_PASSWORD_LENGTH} characters.`}
        />
        <PasswordField
          label="Confirm password"
          name="confirmPassword"
          value={confirmPassword}
          autoComplete="new-password"
          onChange={setConfirmPassword}
          disabled={busy}
          required
          maxLength={128}
          error={mismatch ? 'Passwords do not match.' : null}
        />
        {/* Required, so the browser stops the submit and points at the box.
            The links open new tabs: reading either one must not throw away
            the filled-in form. The tick is not sent to the server. */}
        <Checkbox
          checked={agreed}
          onChange={setAgreed}
          disabled={busy}
          required
          label={
            <>
              I have read and agree to the{' '}
              <Link to="/terms" target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 font-medium">
                Terms & Conditions
              </Link>{' '}
              and{' '}
              <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 font-medium">
                Privacy Policy
              </Link>
              .
            </>
          }
        />
        <SubmitButton busy={busy} disabled={mismatch}>
          Create account
        </SubmitButton>
      </form>
    </AuthLayout>
  );
};
