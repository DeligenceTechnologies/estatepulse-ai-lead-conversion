import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Mic, ScrollText, Sparkles, Wallet } from 'lucide-react';
import { toast } from 'react-toastify';
import { useAssistant } from '../assistant/AssistantProvider';
import { messageFor } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { parseDollars } from '../../lib/numberInput';
import {
  getAssistantLog,
  getAssistantSettings,
  updateAssistantSettings,
  usd,
  type AssistantLogEntry,
  type AssistantSettings as Settings,
  type AssistantSettingsView,
} from '../../utils/assistantSettingsApi';
import { Button } from '../common/Button';
import { Switch } from '../views/VoicemailCard';
import { SettingsSection as Section } from '../ai/aiUi';
import { AiConnectionSettings } from './AiConnectionSettings';

/** The server's ceiling for the office limit (MAX_MONTHLY_LIMIT_USD in assistant-settings.service.ts). */
const MAX_LIMIT_USD = 100_000;

const STATUS: Record<AssistantLogEntry['status'], { label: string; className: string }> = {
  executed: { label: 'Done', className: 'text-emerald-300' },
  proposed: { label: 'Waiting', className: 'text-amber-300' },
  executing: { label: 'Running', className: 'text-slate-300' },
  rejected: { label: 'Canceled', className: 'text-slate-400' },
  expired: { label: 'Expired', className: 'text-slate-400' },
  failed: { label: 'Failed', className: 'text-rose-300' },
};

/**
 * Settings > Ask RealtyVA, everything about the assistant in one tab: the owner's switch for the
 * whole office and who may use it, which AI answers (RealtyVA's or the office's own key), this
 * month's spend with the monthly limit, the microphone, and a log of everything it did. Anyone
 * with organization.view can look; changing needs assistant.manage, which the server checks.
 */
export const AssistantSettings: React.FC = () => {
  const [view, setView] = useState<AssistantSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<keyof Settings | null>(null);
  const [limit, setLimit] = useState('');
  // The chat on every page reads these switches once; tell it when one changes, so it does not need a reload.
  const { refreshStatus } = useAssistant();

  useEffect(() => {
    getAssistantSettings()
      .then((v) => {
        setView(v);
        setLimit(v.settings.monthlyLimitUsd === null ? '' : String(v.settings.monthlyLimitUsd));
      })
      .catch((e) => setError(messageFor(e)));
  }, []);

  if (error) return <p className="text-sm text-rose-300">{error}</p>;
  if (!view) return <Loader2 className="w-5 h-5 animate-spin text-slate-500" aria-label="Loading" />;

  const save = async (key: keyof Settings, patch: Partial<Settings>, done: string): Promise<void> => {
    setSaving(key);
    try {
      const next = await updateAssistantSettings(patch);
      setView(next);
      setLimit(next.settings.monthlyLimitUsd === null ? '' : String(next.settings.monthlyLimitUsd));
      refreshStatus();
      toast.success(done);
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setSaving(null);
    }
  };

  const { settings, usage, canEdit } = view;
  // Read from the text here, "$1,000" included: a number box hands back "" for that in Firefox and
  // Safari, which saved as "no limit". Empty is the one way to mean no limit.
  const limitEmpty = limit.trim() === '';
  const limitValue = limitEmpty ? null : parseDollars(limit);
  const limitValid = limitEmpty || (limitValue !== null && limitValue >= 1 && limitValue <= MAX_LIMIT_USD);
  const limitChanged = limitValue !== settings.monthlyLimitUsd;

  return (
    <div className="space-y-3">
      {!view.serverEnabled && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          Ask RealtyVA is not available on your account yet. These settings apply once it is.
        </div>
      )}

      <Section
        title="Ask RealtyVA"
        hint={settings.enabled ? 'On for everyone in your office.' : 'Off for the whole office.'}
        icon={<Sparkles className="w-4 h-4" />}
        aside={
          <Switch
            id="assistant-enabled"
            on={settings.enabled}
            disabled={!canEdit || saving !== null}
            onChange={(on) => void save('enabled', { enabled: on }, on ? 'The assistant is on for your office.' : 'The assistant is off for your office.')}
            label={settings.enabled ? 'On' : 'Off'}
          />
        }
      >
        {view.rolesWithAccess ? <WhoCanUse roles={view.rolesWithAccess} /> : undefined}
      </Section>

      <AiConnectionSettings />

      <AssistantSpend view={view}>
        <div className="mt-4 pt-3 border-t border-slate-800 flex flex-wrap items-center gap-2">
          <label htmlFor="assistant-limit" className="text-xs font-medium text-slate-300 mr-1">
            Monthly limit
          </label>
          <span className="text-sm text-slate-400">$</span>
          <input
            id="assistant-limit"
            type="text"
            inputMode="decimal"
            value={limit}
            disabled={!canEdit}
            onChange={(e) => setLimit(e.target.value)}
            placeholder={(usage.planBudgetMicros / 1_000_000).toFixed(0)}
            aria-label="Monthly limit in US dollars"
            className="w-28 h-8 rounded-lg bg-slate-950 border border-slate-700 px-2.5 text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-emerald-500 disabled:opacity-60"
          />
          <span className="text-2xs text-slate-500">
            Leave empty to use {allowanceName(usage)}, {usd(usage.planBudgetMicros)}.
          </span>
          {canEdit && limitChanged && (
            <Button size="sm" disabled={!limitValid} loading={saving === 'monthlyLimitUsd'} onClick={() => void save('monthlyLimitUsd', { monthlyLimitUsd: limitValue }, 'Monthly limit saved.')}>
              Save
            </Button>
          )}
        </div>
        {!limitValid && (
          <p className="mt-2 text-xs text-rose-300">
            {limitValue === null
              ? 'Enter an amount in dollars, like 50 or 1,000, or leave it empty.'
              : `Enter an amount from $1 to $${MAX_LIMIT_USD.toLocaleString('en-US')}, or leave it empty.`}
          </p>
        )}
        {limitValue !== null && limitValid && limitValue * 1_000_000 > usage.planBudgetMicros && (
          <p className="mt-2 text-xs text-slate-400">Above {allowanceName(usage)}, so {usd(usage.planBudgetMicros)} still applies.</p>
        )}
      </AssistantSpend>

      <Section
        title="Microphone"
        hint="Speak instead of typing. Your browser turns speech into text; RealtyVA receives only the text."
        icon={<Mic className="w-4 h-4" />}
        aside={
          <Switch
            id="assistant-voice"
            on={settings.voiceEnabled}
            disabled={!canEdit || saving !== null}
            onChange={(on) => void save('voiceEnabled', { voiceEnabled: on }, on ? 'Microphone on.' : 'Microphone off.')}
            label={settings.voiceEnabled ? 'On' : 'Off'}
          />
        }
      />

      <AssistantLog retentionDays={view.chatRetentionDays} />
    </div>
  );
};

/** Who may use the assistant: every member has it, so there is nothing to set on the Roles screen. */
export const WhoCanUse: React.FC<{ roles?: string[] }> = ({ roles }) => {
  if (!roles) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <span className="text-slate-400">Who can use it:</span>
      <span className="font-medium text-slate-200">Everyone in your office{roles.length > 0 ? ` (${roles.join(', ')})` : ''}.</span>
      <span className="basis-full text-slate-500">Each person sees only the leads they are allowed to see. Only an owner can edit or assign leads, or start and pause outreach, through it. Everyone else can ask questions and add notes.</span>
    </div>
  );
};

/** Which allowance an office is on, in words. */
const allowanceName = (usage: AssistantSettingsView['usage']) => (usage.adminBudgetMicros != null ? 'the allowance RealtyVA set for your office' : "your plan's allowance");

const LIMIT_HINT: Record<'plan' | 'default' | 'admin' | 'office', string> = {
  plan: "Your plan's allowance applies.",
  default: "Your plan's allowance applies.",
  admin: 'The allowance RealtyVA set for your office applies.',
  office: 'Your office limit applies.',
};

/** This month's spend against the limit, and what a question costs on average. */
export const AssistantSpend: React.FC<{ view: AssistantSettingsView; children?: React.ReactNode }> = ({ view, children }) => {
  const { usage } = view;
  const share = usage.budgetMicros > 0 ? Math.min(1, usage.usedMicros / usage.budgetMicros) : 0;
  const average = usage.requests > 0 ? usage.usedMicros / usage.requests : null;
  return (
    <Section title="This month" icon={<Wallet className="w-4 h-4" />} hint={`Resets on the 1st. ${LIMIT_HINT[usage.budgetSource ?? (usage.officeLimitMicros === null ? 'plan' : 'office')]}`}>
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <span className="font-bold text-white">
          {usd(usage.usedMicros)} <span className="font-normal text-slate-400">of {usd(usage.budgetMicros)}</span>
        </span>
        <span className="text-xs text-slate-500">
          {usage.requests} question{usage.requests === 1 ? '' : 's'}
          {average !== null ? ` · about ${usd(average)} each` : ''}
        </span>
      </div>
      <div className="mt-2 h-2 rounded-full bg-slate-800 overflow-hidden" role="progressbar" aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100} aria-label="Share of the monthly limit spent">
        <div className={`h-full rounded-full ${share >= 1 ? 'bg-rose-500' : share >= 0.8 ? 'bg-amber-400' : 'bg-emerald-500'}`} style={{ width: `${share * 100}%` }} />
      </div>
      {children}
    </Section>
  );
};

/** Everything the assistant looked up or changed, newest first, from chats not yet deleted. */
const AssistantLog: React.FC<{ retentionDays?: number }> = ({ retentionDays }) => {
  const [entries, setEntries] = useState<AssistantLogEntry[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    getAssistantLog()
      .then((r) => {
        setEntries(r.entries);
        setCursor(r.nextCursor);
      })
      .catch(() => setEntries([]));
  }, []);

  const more = async (): Promise<void> => {
    if (!cursor) return;
    setLoading(true);
    try {
      const r = await getAssistantLog(cursor);
      setEntries((e) => [...(e ?? []), ...r.entries]);
      setCursor(r.nextCursor);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Section
      title="Activity log"
      hint={`Every look-up and change it made, and who asked${retentionDays ? `. Last ${retentionDays} days` : ''}.`}
      icon={<ScrollText className="w-4 h-4" />}
    >
      {entries === null ? (
        <Loader2 className="w-4 h-4 animate-spin text-slate-500" aria-label="Loading" />
      ) : entries.length === 0 ? (
        <p className="text-xs text-slate-500">Nothing yet.</p>
      ) : (
        <AssistantLogTable entries={entries} />
      )}
      {cursor && (
        <Button variant="link" onClick={() => void more()} disabled={loading}>
          {loading ? 'Loading…' : 'Show more'}
        </Button>
      )}
    </Section>
  );
};

export const AssistantLogTable: React.FC<{ entries: AssistantLogEntry[] }> = ({ entries }) => (
  <div className="overflow-x-auto -mx-1">
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-2xs uppercase tracking-wide text-slate-500">
          <th className="px-1 py-1.5 font-bold">When</th>
          <th className="px-1 py-1.5 font-bold">Who</th>
          <th className="px-1 py-1.5 font-bold">What</th>
          <th className="px-1 py-1.5 font-bold">Result</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-800">
        {entries.map((e) => (
          <tr key={e.id} className="align-top">
            <td className="px-1 py-1.5 whitespace-nowrap text-slate-400">{formatDateTime(e.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
            <td className="px-1 py-1.5 whitespace-nowrap text-slate-300">{e.user ?? 'Former member'}</td>
            <td className="px-1 py-1.5 text-slate-200">
              {e.what}
              {e.tier === 'write' && <span className="ml-1.5 text-2xs text-slate-500">change</span>}
              {e.error && e.status === 'failed' && <span className="block text-2xs text-slate-500">{e.error}</span>}
            </td>
            <td className={`px-1 py-1.5 whitespace-nowrap font-semibold ${STATUS[e.status].className}`}>{STATUS[e.status].label}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
