import React, { useEffect, useId, useState } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, Coins, ExternalLink, Eye, EyeOff, KeyRound, Loader2, Lock, PlugZap, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { toast } from 'react-toastify';
import { messageFor } from '../../lib/api';
import { formatDateTime } from '../../lib/datetime';
import { confirmToast } from '../../lib/toast';
import {
  getAiSettings,
  removeApiKey,
  saveApiKey,
  setAiModel,
  setAiUsageMode,
  testAiConnection,
  type AiKeyMode,
  type AiProvider,
  type AiSettingsView,
} from '../../utils/aiKeysApi';
import { KEY_PAGES, Label, ProviderAvatar, SHORT_PROVIDER, StatusPill, inputClass, selectClass } from '../ai/aiUi';
import { Button } from '../common/Button';

const Section: React.FC<{ title: string; aside?: React.ReactNode; children: React.ReactNode }> = ({ title, aside, children }) => (
  <section className="bg-slate-900/90 border border-slate-800 rounded-2xl">
    <header className="flex items-center justify-between gap-2 px-5 py-3 border-b border-slate-800/80">
      <h4 className="text-sm font-semibold text-white">{title}</h4>
      {aside}
    </header>
    <div className="p-5">{children}</div>
  </section>
);

/**
 * Settings › AI Connection: whose API key answers everyone in the organization, RealtyVA's or the organization's
 * own (bring your own key). Owners (organization.update) change it; anyone else who can open Settings
 * sees it read-only. The server checks the permission itself.
 */
export const AiConnectionSettings: React.FC = () => {
  const [view, setView] = useState<AiSettingsView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'mode' | 'test' | 'remove' | 'model' | null>(null);
  const [wantOwn, setWantOwn] = useState(false);
  const [replacing, setReplacing] = useState(false);

  useEffect(() => {
    getAiSettings()
      .then((v) => {
        setView(v);
        setWantOwn(v.mode === 'PERSONAL_KEY');
      })
      .catch((e) => setLoadError(messageFor(e)));
  }, []);

  if (loadError) return <p className="text-sm text-rose-300">{loadError}</p>;
  if (!view) return <Loader2 className="w-5 h-5 animate-spin text-slate-500" aria-label="Loading" />;

  const key = view.organizationKey;
  const own = wantOwn || view.mode === 'PERSONAL_KEY';
  const manage = view.canManage;

  const chooseMode = async (mode: AiKeyMode): Promise<void> => {
    if (!manage) return;
    // No key yet, or one its provider refused: show the key form to add or fix it first.
    if (mode === 'PERSONAL_KEY' && (!key || key.status === 'INVALID')) return setWantOwn(true);
    if (mode === view.mode) return setWantOwn(mode === 'PERSONAL_KEY');
    setBusy('mode');
    try {
      setView(await setAiUsageMode(mode));
      setWantOwn(mode === 'PERSONAL_KEY');
      setReplacing(false);
      toast.success(mode === 'PERSONAL_KEY' ? 'Your organization now uses its own key.' : "Your organization now uses RealtyVA's AI.");
    } catch (e) {
      if (mode === 'PERSONAL_KEY') setWantOwn(true);
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  const run = async (what: 'test' | 'remove' | 'model', work: () => Promise<void>): Promise<void> => {
    setBusy(what);
    try {
      await work();
    } catch (e) {
      toast.error(messageFor(e));
    } finally {
      setBusy(null);
    }
  };

  const test = () =>
    run('test', async () => {
      const { view: next, result } = await testAiConnection();
      setView(next);
      if (result.ok) toast.success('Connected.');
      else toast.error(result.message);
    });

  const remove = async () => {
    if (!(await confirmToast("Remove the organization's API key? Everyone goes back to RealtyVA's AI.", 'Remove'))) return;
    await run('remove', async () => {
      setView(await removeApiKey());
      setWantOwn(false);
      setReplacing(false);
      toast.success('Key removed.');
    });
  };

  const changeModel = (model: string | null) =>
    run('model', async () => {
      const { view: next } = await setAiModel(model);
      setView(next);
      toast.success(`Model: ${next.organizationKey?.model ?? 'updated'}.`);
    });

  return (
    <div className="space-y-5">
      {!manage && (
        <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs text-slate-400">
          <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden />
          Only owners can change the AI connection.
        </div>
      )}

      <Section title="Powered by">
        <div role="radiogroup" aria-label="Whose API key the organization uses" className="grid gap-3 sm:grid-cols-2">
          <Option
            selected={!own}
            disabled={!manage || busy !== null}
            onSelect={() => void chooseMode('APP_KEY')}
            icon={<ShieldCheck className="w-5 h-5 text-emerald-400" />}
            iconBg="bg-emerald-500/10"
            title="RealtyVA's AI"
            text="No setup. Uses your organization's monthly allowance."
            badge={view.mode === 'APP_KEY' ? 'Active' : undefined}
          />
          <Option
            selected={own}
            disabled={!manage || busy !== null || !view.personalKeysAvailable}
            onSelect={() => void chooseMode('PERSONAL_KEY')}
            icon={<KeyRound className="w-5 h-5 text-sky-300" />}
            iconBg="bg-sky-500/10"
            title="Your own API key"
            text={view.personalKeysAvailable ? 'Anthropic or OpenAI. Billed by your provider.' : 'Not set up on this server yet.'}
            badge={view.mode === 'PERSONAL_KEY' ? 'Active' : key ? 'Key saved' : undefined}
          />
        </div>

        {!own && (
          <div className="mt-4 flex items-center gap-2.5 rounded-xl border border-dashed border-slate-800 px-3 py-2.5">
            <Coins className="w-4 h-4 text-slate-500 shrink-0" aria-hidden />
            <span className="text-xs text-slate-400">AI credits</span>
            <span className="ml-auto rounded-full bg-slate-800 px-2 py-0.5 text-2xs font-medium text-slate-400">Coming soon</span>
          </div>
        )}
        {!own && !view.appKey.available && <p className="mt-3 text-xs text-amber-300">RealtyVA's AI is unavailable right now. You can connect your own key.</p>}
        {busy === 'mode' && <Loader2 className="mt-3 w-4 h-4 animate-spin text-slate-500" aria-label="Saving" />}
      </Section>

      {own && view.personalKeysAvailable && (
        <Section title="API key" aside={key && !replacing ? <StatusPill status={key.status} /> : undefined}>
          {key && !replacing ? (
            <div className="space-y-4">
              <div className="flex items-center gap-3 rounded-xl bg-slate-950/50 border border-slate-800 p-3">
                <ProviderAvatar provider={key.provider} />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-white">{SHORT_PROVIDER[key.provider] ?? key.providerLabel}</p>
                  <p className="text-xs font-mono text-slate-400 truncate">{key.hint ?? '••••••••'}</p>
                </div>
                {view.mode === 'PERSONAL_KEY' && <span className="text-2xs font-medium text-emerald-300 bg-emerald-500/10 rounded-full px-2 py-0.5">In use</span>}
              </div>

              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
                <ModelSelect providers={view.providers} provider={key.provider} value={key.modelPicked} disabled={!manage || busy !== null} busy={busy === 'model'} onChange={(m) => void changeModel(m)} />
                {manage && (
                  <div className="flex gap-2">
                    {view.mode !== 'PERSONAL_KEY' && key.status !== 'INVALID' && (
                      <Button size="sm" className="h-9!" onClick={() => void chooseMode('PERSONAL_KEY')} disabled={busy !== null}>
                        Use this key
                      </Button>
                    )}
                    <Button size="sm" variant="outline" className="h-9!" onClick={() => void test()} loading={busy === 'test'} disabled={busy !== null}>
                      <PlugZap className="w-3.5 h-3.5" /> Test
                    </Button>
                    <Button size="sm" variant="outline" className="h-9!" onClick={() => setReplacing(true)} disabled={busy !== null}>
                      <RefreshCw className="w-3.5 h-3.5" /> Update
                    </Button>
                    <Button size="sm" variant="danger-soft" className="h-9!" onClick={() => void remove()} loading={busy === 'remove'} disabled={busy !== null} aria-label="Remove key" title="Remove key">
                      <Trash2 className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                )}
              </div>

              {key.status !== 'CONNECTED' && key.statusMessage && (
                <div className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${key.status === 'INVALID' ? 'bg-rose-500/10 text-rose-200' : 'bg-amber-500/10 text-amber-200'}`}>
                  <AlertTriangle className="w-3.5 h-3.5 mt-px shrink-0" aria-hidden />
                  {key.statusMessage}
                </div>
              )}

              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3" aria-hidden />
                  Last checked {key.lastValidatedAt ? formatDateTime(key.lastValidatedAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'never'}
                </span>
                <span>Used by everyone in your organization · stored encrypted</span>
              </p>
            </div>
          ) : manage ? (
            <KeyForm
              view={view}
              initialProvider={key?.provider ?? 'claude'}
              onCancel={() => (key ? setReplacing(false) : setWantOwn(false))}
              onSaved={(next) => {
                setView(next);
                setReplacing(false);
              }}
            />
          ) : (
            <p className="text-xs text-slate-400">No key connected yet.</p>
          )}
        </Section>
      )}
    </div>
  );
};

const Option: React.FC<{
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  icon: React.ReactNode;
  iconBg: string;
  title: string;
  text: string;
  badge?: string;
}> = ({ selected, disabled, onSelect, icon, iconBg, title, text, badge }) => (
  <button
    type="button"
    role="radio"
    aria-checked={selected}
    disabled={disabled}
    onClick={onSelect}
    className={`flex items-start gap-3 text-left rounded-xl border p-3.5 transition-colors cursor-pointer disabled:cursor-not-allowed ${
      selected ? 'border-emerald-500/50 bg-emerald-500/5 ring-1 ring-emerald-500/20' : 'border-slate-800 hover:border-slate-700 disabled:opacity-60'
    }`}
  >
    <span className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${iconBg}`} aria-hidden>
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold text-white">{title}</span>
        {badge && (
          <span className={`rounded-full px-2 py-0.5 text-2xs font-medium ${badge === 'Active' ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800 text-slate-400'}`}>{badge}</span>
        )}
      </span>
      <span className="mt-0.5 block text-xs text-slate-400">{text}</span>
    </span>
  </button>
);

const ModelSelect: React.FC<{
  providers: AiSettingsView['providers'];
  provider: AiProvider;
  value: string | null;
  disabled?: boolean;
  busy?: boolean;
  onChange: (model: string | null) => void;
}> = ({ providers, provider, value, disabled, busy, onChange }) => {
  const id = useId();
  const p = providers.find((x) => x.id === provider);
  if (!p) return null;
  const recommended = p.models.find((m) => m.model === p.defaultModel)?.label ?? p.defaultModel;
  return (
    <div className="min-w-0">
      <Label htmlFor={id}>Model</Label>
      <div className="relative">
        <select
          id={id}
          value={value ?? ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || null)}
          title={value ? (p.models.find((m) => m.model === value)?.label ?? value) : `${recommended} (recommended)`}
          className={selectClass}
        >
          <option value="">{recommended} · Recommended</option>
          {p.models
            .filter((m) => m.model !== p.defaultModel)
            .map((m) => (
              <option key={m.model} value={m.model}>
                {m.label}
              </option>
            ))}
        </select>
        {busy ? (
          <Loader2 className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-slate-500" aria-label="Checking" />
        ) : (
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" aria-hidden />
        )}
      </div>
    </div>
  );
};

/** Entering a key. It lives in this form's state only until sent, and is cleared right after. */
const KeyForm: React.FC<{
  view: AiSettingsView;
  initialProvider: AiProvider;
  onCancel: () => void;
  onSaved: (view: AiSettingsView) => void;
}> = ({ view, initialProvider, onCancel, onSaved }) => {
  const [provider, setProvider] = useState<AiProvider>(initialProvider);
  const [apiKey, setApiKey] = useState('');
  const [model, setModel] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const keyId = useId();
  const trimmed = apiKey.trim();

  const save = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!trimmed) return;
    setSaving(true);
    setFormError(null);
    try {
      const { view: next, result } = await saveApiKey({ provider, apiKey: trimmed, model, activate: true });
      setApiKey('');
      setShow(false);
      onSaved(next);
      if (result.ok) toast.success('Connected. Everyone in your organization now uses this key.');
      else toast.warn(`Key saved, but not checked: ${result.message}`);
    } catch (err) {
      setFormError(messageFor(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-4" autoComplete="off">
      <div>
        <Label>Provider</Label>
        <div role="radiogroup" aria-label="AI provider" className="grid grid-cols-2 gap-2 sm:max-w-sm">
          {view.providers.map((p) => {
            const on = provider === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={saving}
                onClick={() => {
                  setProvider(p.id);
                  setModel(null);
                }}
                className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-left cursor-pointer transition-colors ${
                  on ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-slate-800 hover:border-slate-700'
                }`}
              >
                <ProviderAvatar provider={p.id} size="sm" />
                <span className="text-sm font-medium text-slate-100">{SHORT_PROVIDER[p.id] ?? p.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="min-w-0">
          <div className="flex items-center justify-between">
            <Label htmlFor={keyId}>API key</Label>
            <a href={KEY_PAGES[provider].url} target="_blank" rel="noopener noreferrer" className="mb-1.5 inline-flex items-center gap-1 text-2xs text-emerald-400 hover:underline">
              Get a key <ExternalLink className="w-3 h-3" aria-hidden />
            </a>
          </div>
          <div className="relative">
            <input
              id={keyId}
              name="ai-api-key"
              type={show ? 'text' : 'password'}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={KEY_PAGES[provider].placeholder}
              autoComplete="new-password"
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              data-1p-ignore
              data-lpignore="true"
              disabled={saving}
              className={`${inputClass} pr-10 font-mono`}
            />
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              aria-label={show ? 'Hide API key' : 'Show API key'}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1.5 rounded-md text-slate-500 hover:text-slate-200 cursor-pointer"
            >
              {show ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
        <ModelSelect providers={view.providers} provider={provider} value={model} disabled={saving} onChange={setModel} />
      </div>

      {formError ? (
        <p role="alert" className="flex items-center gap-1.5 text-xs text-rose-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden />
          {formError}
        </p>
      ) : (
        <p className="flex items-start gap-2 rounded-lg bg-amber-500/5 border border-amber-500/20 px-3 py-2 text-2xs leading-relaxed text-amber-200/90">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" aria-hidden />
          Everyone in your organization will use this key, and {SHORT_PROVIDER[provider]} bills you for every answer. It's checked before saving, stored encrypted, and never shown again.
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={saving} disabled={!trimmed}>
          Connect
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      </div>
    </form>
  );
};
