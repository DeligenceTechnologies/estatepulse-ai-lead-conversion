import React, { useState } from 'react';
import { AlertTriangle, KeyRound, RefreshCw, Settings2, Unlink } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { integrationsApi, isSyncActive, type IntegrationConnection } from '../../../utils/integrationsApi';
import { Button } from '../../common/Button';
import { AirtableSetup } from './AirtableSetup';
import { CalendarSetup } from './CalendarSetup';
import { GmailSetup } from './GmailSetup';
import { GoogleFormsSetup } from './GoogleFormsSetup';
import { GoogleSheetsSetup } from './GoogleSheetsSetup';
import { HubSpotSetup } from './HubSpotSetup';
import { SlackChannelAssistantPanel } from './SlackChannelAssistantPanel';
import { SlackMembersPanel } from './SlackMembersPanel';
import { SlackSetup } from './SlackSetup';
import { JotformSetup, TallySetup, TypeformSetup } from './TallySetup';
import { CallPlanPanel } from './CallPlanPanel';
import { Badge, ConnectionStatusBadge, describeRun, relativeTime } from './parts';

/**
 * Provider-specific setup screens, by Nango provider name. HubSpot's is
 * optional (extra field mapping): it imports as soon as it is connected.
 */
const SETUP_PANELS: Partial<Record<string, React.FC<{ connection: IntegrationConnection; onSaved: (c: IntegrationConnection) => void; onCancel: () => void }>>> = {
  airtable: AirtableSetup,
  'cal-com-v2': CalendarSetup,
  calendly: CalendarSetup,
  'google-forms': GoogleFormsSetup,
  'google-mail': GmailSetup,
  'google-sheet': GoogleSheetsSetup,
  hubspot: HubSpotSetup,
  jotform: JotformSetup,
  slack: SlackSetup,
  tally: TallySetup,
  typeform: TypeformSetup,
};

/** One connected account, with everything that can be done to it. Other accounts of the provider are unaffected. */
export const ConnectionRow: React.FC<{
  connection: IntegrationConnection;
  index: number;
  canEdit: boolean;
  reconnecting: boolean;
  connectBusy: boolean;
  onReconnect: () => void;
  onChanged: () => void;
  /** Opens the primary sync dialog with this account chosen. */
  onMakePrimary?: () => void;
}> = ({ connection: c, index, canEdit, reconnecting, connectBusy, onReconnect, onChanged, onMakePrimary }) => {
  const [confirming, setConfirming] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  // Disconnecting is its own permission (integration.disconnect); connecting and setting up need integration.connect.
  const canDisconnect = useAuth().can('integration.disconnect');
  const [syncing, setSyncing] = useState(false);
  const Setup = SETUP_PANELS[c.provider];
  const needsSetup = Boolean(c.setup && !c.setup.complete);
  // The primary app works without an import of its own (an Airtable base may hold only the RealtyVA copy).
  const importOptional = needsSetup && c.isPrimary;
  // Gmail works for Ask RealtyVA without a label; with none chosen there is nothing to sync.
  const importOff = c.provider === 'google-mail' && !((c.settings ?? {}) as { labelId?: string }).labelId;
  const [settingUp, setSettingUp] = useState(needsSetup && !importOptional && c.status === 'connected');
  const active = isSyncActive(c.latestRun);
  const broken = c.status === 'reauth_required' || c.status === 'error';
  // Slack posts alerts; it has nothing to sync and no leads to keep.
  const messaging = c.provider === 'slack';
  // Accounts connected before RealtyVA asked for chosen files only must reconnect once before another file can be chosen.
  const googleFile = c.provider === 'google-sheet' || c.provider === 'google-forms';

  const title = c.accountName ?? c.accountEmail ?? `${c.providerName} account ${index + 1}`;

  const sync = async () => {
    setSyncing(true);
    try {
      const { created } = await integrationsApi.sync(c.id);
      toast.info(created ? `Sync started for ${title}.` : 'A sync is already running for this account.');
      onChanged();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSyncing(false);
    }
  };

  const disconnect = async () => {
    setDisconnecting(true);
    try {
      await integrationsApi.disconnect(c.id);
      toast.success(messaging ? `${title} disconnected.` : `${title} disconnected. Leads stay.`);
      onChanged();
    } catch (e) {
      toast.error(messageFor(e));
      setDisconnecting(false);
      setConfirming(false);
    }
  };

  const run = c.latestRun;
  const runLine =
    run && run.status === 'failed'
      ? { tone: 'text-rose-300', text: `Last sync failed: ${run.errorMessage ?? 'unknown error'}` }
      : run && run.status === 'succeeded'
        ? { tone: 'text-slate-400', text: `Last sync ${relativeTime(run.finishedAt)} — ${describeRun(run)}` }
        : run && active
          ? { tone: 'text-sky-300', text: run.stats.fetched ? `${run.stats.fetched} records read so far…` : run.errorMessage ?? 'Waiting for a worker…' }
          : null;

  return (
    <li className={`rounded-xl border p-4 space-y-3 ${broken ? 'border-amber-500/30 bg-amber-500/[0.03]' : 'border-slate-800 bg-slate-950/40'}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-semibold text-white truncate" title={title}>
              {title}
            </span>
            <ConnectionStatusBadge connection={c} />
            {c.isPrimary ? (
              <Badge tone="brand" title="Primary sync: your approved leads are sent to this account and kept up to date.">
                Primary
              </Badge>
            ) : (
              c.canBePrimary &&
              !needsSetup &&
              c.status === 'connected' && (
                <Badge tone="neutral" title="Leads are imported from this account. Changes made in RealtyVA are not sent back to it.">
                  Import only
                </Badge>
              )
            )}
          </div>
          <div className="mt-0.5 text-2xs text-slate-500 flex flex-wrap gap-x-3 gap-y-0.5">
            {c.accountEmail && c.accountEmail !== title && <span>{c.accountEmail}</span>}
            {c.setup?.summary && <span>{c.setup.summary}</span>}
            <span>Connected {relativeTime(c.connectedAt)}</span>
            {!messaging && !importOff && <span>Last synced {relativeTime(c.lastSyncedAt)}</span>}
          </div>
        </div>

        {canEdit && (
          <div className="flex flex-wrap items-center gap-1.5">
            {broken && (
              <Button size="sm" icon={<KeyRound />} onClick={onReconnect} loading={reconnecting} disabled={connectBusy && !reconnecting}>
                Reconnect
              </Button>
            )}
            {/* Slack and Google ask again for their permissions here when RealtyVA changes them, keeping the settings. */}
            {!broken && (messaging || googleFile) && c.status === 'connected' && (
              <Button
                size="sm"
                variant="ghost"
                icon={<KeyRound />}
                onClick={onReconnect}
                loading={reconnecting}
                disabled={connectBusy && !reconnecting}
                title={
                  messaging
                    ? 'Sign in to Slack again, for example after RealtyVA asks for a new permission. Settings stay.'
                    : 'Sign in to Google again, for example when choosing a file asks for it. Then choose your file again so RealtyVA can open it. Settings stay.'
                }
              >
                Reconnect
              </Button>
            )}
            {onMakePrimary && c.canBePrimary && !c.isPrimary && c.status === 'connected' && (
              <Button size="sm" variant="ghost" onClick={onMakePrimary} title="Use this account for primary sync: send your approved leads here and keep them up to date.">
                Make primary
              </Button>
            )}
            {Setup && c.status === 'connected' && !settingUp && (
              <Button size="sm" variant="outline" icon={<Settings2 />} onClick={() => setSettingUp(true)}>
                {importOptional ? 'Import a table' : needsSetup ? 'Set up' : c.provider === 'hubspot' ? 'Map fields' : messaging ? 'Alerts' : c.provider === 'google-mail' ? 'Lead import' : 'Change'}
              </Button>
            )}
            {/* Only providers that import leads sync; Cal.com is synced by the calendar module itself. */}
            {c.status === 'connected' && !needsSetup && !importOff && (c.canSync || active) && (
              <Button size="sm" variant="secondary" icon={<RefreshCw className={active ? 'animate-spin' : ''} />} onClick={() => void sync()} loading={syncing} disabled={active || !c.canSync}>
                {active ? 'Syncing' : 'Sync now'}
              </Button>
            )}
            {!canDisconnect ? null : confirming ? (
              <>
                <Button size="sm" variant="danger" icon={<Unlink />} onClick={() => void disconnect()} loading={disconnecting}>
                  Disconnect
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirming(false)} disabled={disconnecting}>
                  Keep
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" icon={<Unlink />} onClick={() => setConfirming(true)} aria-label={`Disconnect ${title}`}>
                Disconnect
              </Button>
            )}
          </div>
        )}
      </div>

      {confirming && (
        <p className="text-2xs text-slate-400">
          {messaging ? `Stop posting RealtyVA alerts to ${title}?` : `Stop syncing ${title}? Imported leads stay.`}
        </p>
      )}

      {broken && c.lastError?.message && (
        <div className="flex items-start gap-2 text-2xs text-amber-200">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{c.lastError.message}</span>
        </div>
      )}

      {!broken && needsSetup && !settingUp && c.setup?.missing && !importOptional && <p className="text-2xs text-amber-200">{c.setup.missing}</p>}
      {!broken && importOptional && !settingUp && (
        <p className="text-2xs text-slate-400">Your approved leads are synced to this account. To also import leads from one of its other tables, set one up.</p>
      )}

      {runLine && <p className={`text-2xs ${runLine.tone}`}>{runLine.text}</p>}
      {/* When this app's leads are called: the ones waiting for the go-ahead, and what happens to the next one. */}
      {c.calling && c.status === 'connected' && !needsSetup && !importOff && !messaging && !settingUp && (
        <CallPlanPanel connection={c} syncing={active} onChanged={onChanged} />
      )}

      {c.status === 'connected' && messaging && <SlackChannelAssistantPanel connection={c} canEdit={canEdit} onChanged={onChanged} />}
      {/* The workspace is the office's (this card); the people in it each link their own Slack account. */}
      {messaging && c.status !== 'disconnected' && <SlackMembersPanel canEdit={canEdit} />}

      {Setup && settingUp && canEdit && c.status === 'connected' && (
        <Setup
          connection={c}
          onSaved={() => {
            setSettingUp(false);
            onChanged();
          }}
          onCancel={() => setSettingUp(false)}
        />
      )}
    </li>
  );
};
