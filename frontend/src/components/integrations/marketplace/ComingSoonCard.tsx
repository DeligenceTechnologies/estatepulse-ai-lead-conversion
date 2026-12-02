import React from 'react';
import type { LucideIcon } from 'lucide-react';
import { IntegrationTile } from './parts';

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
 * grid stays even. The tagline shows on hover.
 */
export const ComingSoonCard: React.FC<{ integration: CustomIntegration }> = ({ integration }) => {
  const Icon = integration.icon;
  return (
    <IntegrationTile
      dashed
      logo={
        <span className="w-10 h-10 rounded-xl grid place-items-center bg-slate-800 text-slate-300 border border-slate-700/60 shrink-0">
          <Icon className="w-5 h-5" aria-hidden />
        </span>
      }
      name={integration.name}
      line="Coming soon"
      lineTitle={integration.tagline}
      tone="info"
    />
  );
};
