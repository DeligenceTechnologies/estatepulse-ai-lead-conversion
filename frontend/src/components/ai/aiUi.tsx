import React from 'react';
import type { AiKeyStatus, AiProvider } from '../../utils/aiKeysApi';

/** Small pieces shared by Settings › Ask RealtyVA and the AI Usage page. */

export const SHORT_PROVIDER: Record<string, string> = { claude: 'Anthropic', openai: 'OpenAI' };

export const KEY_PAGES: Record<AiProvider, { url: string; placeholder: string }> = {
  claude: { url: 'https://console.anthropic.com/settings/keys', placeholder: 'Paste your Anthropic API key (starts with sk-ant-)' },
  openai: { url: 'https://platform.openai.com/api-keys', placeholder: 'Paste your OpenAI API key (starts with sk-)' },
};

export const inputClass =
  'w-full h-9 rounded-lg bg-slate-950 border border-slate-800 px-3 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500/70 focus:ring-2 focus:ring-emerald-500/15 disabled:opacity-60 transition-colors';

/** A select with room for its own arrow: long model names are cut with … instead of running under it. */
export const selectClass = `${inputClass} cursor-pointer appearance-none pr-9 truncate`;

/** A card in Settings › Ask RealtyVA: a one-line header (icon, title, short hint, aside) and an optional body. */
export const SettingsSection: React.FC<{
  title: string;
  hint?: string;
  icon?: React.ReactNode;
  aside?: React.ReactNode;
  children?: React.ReactNode;
}> = ({ title, hint, icon, aside, children }) => (
  <section className="bg-slate-900/80 border border-slate-800 rounded-2xl overflow-hidden">
    <header className={`flex items-center justify-between gap-3 px-4 py-3 ${children ? 'border-b border-slate-800' : ''}`}>
      <div className="flex items-center gap-3 min-w-0">
        {icon && (
          <span className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0" aria-hidden>
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <h4 className="text-sm font-bold text-white">{title}</h4>
          {hint && <p className="text-2xs text-slate-400 truncate">{hint}</p>}
        </div>
      </div>
      {aside}
    </header>
    {children && <div className="p-4">{children}</div>}
  </section>
);

export const Label: React.FC<{ htmlFor?: string; children: React.ReactNode }> = ({ htmlFor, children }) => (
  <label htmlFor={htmlFor} className="block text-xs font-medium text-slate-400 mb-1.5">
    {children}
  </label>
);

export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  full,
  className = '',
}: {
  label: string;
  value: T;
  options: { value: T; label: string; disabled?: boolean; title?: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  full?: boolean;
  /** Extra classes for the group, e.g. a fixed height to line up with the controls beside it. */
  className?: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={`${full ? 'flex w-full' : 'inline-flex'} rounded-lg bg-slate-950/70 border border-slate-800 p-0.5 ${className}`}>
      {options.map((o) => {
        const on = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled || o.disabled}
            title={o.title}
            onClick={() => onChange(o.value)}
            className={`${full ? 'flex-1' : ''} rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-all disabled:cursor-not-allowed disabled:opacity-40 ${
              on ? 'bg-slate-800 text-white shadow-sm' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export const STATUS: Record<AiKeyStatus, { label: string; dot: string; text: string }> = {
  CONNECTED: { label: 'Connected', dot: 'bg-emerald-400', text: 'text-emerald-300' },
  INVALID: { label: 'Invalid', dot: 'bg-rose-400', text: 'text-rose-300' },
  ERROR: { label: 'Error', dot: 'bg-amber-400', text: 'text-amber-300' },
  UNTESTED: { label: 'Not checked', dot: 'bg-slate-500', text: 'text-slate-400' },
};

export const StatusPill: React.FC<{ status: AiKeyStatus; label?: string }> = ({ status, label }) => (
  <span className={`inline-flex items-center gap-1.5 rounded-full bg-slate-950/70 border border-slate-800 px-2.5 py-0.5 text-2xs font-semibold ${STATUS[status].text}`}>
    <span className={`w-1.5 h-1.5 rounded-full ${STATUS[status].dot}`} aria-hidden />
    {label ?? STATUS[status].label}
  </span>
);

export const ProviderAvatar: React.FC<{ provider: AiProvider; size?: 'sm' | 'md' }> = ({ provider, size = 'md' }) => (
  <span
    className={`${size === 'sm' ? 'w-7 h-7 rounded-lg text-xs' : 'w-10 h-10 rounded-xl text-sm'} flex items-center justify-center font-bold shrink-0 ${
      provider === 'claude' ? 'bg-orange-500/15 text-orange-300' : 'bg-slate-700/60 text-slate-100'
    }`}
    aria-hidden
  >
    {provider === 'claude' ? 'A' : 'O'}
  </span>
);
