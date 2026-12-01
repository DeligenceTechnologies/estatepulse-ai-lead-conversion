import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { Check, Clock } from 'lucide-react';

export interface CustomIntegration {
  id: string;
  name: string;
  tagline: string;
  icon: LucideIcon;
  features: string[];
}

/**
 * A card for an integration EstatePulse builds itself (not through Nango) that
 * is not available on this build yet. Same footprint as ProviderCard so the
 * grid stays even.
 */
export const ComingSoonCard: React.FC<{ integration: CustomIntegration }> = ({ integration }) => {
  const Icon = integration.icon;
  return (
    <article className="relative h-full min-h-[11.5rem] flex flex-col rounded-2xl border border-dashed border-slate-700 bg-slate-900/50 p-4">
      <div className="flex items-start justify-between gap-3">
        <span className="w-11 h-11 rounded-xl grid place-items-center bg-gradient-to-br from-slate-700 to-slate-800 text-slate-200 border border-slate-700/60">
          <Icon className="w-5 h-5" aria-hidden />
        </span>
        <span className="inline-flex items-center gap-1 text-2xs font-semibold px-2 py-0.5 rounded-full border bg-sky-500/10 text-sky-300 border-sky-500/25">
          <Clock className="w-3 h-3" aria-hidden />
          Coming soon
        </span>
      </div>
      <div className="mt-3 min-w-0">
        <h3 className="text-sm font-bold text-white truncate">{integration.name}</h3>
        <p className="mt-0.5 text-xs text-slate-400 leading-relaxed line-clamp-2">{integration.tagline}</p>
      </div>
      <ul className="mt-3 space-y-1 list-none">
        {integration.features.map((f) => (
          <li key={f} className="flex items-start gap-1.5 text-2xs text-slate-500">
            <Check className="w-3 h-3 mt-0.5 shrink-0 text-slate-600" aria-hidden />
            <span>{f}</span>
          </li>
        ))}
      </ul>
    </article>
  );
};
