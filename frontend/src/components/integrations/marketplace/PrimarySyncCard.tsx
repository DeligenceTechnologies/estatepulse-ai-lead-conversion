import React, { useState } from 'react';
import { AlertTriangle, CheckCheck, RefreshCw } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { primarySyncApi, type PrimarySyncView } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';
import { Badge, relativeTime } from './parts';

type Busy = 'retry' | 'off' | 'dismiss' | 'approve' | null;

const OFF = '';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Primary sync at the top of Integrations: a dropdown picks the one app that
 * keeps a copy of the organization's approved leads, then the card shows how
 * far it got, leads waiting for approval, and what failed.
 * Without integration.update it is read-only.
 */
export const PrimarySyncCard: React.FC<{
  view: PrimarySyncView;
  canEdit: boolean;
  onChoose: (connectionId: string | null) => void;
  onChanged: (view: PrimarySyncView) => void;
}> = ({ view, canEdit, onChoose, onChanged }) => {
  const [busy, setBusy] = useState<Busy>(null);
  const [confirming, setConfirming] = useState<'off' | 'approve' | null>(null);
  const p = view.primary;
  const waiting = view.awaitingApproval ?? { quick: 0, other: 0 };

  const act = async (kind: Exclude<Busy, null>, call: () => Promise<PrimarySyncView>, done?: string) => {
    setBusy(kind);
    try {
      const next = await call();
      if (done) toast.success(done);
      setConfirming(null);
      onChanged(next);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  if (view.candidates.length === 0 && !p && !view.legacyTwoWay) return null;

  // Picking another app opens the dialog (base, fields, consent); "Off" asks first.
  const onPick = (value: string) => {
    if (value === OFF) {
      if (p) setConfirming('off');
      return;
    }
    if (value !== p?.connectionId) onChoose(value);
  };

  const paused = Boolean(p?.error);
  const accountOf = (c: { providerName: string; accountName: string | null; accountEmail: string | null }) =>
    c.accountName || c.accountEmail ? `${c.providerName} · ${c.accountName ?? c.accountEmail}` : c.providerName;

  return (
    <section
      aria-label="Primary sync"
      className={`rounded-xl border px-4 py-3 space-y-3 ${paused ? 'border-amber-500/30 bg-amber-500/[0.03]' : 'border-slate-800 bg-slate-900/60'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-white">Primary sync</span>
            {!p ? <Badge tone="neutral">Off</Badge> : paused ? <Badge tone="warning">Paused</Badge> : <Badge tone="success">On</Badge>}
          </div>
          <p className="text-2xs text-slate-400">
            {p ? `Approved leads are copied to ${p.summary || p.providerName} and kept up to date.` : 'Pick one app to keep a live copy of your approved leads.'}
          </p>
        </div>

        <label className="flex items-center gap-2 text-2xs text-slate-400">
          <span className="shrink-0">Primary app</span>
          <Select
            aria-label="Primary app"
            value={p?.connectionId ?? OFF}
            disabled={!canEdit || busy !== null}
            onChange={(e) => onPick(e.target.value)}
            className="min-w-[14rem]"
          >
            <option value={OFF}>{p ? 'Off — stop syncing' : 'Choose an app…'}</option>
            {view.candidates.map((c) => (
              <option key={c.connectionId} value={c.connectionId}>
                {accountOf(c)}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {view.candidates.length === 0 && (
        <p className="text-2xs text-slate-500">Connect Airtable, HubSpot or Follow Up Boss below to use it here.</p>
      )}

      {view.legacyTwoWay && !p && (
        <Notice tone="warning" onDismiss={canEdit && busy === null ? () => void act('dismiss', primarySyncApi.dismissNotice) : undefined}>
          Two-way sync now runs through one primary app. Pick it above to keep your leads syncing.
        </Notice>
      )}

      {confirming === 'off' && p && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2">
          <span className="text-2xs text-slate-300">Stop syncing to {p.providerName}? Leads already there stay.</span>
          <div className="flex gap-1.5">
            <Button size="sm" variant="danger" loading={busy === 'off'} onClick={() => void act('off', primarySyncApi.disable, 'Primary sync is off.')}>
              Turn off
            </Button>
            <Button size="sm" variant="ghost" disabled={busy === 'off'} onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {p && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-slate-500">
          <span>
            <span className="text-slate-200 font-semibold tabular-nums">{p.counts.synced}</span> / {p.counts.eligible} synced
          </span>
          {p.counts.waiting > 0 && !paused && <span className="tabular-nums">{p.counts.waiting} syncing…</span>}
          {p.counts.failed > 0 && <span className="text-rose-300 tabular-nums">{p.counts.failed} failed</span>}
          {p.lastWrittenAt && <span>Last sync {relativeTime(p.lastWrittenAt)}</span>}
        </div>
      )}

      {p && waiting.quick > 0 && (
        <div className="rounded-lg border border-brand-500/25 bg-brand-500/5 px-3 py-2 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-2xs text-slate-200">
              <span className="font-semibold tabular-nums">{plural(waiting.quick, 'lead')}</span> imported from your apps {waiting.quick === 1 ? 'is' : 'are'} waiting
              for approval. Approve to sync them.
            </span>
            {canEdit && confirming !== 'approve' && (
              <Button size="sm" icon={<CheckCheck />} disabled={busy !== null} onClick={() => setConfirming('approve')}>
                Approve &amp; sync
              </Button>
            )}
          </div>
          {confirming === 'approve' && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-2xs text-slate-400">They also become ready for outreach, as if approved one by one.</span>
              <div className="flex gap-1.5">
                <Button
                  size="sm"
                  loading={busy === 'approve'}
                  onClick={() => void act('approve', primarySyncApi.approveWaiting, `${plural(waiting.quick, 'lead')} approved. Syncing now.`)}
                >
                  Approve {waiting.quick}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy === 'approve'} onClick={() => setConfirming(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {p && waiting.other > 0 && (
        <p className="text-2xs text-slate-500">
          {plural(waiting.other, 'lead')} {waiting.other === 1 ? 'needs' : 'need'} a check first (phone, DNC or duplicate). Approve them from the lead.
        </p>
      )}

      {paused && p && (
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

      {p && p.failures.length > 0 && (
        <details className="text-2xs">
          <summary className="cursor-pointer select-none text-rose-300">See why {plural(p.counts.failed, 'lead')} failed</summary>
          <ul className="mt-1.5 space-y-1 text-slate-400">
            {p.failures.map((f) => (
              <li key={f.leadId}>
                <span className="text-slate-200">{f.name}</span> — {f.reason} <span className="text-slate-500">({relativeTime(f.at)})</span>
              </li>
            ))}
          </ul>
          {!paused && canEdit && (
            <Button size="sm" variant="link" className="mt-1.5" loading={busy === 'retry'} disabled={busy !== null && busy !== 'retry'} onClick={() => void act('retry', primarySyncApi.retry, 'Trying again now.')}>
              Try again
            </Button>
          )}
        </details>
      )}

      {p && canEdit && (
        <div className="flex justify-end">
          <Button size="sm" variant="link" disabled={busy !== null} onClick={() => onChoose(p.connectionId)}>
            Fields &amp; settings
          </Button>
        </div>
      )}
    </section>
  );
};
