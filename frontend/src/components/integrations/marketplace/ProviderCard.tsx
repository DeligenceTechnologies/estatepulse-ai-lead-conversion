import React from 'react';
import { ChevronRight, Plus, Server } from 'lucide-react';
import { Button } from '../../common/Button';
import type { MarketplaceProvider } from '../../../utils/integrationsApi';
import { IntegrationTile, IntegrationTileSkeleton, ProviderLogo } from './parts';

/** The tile's one status line: what the organization has, else whether it can be connected. */
function statusLine(p: MarketplaceProvider, categoryLabel: (id: string) => string) {
  if (p.connectionSummary === 'attention') return { tone: 'warning' as const, line: 'Needs attention' };
  if (p.connectionCount > 0) return { tone: 'success' as const, line: p.connectionCount === 1 ? 'Connected' : `${p.connectionCount} accounts connected` };
  const category = p.categories.slice(0, 1).map(categoryLabel)[0];
  if (p.readiness === 'ready') return { tone: 'brand' as const, line: category ?? 'Ready to connect' };
  if (p.readiness === 'configuration_required') return { tone: 'neutral' as const, line: 'Not set up', title: p.readinessMessage ?? undefined };
  return { tone: 'neutral' as const, line: 'Not yet supported', title: p.readinessMessage ?? undefined };
}

/** A compact tile: logo, name, status and one action. The details open on click. */
export const ProviderCard: React.FC<{
  provider: MarketplaceProvider;
  categoryLabel: (id: string) => string;
  canConnect: boolean;
  connecting: boolean;
  /** True while another connect window is open: this card's Connect waits. */
  connectBlocked: boolean;
  onOpen: () => void;
  onConnect: () => void;
  /** Nango operators only: add this provider's integration to Nango. */
  onSetup?: () => void;
}> = ({ provider, categoryLabel, canConnect, connecting, connectBlocked, onOpen, onConnect, onSetup }) => {
  const connected = provider.connectionCount > 0;
  const status = statusLine(provider, categoryLabel);

  const action = connected ? (
    <Button size="sm" variant="secondary" onClick={onOpen}>
      Manage
    </Button>
  ) : provider.readiness === 'ready' && canConnect ? (
    <Button size="sm" variant="outline" icon={<Plus />} onClick={onConnect} loading={connecting} disabled={connectBlocked && !connecting}>
      {connecting ? 'Connecting' : 'Connect'}
    </Button>
  ) : provider.readiness === 'configuration_required' && onSetup ? (
    <Button size="sm" variant="ghost" icon={<Server />} onClick={onSetup}>
      Set up
    </Button>
  ) : (
    <ChevronRight className="w-4 h-4 text-slate-600 group-hover:text-slate-400" aria-hidden />
  );

  return (
    <IntegrationTile
      logo={<ProviderLogo name={provider.name} logoUrl={provider.logoUrl} />}
      name={provider.name}
      line={status.line}
      lineTitle={status.title}
      tone={status.tone}
      action={action}
      onOpen={onOpen}
    />
  );
};

export const ProviderCardSkeleton = IntegrationTileSkeleton;
