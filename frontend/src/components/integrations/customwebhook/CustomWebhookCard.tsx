import React from 'react';
import { Plus, Webhook } from 'lucide-react';
import { IntegrationTile } from '../marketplace/parts';
import { Button } from '../../common/Button';
import type { CustomWebhook } from '../../../utils/customWebhookApi';

/** The Custom Webhook tile on the Integrations grid. Same footprint as ProviderCard so the grid stays even. */
export const CustomWebhookCard: React.FC<{
  /** Null while loading or when the list could not be read. */
  webhooks: CustomWebhook[] | null;
  canEdit: boolean;
  onOpen: () => void;
  onCreate: () => void;
}> = ({ webhooks, canEdit, onOpen, onCreate }) => {
  const count = webhooks?.length ?? 0;
  const active = webhooks?.filter((w) => w.status === 'active').length ?? 0;
  const attention = webhooks?.some((w) => w.counts.failed > 0 || (w.status === 'listening' && w.counts.deliveries > 0)) ?? false;

  return (
    <IntegrationTile
      logo={
        <span className="w-10 h-10 rounded-xl grid place-items-center bg-amber-500/15 text-amber-300 border border-amber-500/30 shrink-0">
          <Webhook className="w-5 h-5" aria-hidden />
        </span>
      }
      name="Webhook"
      line={attention ? 'Needs attention' : count > 0 ? `${active} of ${count} on` : 'Any app, form or website'}
      tone={attention ? 'warning' : active > 0 ? 'success' : 'neutral'}
      action={
        count > 0 ? (
          <Button size="sm" variant="secondary" onClick={onOpen}>
            Manage
          </Button>
        ) : canEdit ? (
          <Button size="sm" variant="outline" icon={<Plus />} onClick={onCreate} disabled={webhooks === null}>
            Create
          </Button>
        ) : undefined
      }
      onOpen={onOpen}
      openLabel="Webhooks"
    />
  );
};
