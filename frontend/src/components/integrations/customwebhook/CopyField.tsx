import React, { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { IconButton } from '../../common/Button';

/** A read-only value with a copy button: a webhook URL, a secret shown once. */
export const CopyField: React.FC<{ label: string; value: string; mono?: boolean }> = ({ label, value, mono = true }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked (insecure origin, permissions): the value is still selectable.
    }
  };
  return (
    <div className="space-y-1">
      <div className="text-xs text-slate-400 font-medium">{label}</div>
      <div className="flex items-center gap-2 bg-slate-950 border border-slate-800 rounded-lg pl-3 pr-1 py-1">
        <input
          readOnly
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          className={`flex-1 min-w-0 bg-transparent text-xs text-slate-100 focus:outline-none ${mono ? 'font-mono' : ''}`}
          aria-label={label}
        />
        <IconButton size="sm" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy()} icon={copied ? <Check className="text-emerald-400" /> : <Copy />} />
      </div>
    </div>
  );
};
