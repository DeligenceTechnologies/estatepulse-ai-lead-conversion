import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronRight, KeyRound, Loader2, Pause, Play, Plus, RefreshCw, SlidersHorizontal, Trash2, Webhook } from 'lucide-react';
import { toast } from 'react-toastify';
import { customWebhookApi, type CustomWebhook, type Delivery } from '../../../utils/customWebhookApi';
import { AUTH_LABEL, webhookStatus } from '../../../utils/customWebhookMapping';
import { confirmToast } from '../../../lib/toast';
import { Button } from '../../common/Button';
import { SheetError, SheetModal, errorText } from '../../common/SheetModal';
import { relativeTime } from '../marketplace/parts';
import { CopyField } from './CopyField';
import { formatDateTime } from '../../../lib/datetime';

const DELIVERY_LABEL: Record<Delivery['status'], { label: string; cls: string }> = {
  held: { label: 'Held', cls: 'text-sky-300' },
  processed: { label: 'Lead', cls: 'text-emerald-300' },
  skipped: { label: 'Skipped', cls: 'text-slate-400' },
  failed: { label: 'Failed', cls: 'text-rose-300' },
};

const outcomeText = (d: Delivery): string => {
  if (d.status === 'held') return d.heldReason === 'paused' ? 'Waiting: webhook paused' : 'Waiting for the mapping';
  if (d.status === 'skipped') return 'No phone or valid email under the mapping';
  if (d.status === 'failed') return d.errorMessage ?? 'Failed';
  return d.outcome === 'attached' ? 'Added to an existing lead' : 'New lead created';
};

const Deliveries: React.FC<{ webhookId: string }> = ({ webhookId }) => {
  const [rows, setRows] = useState<Delivery[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    customWebhookApi.deliveries(webhookId).then(setRows, (e) => setError(errorText(e)));
  }, [webhookId]);
  if (error) return <div className="text-2xs text-rose-300">{error}</div>;
  if (!rows) return <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-500" aria-label="Loading deliveries" />;
  if (rows.length === 0) return <div className="text-2xs text-slate-500">Nothing has arrived yet.</div>;
  return (
    <ul className="divide-y divide-slate-800/80 max-h-56 overflow-y-auto">
      {rows.map((d) => (
        <li key={d.id} className="py-1.5 flex items-start gap-2 text-2xs">
          <span className={`w-14 shrink-0 font-semibold ${DELIVERY_LABEL[d.status].cls}`}>{DELIVERY_LABEL[d.status].label}</span>
          <span className="flex-1 min-w-0 text-slate-300 break-words">
            {outcomeText(d)}
            {d.usedPreviousSecret && <span className="text-amber-300"> · signed with the previous secret</span>}
          </span>
          <span className="shrink-0 text-slate-500" title={formatDateTime(d.receivedAt)}>
            {relativeTime(d.receivedAt)}
          </span>
        </li>
      ))}
    </ul>
  );
};

const Row: React.FC<{
  webhook: CustomWebhook;
  canEdit: boolean;
  onMap: () => void;
  onChanged: (next: CustomWebhook | null) => void;
}> = ({ webhook: w, canEdit, onMap, onChanged }) => {
  const [busy, setBusy] = useState<null | 'pause' | 'resume' | 'rotate' | 'delete' | 'retry'>(null);
  const [open, setOpen] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const st = webhookStatus(w);

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    try {
      await fn();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const pause = () => run('pause', async () => onChanged(await customWebhookApi.pause(w.id)));
  const resume = () =>
    run('resume', async () => {
      const r = await customWebhookApi.resume(w.id);
      // The server waits a moment for the held deliveries, so most of the time they are already done here.
      const many = r.released !== 1;
      if (r.released > 0 && r.counts.held === 0) toast.success(`Resumed. The ${r.released} waiting deliver${many ? 'ies were' : 'y was'} processed.`);
      else if (r.released > 0) toast.success(`Resumed. ${r.released} waiting deliver${many ? 'ies are' : 'y is'} being processed. This can take a minute.`);
      else toast.success('Resumed. New deliveries are processed as they arrive.');
      onChanged(r);
    });
  const retry = () =>
    run('retry', async () => {
      const r = await customWebhookApi.retry(w.id);
      toast.success(r.released ? `Processing ${r.released} deliver${r.released === 1 ? 'y' : 'ies'}.` : 'Nothing is waiting.');
      onChanged(r);
    });
  const rotate = async () => {
    if (!(await confirmToast('Generate a new secret? The current one keeps working for 60 minutes so you can update the sending app.', 'Generate'))) return;
    void run('rotate', async () => {
      const r = await customWebhookApi.update(w.id, { rotateSecret: true });
      setNewSecret(r.newSecret);
      onChanged(r);
    });
  };
  const remove = async () => {
    if (!(await confirmToast(`Delete "${w.name}"? Its URL stops working immediately. Leads it already created are kept.`, 'Delete'))) return;
    void run('delete', async () => {
      await customWebhookApi.remove(w.id);
      toast.success('Webhook deleted.');
      onChanged(null);
    });
  };

  const needsMapping = w.status === 'listening' && w.counts.deliveries > 0;
  return (
    <div className={`rounded-xl border bg-slate-950/60 p-3 space-y-2.5 ${needsMapping || w.counts.failed ? 'border-amber-500/30' : 'border-slate-800'}`}>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-white truncate">{w.name}</div>
          <div className="text-2xs text-slate-500">
            {w.counts.leads} lead{w.counts.leads === 1 ? '' : 's'} · {w.counts.deliveries} deliver{w.counts.deliveries === 1 ? 'y' : 'ies'} · {AUTH_LABEL[w.auth.mode]}
            {w.lastDeliveryAt && ` · last ${relativeTime(w.lastDeliveryAt)}`}
          </div>
        </div>
        <span className={`text-2xs font-semibold px-2 py-0.5 rounded-full border shrink-0 ${st.cls}`}>{st.label}</span>
      </div>

      {w.webhookUrl ? (
        <CopyField label="Webhook URL" value={w.webhookUrl} />
      ) : (
        <div className="text-2xs text-amber-300">No public URL: the server’s PUBLIC_API_URL is not set.</div>
      )}
      {newSecret && (
        <div className="space-y-1.5">
          <CopyField label={w.auth.mode === 'basic' ? 'New password' : 'New secret'} value={newSecret} />
          <div className="text-2xs text-amber-200 flex items-start gap-1.5">
            <KeyRound className="w-3 h-3 mt-0.5 shrink-0" /> Shown once. The previous one keeps working for 60 minutes.
          </div>
        </div>
      )}

      {needsMapping && (
        <div className="text-2xs text-amber-300 flex items-start gap-1.5">
          <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
          {w.mapping.fields.length ? 'Mapped but not switched on yet: deliveries are on hold.' : 'A payload arrived. Map its fields to start creating leads.'}
        </div>
      )}
      {w.counts.held > 0 && w.status !== 'listening' && (
        <div className="text-2xs text-sky-300">{w.counts.held} deliver{w.counts.held === 1 ? 'y is' : 'ies are'} waiting.</div>
      )}
      {w.counts.failed > 0 && (
        <div className="text-2xs text-rose-300 flex items-start gap-1.5">
          <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
          {w.counts.failed} deliver{w.counts.failed === 1 ? 'y' : 'ies'} failed to process. Open Deliveries for the reason.
        </div>
      )}
      {w.lastRejected && (!w.lastDeliveryAt || w.lastRejected.at > w.lastDeliveryAt) && (
        <div className="text-2xs text-amber-300 flex items-start gap-1.5">
          <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
          A request was refused {relativeTime(w.lastRejected.at)}:{' '}
          {w.lastRejected.reason === 'signature_required' ? 'it did not carry the secret or signature.' : 'its secret or signature did not match.'}
        </div>
      )}
      {w.droppedCount > 0 && (
        <div className="text-2xs text-amber-300">{w.droppedCount} deliveries were dropped while too many were waiting.</div>
      )}

      {canEdit && (
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="secondary" icon={<SlidersHorizontal />} onClick={onMap} disabled={busy !== null}>
            {w.status === 'listening' ? (w.counts.deliveries ? 'Map fields' : 'Setup') : 'Edit mapping'}
          </Button>
          {w.status === 'active' && (
            <Button size="sm" variant="ghost" icon={<Pause />} onClick={() => void pause()} loading={busy === 'pause'} disabled={busy !== null}>
              Pause
            </Button>
          )}
          {w.status === 'paused' && (
            <Button size="sm" variant="ghost" icon={<Play />} onClick={() => void resume()} loading={busy === 'resume'} disabled={busy !== null}>
              Resume
            </Button>
          )}
          {w.status === 'active' && (w.counts.held > 0 || w.counts.failed > 0) && (
            <Button size="sm" variant="ghost" icon={<RefreshCw />} onClick={() => void retry()} loading={busy === 'retry'} disabled={busy !== null}>
              Process waiting
            </Button>
          )}
          {w.auth.mode !== 'none' && (
            <Button size="sm" variant="ghost" icon={<KeyRound />} onClick={() => void rotate()} loading={busy === 'rotate'} disabled={busy !== null}>
              Rotate secret
            </Button>
          )}
          <Button size="sm" variant="danger-soft" icon={<Trash2 />} onClick={() => void remove()} loading={busy === 'delete'} disabled={busy !== null}>
            Delete
          </Button>
        </div>
      )}

      <div>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex items-center gap-1 text-2xs font-semibold text-slate-400 hover:text-slate-200"
          aria-expanded={open}
        >
          {open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
          Deliveries
        </button>
        {open && (
          <div className="mt-1.5">
            <Deliveries webhookId={w.id} />
          </div>
        )}
      </div>
    </div>
  );
};

/** Every custom webhook of the organization, with what can be done to each. */
export const CustomWebhooksModal: React.FC<{
  canEdit: boolean;
  onClose: () => void;
  /** Open the wizard: null = a new webhook. */
  onOpenWizard: (webhookId: string | null) => void;
  /** Bumped by the parent when the wizard changed something. */
  refreshKey: number;
  onChanged: () => void;
}> = ({ canEdit, onClose, onOpenWizard, refreshKey, onChanged }) => {
  const [items, setItems] = useState<CustomWebhook[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    customWebhookApi.list().then(
      (list) => {
        setItems(list);
        setError(null);
      },
      (e) => setError(errorText(e)),
    );
  }, []);
  useEffect(load, [load, refreshKey]);

  const changed = (id: string) => (next: CustomWebhook | null) => {
    setItems((list) => (list ? (next ? list.map((w) => (w.id === id ? next : w)) : list.filter((w) => w.id !== id)) : list));
    onChanged();
  };

  return (
    <SheetModal
      title="Webhooks"
      subtitle="One URL per app, form or website. Map its fields once and every new entry becomes a lead."
      icon={<Webhook className="w-4 h-4 text-amber-400 mt-0.5 shrink-0" />}
      onClose={onClose}
    >
      {error && <SheetError message={error} />}
      {!items && !error && (
        <div className="flex items-center gap-2 text-xs text-slate-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading…
        </div>
      )}
      {items && items.length === 0 && (
        <div className="text-xs text-slate-400 bg-slate-950 border border-slate-800 rounded-xl p-4 leading-relaxed">
          No webhooks yet. Create one, paste its URL into your form tool, Zapier or website, and send a test entry.
        </div>
      )}
      {items && items.length > 0 && (
        <div className="space-y-2.5">
          {items.map((w) => (
            <Row key={w.id} webhook={w} canEdit={canEdit} onMap={() => onOpenWizard(w.id)} onChanged={changed(w.id)} />
          ))}
        </div>
      )}
      {canEdit && (
        <div className="flex justify-end">
          <Button icon={<Plus />} onClick={() => onOpenWizard(null)}>
            {items?.length ? 'Add another webhook' : 'Create a webhook'}
          </Button>
        </div>
      )}
    </SheetModal>
  );
};
