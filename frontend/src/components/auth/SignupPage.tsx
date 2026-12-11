import React, { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { messageFor } from '../../lib/api';
import { rememberSignupClaim } from '../../lib/verifyHandoff';
import { browserTimeZone, businessNameError, emailError, nameError, phoneError, toE164 } from '../../lib/validation';
import type { CheckEmailState } from './CheckEmailPage';
import { TimezoneSelect } from '../common/TimezoneSelect';
import { PhoneInput } from '../common/PhoneInput';
import {
  AuthLayout,
  Checkbox,
  Field,
  FieldNote,
  FormError,
  MIN_PASSWORD_LENGTH,
  PasswordField,
  SubmitButton,
  inputClass,
} from './AuthLayout';

type FieldName = 'firstName' | 'lastName' | 'organizationName' | 'email' | 'phone' | 'password' | 'confirmPassword';
/** In the order they appear, so a failed submit puts the cursor in the first one to fix. */
/** A field that spans the form's two columns on a phone and takes one of them from tablet width up. */
const FULL_ON_PHONE = 'col-span-2 sm:col-span-1';
const FIELD_ORDER: FieldName[] = ['firstName', 'lastName', 'organizationName', 'email', 'phone', 'password', 'confirmPassword'];

export const SignupPage: React.FC = () => {
  const { status, signup } = useAuth();
  const navigate = useNavigate();

  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  // The device's own zone to start with; the owner changes it here or later in Settings.
  const [timezone, setTimezone] = useState(() => browserTimeZone());
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A field's problem shows once the person has left it, or has tried to submit.
  const [touched, setTouched] = useState<Partial<Record<FieldName, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);

  if (status === 'authed') return <Navigate to="/" replace />;

  const problems: Record<FieldName, string | null> = {
    firstName: nameError(firstName, { label: 'First name' }),
    lastName: nameError(lastName, { label: 'Last name' }),
    organizationName: businessNameError(organizationName, { label: 'Business name' }),
    email: emailError(email, { allowDisposable: false }),
    phone: phoneError(phone),
    password: !password
      ? 'Password is required.'
      : password.length < MIN_PASSWORD_LENGTH
        ? `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`
        : null,
    confirmPassword: !confirmPassword ? 'Confirm your password.' : confirmPassword !== password ? 'Passwords do not match.' : null,
  };
  // The confirm box speaks up as soon as something is typed in it.
  const shown = (field: FieldName): string | null =>
    submitted || touched[field] || (field === 'confirmPassword' && confirmPassword.length > 0) ? problems[field] : null;
  const leave = (field: FieldName) => () => setTouched((t) => (t[field] ? t : { ...t, [field]: true }));

  const onSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setSubmitted(true);
    setError(null);
    const first = FIELD_ORDER.find((field) => problems[field]);
    if (first) {
      document.querySelector<HTMLElement>(`[name="${first}"]`)?.focus();
      return;
    }
    if (!agreed) {
      setError('Tick the box to agree to the Terms & Conditions and Privacy Policy.');
      return;
    }
    setBusy(true);
    try {
      const { verificationRequired, claim } = await signup({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        organizationName: organizationName.trim(),
        email: email.trim(),
        phone: toE164(phone) ?? phone.trim(),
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
      // Kept above the form, not in a toast: a toast is gone before a long message is read.
      setError(messageFor(err));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      wide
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
      {/* noValidate: the page's own checks name each problem under its field, in the same words everywhere.
          Two columns from tablet width up, so the whole form fits a laptop screen. On phones only the two
          names share a row; every other field takes the full width (FULL_ON_PHONE). */}
      <form onSubmit={onSubmit} noValidate className="grid grid-cols-2 gap-x-3 sm:gap-x-4 gap-y-3.5 items-start">
        <Field
          label="First name"
          name="firstName"
          value={firstName}
          autoComplete="given-name"
          onChange={setFirstName}
          onBlur={leave('firstName')}
          error={shown('firstName')}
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
          onBlur={leave('lastName')}
          error={shown('lastName')}
          disabled={busy}
          required
          maxLength={100}
        />
        <Field
          label="Business name"
          name="organizationName"
          className={FULL_ON_PHONE}
          value={organizationName}
          autoComplete="organization"
          onChange={setOrganizationName}
          onBlur={leave('organizationName')}
          error={shown('organizationName')}
          disabled={busy}
          required
          maxLength={255}
        />
        <Field
          label="Email"
          name="email"
          className={FULL_ON_PHONE}
          type="email"
          value={email}
          autoComplete="email"
          onChange={setEmail}
          onBlur={leave('email')}
          error={shown('email')}
          disabled={busy}
          required
          maxLength={254}
          placeholder="name@company.com"
        />
        {/* A div, not a wrapping <label>: the country list inside would toggle the field on every click. */}
        <div className={FULL_ON_PHONE}>
          <label id="phone-label" htmlFor="phone" className="block text-xs font-medium text-slate-300 mb-1.5">
            Phone
          </label>
          <PhoneInput
            id="phone"
            name="phone"
            labelledBy="phone-label"
            value={phone}
            onChange={setPhone}
            onBlur={leave('phone')}
            invalid={Boolean(shown('phone'))}
            disabled={busy}
            required
            inputClassName={inputClass}
          />
          <FieldNote error={shown('phone')} />
        </div>
        {/* A div, not a wrapping <label>: a click anywhere in the open list would otherwise toggle the field. */}
        <div className={FULL_ON_PHONE}>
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
          {/* For reports and the calendar: calls and texts to leads follow each lead's own zone. */}
          <span className="block text-xs text-slate-500 mt-1">Set from your device.</span>
        </div>
        <PasswordField
          label="Password"
          name="password"
          className={FULL_ON_PHONE}
          value={password}
          autoComplete="new-password"
          onChange={setPassword}
          onBlur={leave('password')}
          error={shown('password')}
          disabled={busy}
          required
          minLength={MIN_PASSWORD_LENGTH}
          maxLength={128}
          placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`}
        />
        <PasswordField
          label="Confirm password"
          name="confirmPassword"
          className={FULL_ON_PHONE}
          value={confirmPassword}
          autoComplete="new-password"
          onChange={setConfirmPassword}
          onBlur={leave('confirmPassword')}
          error={shown('confirmPassword')}
          disabled={busy}
          required
          maxLength={128}
          placeholder="Type it again"
        />
        {/* The links open new tabs: reading either one must not throw away
            the filled-in form. The tick is not sent to the server. */}
        <div className="col-span-2 space-y-3.5 pt-0.5">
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
          <SubmitButton busy={busy}>Create account</SubmitButton>
        </div>
      </form>
    </AuthLayout>
  );
};
