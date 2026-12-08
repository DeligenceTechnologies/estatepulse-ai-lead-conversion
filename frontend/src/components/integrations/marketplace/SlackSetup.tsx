import React, { useCallback, useEffect, useState } from 'react';
import { BellRing, RefreshCw, Save, User } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { integrationsApi, type IntegrationConnection, type SetupResource } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { Select } from '../../common/Select';
import { Notice } from '../../calendar/shared/ui';

interface StoredAlerts {
  channels?: Record<string, { id?: string } | undefined>;
  dmAgents?: boolean;
}

/**
 * Slack alerts: which alert goes to which channel (or nowhere), and whether
 * agents get alerts about their own leads as a direct message. The alert
 * list and the channels come from the server; it re-checks every channel.
 */
export const SlackSetup: React.FC<{
  connection: IntegrationConnection;
  onSaved: (connection: IntegrationConnection) => void;
  onCancel: () => void;
}> = ({ connection, onSaved, onCancel }) => {
  const stored = ((connection.settings as { alerts?: StoredAlerts }).alerts ?? {}) as StoredAlerts;
  const [alerts, setAlerts] = useState<SetupResource[] | null>(null);
  const [channels, setChannels] = useState<SetupResource[] | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.entries(stored.channels ?? {}).map(([kind, ref]) => [kind, ref?.id ?? ''])),
  );
  const [dmAgents, setDmAgents] = useState(stored.dmAgents !== false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadChannels = useCallback(async () => {
    setChannels(null);
    try {
      setChannels(await integrationsApi.resources(connection.id, 'channels'));
    } catch (e) {
      setError(messageFor(e));
      setChannels([]);
    }
  }, [connection.id]);

  useEffect(() => {
    setError(null);
    void integrationsApi
      .resources(connection.id, 'alerts')
      .then(setAlerts)
      .catch((e) => {
        setError(messageFor(e));
        setAlerts([]);
      });
    void loadChannels();
  }, [connection.id, loadChannels]);

  const known = new Set((channels ?? []).map((c) => c.id));
  const setAll = (channelId: string) => setPicked(Object.fromEntries((alerts ?? []).map((a) => [a.id, channelId])));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const chosen = Object.fromEntries((alerts ?? []).map((a) => [a.id, picked[a.id] && known.has(picked[a.id]) ? picked[a.id] : null]));
      const updated = await integrationsApi.updateSettings(connection.id, { channels: chosen, dmAgents });
      toast.success('Slack alerts saved.');
      onSaved(updated);
    } catch (e) {
      setError(messageFor(e));
    } finally {
      setSaving(false);
    }
  };

  const loading = !alerts || !channels;
  const channelOptions = (channels ?? []).map((c) => (
    <option key={c.id} value={c.id}>
      #{c.name}
      {(c.detail as { private?: boolean } | undefined)?.private ? ' (private)' : ''}
    </option>
  ));

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs font-bold text-white">
          <BellRing className="w-4 h-4 text-slate-400" /> Slack alerts
        </div>
        <Button size="sm" variant="ghost" icon={<RefreshCw />} onClick={() => void loadChannels()} disabled={!channels || saving}>
          Refresh channels
        </Button>
      </div>
      <p className="text-2xs text-slate-500">
        Pick a channel for each alert, or leave it off. Channel posts show the lead’s name and what happened, never their phone, email or texts. A private
        channel shows up here after you invite the RealtyVA app to it in Slack.
      </p>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="flex flex-wrap items-center gap-2">
        <label className="text-2xs font-semibold uppercase tracking-wide text-slate-500" htmlFor={`slack-${connection.id}-all`}>
          Same channel for all
        </label>
        <div className="w-56">
          <Select id={`slack-${connection.id}-all`} className="w-full" value="" disabled={loading || saving} onChange={(e) => e.target.value && setAll(e.target.value === 'off' ? '' : e.target.value)}>
            <option value="">Choose…</option>
            <option value="off">Turn all off</option>
            {channelOptions}
          </Select>
        </div>
      </div>

      <ul className="divide-y divide-slate-800/80 rounded-lg border border-slate-800">
        {(alerts ?? []).map((a) => {
          const detail = a.detail as { description?: string; dm?: boolean } | undefined;
          const value = picked[a.id] ?? '';
          const missing = Boolean(value) && channels !== null && !known.has(value);
          return (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-white flex items-center gap-1.5">
                  {a.name}
                  {detail?.dm && (
                    <span title="Also goes to the lead’s agent as a DM, when agent DMs are on">
                      <User className="w-3 h-3 text-slate-500" />
                    </span>
                  )}
                </div>
                {detail?.description && <p className="text-2xs text-slate-500">{detail.description}</p>}
                {missing && <p className="text-2xs text-amber-200">The channel picked before is gone or no longer open to RealtyVA. Pick another.</p>}
              </div>
              <div className="w-56">
                <Select
                  className="w-full"
                  aria-label={`Channel for: ${a.name}`}
                  value={missing ? '' : value}
                  disabled={loading || saving}
                  onChange={(e) => setPicked((p) => ({ ...p, [a.id]: e.target.value }))}
                >
                  <option value="">{channels ? 'Off' : 'Loading channels…'}</option>
                  {channelOptions}
                </Select>
              </div>
            </li>
          );
        })}
      </ul>

      <label className="flex items-start gap-2 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-2 text-xs text-slate-300 cursor-pointer">
        <input type="checkbox" className="mt-0.5" checked={dmAgents} onChange={(e) => setDmAgents(e.target.checked)} disabled={saving} />
        <span>
          Send agents alerts about their own leads as a direct message (marked <User className="inline w-3 h-3 text-slate-500" />)
          <span className="block text-2xs text-slate-500">
            An agent is found by the email they sign in to RealtyVA with. Agents who are not in this Slack workspace are skipped.
          </span>
        </span>
      </label>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" icon={<Save />} onClick={() => void save()} disabled={loading || saving} loading={saving}>
          Save alerts
        </Button>
      </div>
    </div>
  );
};
