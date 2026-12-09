import React, { useState } from 'react';
import { AlertTriangle, Power, RefreshCw, Repeat } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { primarySyncApi, type PrimarySyncView } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Notice } from '../../calendar/shared/ui';
import { Badge, relativeTime } from './parts';

/**
 * Primary sync at the top of Integrations: which app keeps an up-to-date copy
 * of the organization's approved leads, how far syncing has got, and what failed.
 * Without integration.update it is read-only.
 */
export const PrimarySyncCard: React.FC<{
  view: PrimarySyncView;
  canEdit: boolean;
  onChoose: (connectionId: string | null) => void;
  onChanged: (view: PrimarySyncView) => void;
}> = ({ view, canEdit, onChoose, onChanged }) => {
  const [busy, setBusy] = useState<'retry' | 'off' | 'dismiss' | null>(null);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const p = view.primary;

  const act = async (kind: 'retry' | 'off' | 'dismiss', call: () => Promise<PrimarySyncView>, done?: string) => {
    setBusy(kind);
    try {
      const next = await call();
      if (done) toast.success(done);
      setConfirmingOff(false);
      onChanged(next);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  if (!p) {
    if (view.legacyTwoWay) {
      return (
        <Notice tone="warning" onDismiss={canEdit && busy === null ? () => void act('dismiss', primarySyncApi.dismissNotice) : undefined}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              Two-way sync has changed. Now one app, your primary sync app, keeps an up-to-date copy of your approved leads. Choose it to keep your leads
              syncing. Your other apps keep importing leads as before.
            </span>
            {canEdit && view.candidates.length > 0 && (
              <Button size="sm" onClick={() => onChoose(null)}>
                Choose app
              </Button>
            )}
          </div>
        </Notice>
      );
    }
    if (view.candidates.length === 0) return null;
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white">Primary sync</span>
              <Badge tone="neutral">Not set up</Badge>
            </div>
            <p className="text-2xs text-slate-400">
              Keep an up-to-date copy of your approved leads in Airtable, HubSpot or Follow Up Boss, so your team can work them where they already are.
            </p>
          </div>
        </div>
        {canEdit && (
          <Button size="sm" variant="outline" onClick={() => onChoose(null)}>
            Set up
          </Button>
        )}
      </div>
    );
  }

  const account = p.accountName ?? p.accountEmail;
  const paused = Boolean(p.error);

  return (
    <section
      aria-label="Primary sync"
      className={`rounded-xl border px-4 py-3 space-y-3 ${paused ? 'border-amber-500/30 bg-amber-500/[0.03]' : 'border-slate-800 bg-slate-900/60'}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2 min-w-0">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-white">Primary sync</span>
              {paused ? <Badge tone="warning">Paused</Badge> : <Badge tone="success">On</Badge>}
            </div>
            <p className="text-2xs text-slate-400 truncate">
              {p.providerName}
              {account ? ` · ${account}` : ''} · {p.summary}
            </p>
            <p className="text-2xs text-slate-500 mt-0.5 flex flex-wrap gap-x-3">
              <span>
                <span className="text-slate-300 font-semibold tabular-nums">{p.counts.synced}</span> of {p.counts.eligible} approved leads synced
              </span>
              {p.counts.waiting > 0 && <span className="tabular-nums">{p.counts.waiting} waiting to sync</span>}
              {p.counts.failed > 0 && <span className="text-rose-300 tabular-nums">{p.counts.failed} could not sync</span>}
              {p.lastWrittenAt && <span>Last synced {relativeTime(p.lastWrittenAt)}</span>}
            </p>
          </div>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            {confirmingOff ? (
              <>
                <Button size="sm" variant="danger" icon={<Power />} loading={busy === 'off'} onClick={() => void act('off', primarySyncApi.disable, `Primary sync is off. Leads already in ${p.providerName} stay there.`)}>
                  Turn off
                </Button>
                <Button size="sm" variant="ghost" disabled={busy === 'off'} onClick={() => setConfirmingOff(false)}>
                  Keep syncing
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" icon={<Repeat />} disabled={busy !== null} onClick={() => onChoose(p.connectionId)}>
                  Change
                </Button>
                <Button size="sm" variant="ghost" icon={<Power />} disabled={busy !== null} onClick={() => setConfirmingOff(true)}>
                  Turn off
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {confirmingOff && (
        <p className="text-2xs text-slate-400">
          Stop sending leads to {p.providerName}? Leads already there stay as they are, and nothing is deleted. Importing leads from it is not affected.
        </p>
      )}

      {paused && (
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex items-start gap-2 text-2xs text-amber-200 min-w-0">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span>{p.error}</span>
          </div>
          {canEdit && (
            <Button size="sm" variant="secondary" icon={<RefreshCw />} loading={busy === 'retry'} disabled={busy !== null && busy !== 'retry'} onClick={() => void act('retry', primarySyncApi.retry, 'Trying again now.')}>
              Try again
            </Button>
          )}
        </div>
      )}

      {p.failures.length > 0 && (
        <details className="text-2xs">
          <summary className="cursor-pointer select-none text-rose-300">
            {p.counts.failed} {p.counts.failed === 1 ? 'lead' : 'leads'} could not be synced. See why
          </summary>
          <ul className="mt-1.5 space-y-1 text-slate-400">
            {p.failures.map((f) => (
              <li key={f.leadId}>
                <span className="text-slate-200">{f.name}</span> — {f.reason} <span className="text-slate-500">({relativeTime(f.at)})</span>
              </li>
            ))}
          </ul>
          {!paused && canEdit && (
            <Button
              size="sm"
              variant="link"
              className="mt-1.5"
              loading={busy === 'retry'}
              disabled={busy !== null && busy !== 'retry'}
              onClick={() => void act('retry', primarySyncApi.retry, 'Trying again now.')}
            >
              Try these leads again
            </Button>
          )}
        </details>
      )}
    </section>
  );
};
