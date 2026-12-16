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
 * A card for an integration RealtyVA builds itself (not through Nango) that
 * is not available on this build yet. Same footprint as ProviderCard so the
 * grid stays even. The tagline shows on hover.
 */
export const ComingSoonCard: React.FC<{ integration: CustomIntegration }> = ({ integration }) => {
  const Icon = integration.icon;
  return (
    <IntegrationTile
      dashed
      logo={
        <span className="w-10 h-10 grid place-items-center text-slate-300 shrink-0">
          <Icon className="w-7 h-7" aria-hidden />
        </span>
      }
      name={integration.name}
      line="Coming soon"
      lineTitle={integration.tagline}
      tone="info"
    />
  );
};
