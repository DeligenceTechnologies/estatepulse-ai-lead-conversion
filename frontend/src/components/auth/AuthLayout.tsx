import React, { useState } from 'react';
import { Eye, EyeOff, Info, Moon, Sun } from 'lucide-react';
import { BrandLogo } from '../common/BrandLogo';
import { Button } from '../common/Button';
import { useTheme } from '../../lib/theme';

/** Light/dark flip for the auth pages; the same saved setting as the home page and the app. */
const ThemeToggle: React.FC = () => {
  const [theme, toggle] = useTheme();
  const toLight = theme === 'dark';
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={toLight ? 'Switch to the light theme' : 'Switch to the dark theme'}
      title={toLight ? 'Light theme' : 'Dark theme'}
      className="fixed top-4 right-4 w-9 h-9 grid place-items-center rounded-full border border-slate-800 bg-slate-900 text-slate-400 hover:text-slate-100 hover:border-slate-700 transition-colors cursor-pointer"
    >
      {toLight ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
    </button>
  );
};

/** Shared chrome for the auth pages. */
export const AuthLayout: React.FC<{
  title: string;
  subtitle: string;
  children: React.ReactNode;
  footer: React.ReactNode;
  /**
   * A wider card with less space around it, for a long form laid out in two columns (sign-up), so it
   * fits a laptop screen without scrolling. Phones get the one narrow column either way.
   */
  wide?: boolean;
}> = ({ title, subtitle, children, footer, wide = false }) => (
  <div className={`min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center px-4 font-sans ${wide ? 'py-5 sm:py-6' : 'py-12'}`}>
    <ThemeToggle />
    <div className={`w-full ${wide ? 'max-w-md sm:max-w-2xl' : 'max-w-md'}`}>
      <div className={`flex justify-center ${wide ? 'mb-4' : 'mb-8'}`}>
        <BrandLogo variant="full" className={wide ? 'h-11 sm:h-12 w-auto' : 'h-14 sm:h-16 w-auto'} />
      </div>

      <div className={`bg-slate-900/60 border border-slate-800 rounded-2xl ${wide ? 'p-5 sm:p-6' : 'p-7'}`}>
        <h1 className="text-xl font-bold tracking-tight">{title}</h1>
        <p className={`text-sm text-slate-400 mt-1 ${wide ? 'mb-5' : 'mb-6'}`}>{subtitle}</p>
        {children}
      </div>

      <div className={`text-center text-sm text-slate-400 ${wide ? 'mt-4' : 'mt-6'}`}>{footer}</div>
    </div>
  </div>
);

export const inputClass =
  'w-full px-3 py-2.5 rounded-lg bg-slate-950 border border-slate-800 text-sm text-slate-100 placeholder:text-slate-600 outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600/40 disabled:opacity-50 transition-colors';

interface FieldProps {
  label: string;
  name: string;
  type?: string;
  value: string;
  autoComplete?: string;
  onChange: (value: string) => void;
  /** Leaving the box: the form shows that field's problem from then on. */
  onBlur?: () => void;
  disabled?: boolean;
  hint?: string;
  required?: boolean;
  minLength?: number;
  maxLength?: number;
  placeholder?: string;
  /** Shown under the input in place of the hint. */
  error?: string | null;
  autoFocus?: boolean;
  /** Classes for the field's outer box, e.g. its column span in a grid. */
  className?: string;
}

export const Field: React.FC<FieldProps> = ({
  label,
  name,
  type = 'text',
  value,
  autoComplete,
  onChange,
  onBlur,
  disabled,
  hint,
  required,
  minLength,
  maxLength,
  placeholder,
  error,
  className = '',
}) => (
  <label className={`block ${className}`}>
    <span className="block text-xs font-medium text-slate-300 mb-1.5">{label}</span>
    <input
      name={name}
      type={type}
      value={value}
      autoComplete={autoComplete}
      disabled={disabled}
      required={required}
      minLength={minLength}
      maxLength={maxLength}
      placeholder={placeholder}
      aria-invalid={error ? true : undefined}
      onChange={(e) => onChange(e.target.value)}
      onBlur={onBlur}
      className={`${inputClass} ${error ? '!border-red-700' : ''}`}
    />
    <FieldNote hint={hint} error={error} />
  </label>
);

/** A password input with a show/hide toggle. */
export const PasswordField: React.FC<Omit<FieldProps, 'type'>> = ({
  label,
  name,
  value,
  autoComplete,
  onChange,
  onBlur,
  disabled,
  hint,
  required,
  minLength,
  maxLength,
  placeholder,
  error,
  autoFocus,
  className = '',
}) => {
  const [visible, setVisible] = useState(false);
  return (
    <label className={`block ${className}`}>
      <span className="block text-xs font-medium text-slate-300 mb-1.5">{label}</span>
      <div className="relative">
        <input
          name={name}
          type={visible ? 'text' : 'password'}
          value={value}
          autoComplete={autoComplete}
          disabled={disabled}
          required={required}
          minLength={minLength}
          maxLength={maxLength}
          placeholder={placeholder}
          autoFocus={autoFocus}
          aria-invalid={error ? true : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          className={`${inputClass} pr-10 ${error ? '!border-red-700' : ''}`}
        />
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          disabled={disabled}
          aria-label={visible ? 'Hide password' : 'Show password'}
          className="absolute inset-y-0 right-0 px-3 flex items-center text-slate-500 hover:text-slate-300 cursor-pointer disabled:cursor-not-allowed"
        >
          {visible ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
        </button>
      </div>
      <FieldNote hint={hint} error={error} />
    </label>
  );
};

/** The hint under a field, or its problem in red in place of the hint. */
export const FieldNote: React.FC<{ hint?: string; error?: string | null }> = ({ hint, error }) =>
  error ? (
    <span className="block text-xs text-red-400 mt-1">{error}</span>
  ) : hint ? (
    <span className="block text-xs text-slate-500 mt-1">{hint}</span>
  ) : null;

export const Checkbox: React.FC<{
  /** Text, or text with links in it. */
  label: React.ReactNode;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** The form will not submit until the box is ticked. */
  required?: boolean;
}> = ({ label, hint, checked, onChange, disabled, required }) => (
  <label className="flex items-start gap-2.5 cursor-pointer select-none">
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      required={required}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 w-4 h-4 rounded border-slate-700 bg-slate-950 accent-emerald-600 cursor-pointer"
    />
    <span>
      <span className="block text-sm text-slate-200">{label}</span>
      {hint && <span className="block text-xs text-slate-500">{hint}</span>}
    </span>
  </label>
);

export const SubmitButton: React.FC<{ busy: boolean; children: React.ReactNode; disabled?: boolean }> = ({
  busy,
  children,
  disabled,
}) => (
  <Button type="submit" size="lg" fullWidth loading={busy} disabled={disabled}>
    {busy ? 'Please wait…' : children}
  </Button>
);

export const FormError: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div role="alert" className="mb-4 px-3 py-2.5 rounded-lg bg-red-950/50 border border-red-900/70 text-sm text-red-300">
      {message}
    </div>
  ) : null;

/** A neutral message, e.g. why the user was signed out. */
export const FormNotice: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div
      role="status"
      className="mb-4 px-3 py-2.5 rounded-lg bg-emerald-950/40 border border-emerald-900/60 text-sm text-emerald-200 flex items-start gap-2"
    >
      <Info className="w-4 h-4 mt-0.5 shrink-0" />
      <span>{message}</span>
    </div>
  ) : null;

/** Matches the backend's rule for new passwords. */
export const MIN_PASSWORD_LENGTH = 8;
