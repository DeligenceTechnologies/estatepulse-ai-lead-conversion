import React from 'react';

/**
 * The longer detail of a setting, folded under a short hint: the hint stays one or two sentences,
 * and every condition is still one click away.
 */
export const HowThisWorks: React.FC<{ children: React.ReactNode; label?: string; className?: string }> = ({
  children,
  label = 'How this works',
  className = '',
}) => (
  <details className={`text-2xs text-slate-500 leading-relaxed ${className}`}>
    <summary className="cursor-pointer select-none w-fit text-slate-400 hover:text-slate-200 underline underline-offset-2 decoration-slate-700">
      {label}
    </summary>
    <div className="mt-1.5 space-y-1">{children}</div>
  </details>
);
