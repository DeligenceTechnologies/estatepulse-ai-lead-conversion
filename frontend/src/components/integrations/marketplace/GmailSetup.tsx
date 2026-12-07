import React, { useEffect, useState } from 'react';
import { Eye, Mail, Save } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type SetupResource } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';

interface PreviewDetail {
  from: string | null;
  contactable: boolean;
  lead: { name: string | null; email: string | null; phone: string | null; location: string | null };
}

const LOOKBACK_OPTIONS = [7, 14, 30, 60, 90] as const;
const MAX_QUERY = 300;

/**
 * Gmail lead import (optional: the mailbox works for Ask RealtyVA without it).
 * Pick a label, optionally narrow it with a Gmail search, preview, save. "Off"
 * stops importing. The server re-checks everything against the mailbox.
 */
export const GmailSetup: React.FC<{
  connection: IntegrationConnection;
  onSaved: (connection: IntegrationConnection) => void;
  onCancel: () => void;
}> = ({ connection, onSaved, onCancel }) => {
  const saved = connection.settings as { labelId?: string; query?: string; lookbackDays?: number };
  const [labels, setLabels] = useState<SetupResource[] | null>(null);
  const [labelId, setLabelId] = useState(saved.labelId ?? '');
  const [query, setQuery] = useState(saved.query ?? '');
  const [lookbackDays, setLookbackDays] = useState<number>(saved.lookbackDays ?? 30);
  const [preview, setPreview] = useState<SetupResource[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    integrationsApi
      .resources(connection.id, 'labels')
      .then((list) => {
        if (cancelled) return;
        setLabels(list);
        setLabelId((current) => (current && list.some((l) => l.id === current) ? current : ''));
      })
      .catch((e) => !cancelled && setError(messageFor(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [connection.id]);

  useEffect(() => setPreview(null), [labelId, query, lookbackDays]);

  const busy = saving || previewing;
  const on = Boolean(labelId);

  const runPreview = async () => {
    setPreviewing(true);
    setError(null);
    try {
      setPreview(await integrationsApi.resources(connection.id, 'preview', JSON.stringify({ labelId, query, lookbackDays })));
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setPreviewing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const updated = await integrationsApi.updateSettings(connection.id, on ? { labelId, query: query.trim(), lookbackDays } : { labelId: '' });
      toast.success(on ? 'Saved. Importing leads from Gmail.' : 'Lead import is off.');
      onSaved(updated);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const label = 'block text-2xs font-semibold uppercase tracking-wide text-slate-500 mb-1';
  const input = 'w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:border-emerald-500';

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-4">
      <div className="flex items-center gap-2 text-xs font-bold text-white">
        <Mail className="w-4 h-4 text-slate-400" /> Lead import
        <span className="font-normal text-slate-500">· optional</span>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor={`gmail-label-${connection.id}`}>
            Import emails from
          </label>
          <Select id={`gmail-label-${connection.id}`} value={labelId} disabled={loading || busy} onChange={(e) => setLabelId(e.target.value)}>
            <option value="">{loading ? 'Loading…' : 'Off'}</option>
            {(labels ?? []).map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </Select>
        </div>
        {on && (
          <div>
            <label className={label} htmlFor={`gmail-lookback-${connection.id}`}>
              Start from
            </label>
            <Select id={`gmail-lookback-${connection.id}`} value={String(lookbackDays)} disabled={busy} onChange={(e) => setLookbackDays(Number(e.target.value))}>
              {LOOKBACK_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  Last {d} days
                </option>
              ))}
            </Select>
          </div>
        )}
      </div>

      {on && (
        <div>
          <label className={label} htmlFor={`gmail-query-${connection.id}`}>
            Only matching (optional)
          </label>
          <input
            id={`gmail-query-${connection.id}`}
            value={query}
            maxLength={MAX_QUERY}
            disabled={busy}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="from:zillow.com OR from:realtor.com"
            className={input}
          />
        </div>
      )}

      {labelId === 'INBOX' && !query.trim() && <Notice tone="warning">Every Inbox sender becomes a lead. Pick a label or add a search.</Notice>}

      {preview && (
        <ul className="divide-y divide-slate-800 rounded-lg border border-slate-800">
          {preview.length === 0 && <li className="px-3 py-2 text-2xs text-slate-500">No matching emails yet.</li>}
          {preview.map((p) => {
            const d = p.detail as unknown as PreviewDetail;
            return (
              <li key={p.id} className="px-3 py-2 text-2xs">
                <div className="truncate text-white" title={p.name}>
                  {p.name}
                </div>
                {d.contactable ? (
                  <div className="truncate text-emerald-300">→ {[d.lead.name, d.lead.email, d.lead.phone, d.lead.location].filter(Boolean).join(' · ')}</div>
                ) : (
                  <div className="text-amber-300">→ Skipped: no email or phone</div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex items-center justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        {on && (
          <Button variant="ghost" size="sm" icon={<Eye />} onClick={() => void runPreview()} disabled={busy || loading} loading={previewing}>
            Preview
          </Button>
        )}
        <Button size="sm" icon={<Save />} onClick={() => void save()} disabled={busy || loading || query.length > MAX_QUERY} loading={saving}>
          Save
        </Button>
      </div>
    </div>
  );
};
