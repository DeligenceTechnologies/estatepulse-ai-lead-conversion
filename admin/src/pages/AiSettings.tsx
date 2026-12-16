import {AlertTriangle, CheckCircle2, KeyRound, Loader2, XCircle} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
import {Badge, Button, Card, CardHeader, Empty, Input, KV, Segmented, Select, Toggle, useConfirm, useToast} from '@/components/ui';
import {aiApi, EFFORT, PROVIDER_LABEL, perM, usd, type AiEffort, type AiProvider, type AiSettings, type ModelCheck, type SettingsPatch} from '@/lib/ai';
import {ApiError} from '@/lib/api';
import {cx, dateTime, timeAgo} from '@/lib/format';
import {Notice} from './NangoForms';

type Loaded = {data: AiSettings | null; error: {message: string} | null; loading: boolean; reload: () => Promise<void>};

interface Draft {
  provider: AiProvider;
  claudeModel: string;
  openaiModel: string;
  effort: AiEffort;
}

const draftOf = (s: AiSettings): Draft => ({provider: s.runtime.provider, claudeModel: s.runtime.claudeModel, openaiModel: s.runtime.openaiModel, effort: s.runtime.effort});
const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Which provider, model and effort answer every office; the master switch; the default allowance; the API keys' state. */
export const AiSettingsTab = ({settings}: {settings: Loaded}) => {
  const {data: s, error} = settings;
  if (error && !s) return <Empty icon={<AlertTriangle size={18} />} title="Could not load the AI settings" body={error.message} />;
  if (!s) return <div className="h-96 animate-pulse rounded-xl bg-surface-2" />;
  return <SettingsBody s={s} reload={settings.reload} />;
};

const SettingsBody = ({s, reload}: {s: AiSettings; reload: () => Promise<void>}) => {
  const toast = useToast();
  const confirm = useConfirm();
  const [draft, setDraft] = useState<Draft>(() => draftOf(s));
  const [saving, setSaving] = useState(false);
  const rt = s.runtime;

  // A save (here or by someone else, after a refresh) starts the form again from what is live.
  useEffect(() => setDraft(draftOf(s)), [s]);

  const live = draftOf(s);
  const changed = (Object.keys(live) as (keyof Draft)[]).filter((k) => live[k] !== draft[k]);
  const modelsOf = (p: AiProvider) => s.models.filter((m) => m.provider === p);
  const priceOf = (id: string) => s.models.find((m) => m.model === id) ?? null;

  const save = async (patch: SettingsPatch, done: string) => {
    setSaving(true);
    try {
      await aiApi.updateSettings(patch);
      await reload();
      toast(done);
    } catch (e) {
      toast(errorText(e, 'Could not save the settings.'), 'bad');
    } finally {
      setSaving(false);
    }
  };

  const reviewAndSave = () => {
    const oldModel = live.provider === 'openai' ? live.openaiModel : live.claudeModel;
    const newModel = draft.provider === 'openai' ? draft.openaiModel : draft.claudeModel;
    const before = priceOf(oldModel);
    const after = priceOf(newModel);
    const ratio = before && after ? (after.inputUsd + after.outputUsd) / (before.inputUsd + before.outputUsd) : null;
    confirm.ask({
      title: 'Apply to every office?',
      cta: 'Save Changes',
      body: (
        <div className="space-y-3">
          <ul className="space-y-1">
            {changed.map((k) => (
              <li key={k}>
                <span className="text-fg-muted">{LABEL[k]}:</span> <span className="line-through opacity-60">{show(s, k, live[k])}</span> →{' '}
                <span className="font-medium text-fg">{show(s, k, draft[k])}</span>
              </li>
            ))}
          </ul>
          {oldModel !== newModel && ratio !== null && Math.abs(ratio - 1) > 0.05 && (
            <Notice tone={ratio > 1 ? 'warn' : 'good'}>
              About {ratio > 1 ? `${ratio.toFixed(1)}× more` : `${Math.round((1 - ratio) * 100)}% less`} per token. Offices will reach their limits {ratio > 1 ? 'sooner' : 'later'}.
            </Notice>
          )}
          <p className="text-xs text-fg-subtle">Takes effect on the next message, within seconds.</p>
        </div>
      ),
      run: () => {
        const patch: SettingsPatch = {};
        for (const k of changed) Object.assign(patch, {[k]: draft[k]});
        void save(patch, 'Saved');
      },
    });
  };

  const toggleEnabled = (on: boolean) => {
    if (on) return void save({enabled: true}, 'Virtual Assistant is on');
    confirm.ask({
      title: 'Turn off for every office?',
      danger: true,
      cta: 'Turn Off',
      body: 'Nobody can use the Virtual Assistant until it is turned on again. Chats are kept.',
      run: () => void save({enabled: false}, 'Virtual Assistant is off'),
    });
  };

  return (
    <div className="space-y-4">
      {confirm.node}

      <Card>
        <CardHeader
          title="Virtual Assistant"
          sub="On or off for every office"
          right={
            <div className="flex items-center gap-2">
              {saving && <Loader2 size={15} className="animate-spin text-fg-subtle" />}
              <Toggle checked={rt.adminEnabled} onChange={toggleEnabled} label="Virtual Assistant on for every office" />
            </div>
          }
        />
        <div className="flex flex-wrap gap-2 text-[13px]">
          <StateBadge ok={rt.serverEnabled} on="Server on" off="Off in server .env" />
          <StateBadge ok={rt.adminEnabled} on="On here" off="Off here" />
          <StateBadge ok={rt.keySet} on="API key found" off="API key missing" />
        </div>
      </Card>

      <Card>
        <CardHeader title="Model" sub="Used by every office" />
        <div className="grid gap-3 lg:grid-cols-2">
          {(['claude', 'openai'] as const).map((p) => (
            <ProviderCard
              key={p}
              provider={p}
              selected={draft.provider === p}
              onSelect={() => setDraft((d) => ({...d, provider: p}))}
              model={p === 'claude' ? draft.claudeModel : draft.openaiModel}
              onModel={(m) => setDraft((d) => (p === 'claude' ? {...d, claudeModel: m} : {...d, openaiModel: m}))}
              models={modelsOf(p)}
              keyInfo={s.keys[p]}
              live={rt.provider === p}
            />
          ))}
        </div>

        <div className={cx('mt-5 border-t border-line pt-4', draft.provider !== 'claude' && 'opacity-60')}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-medium text-fg">Effort</div>
              <div className="text-xs text-fg-subtle">{draft.provider === 'claude' ? EFFORT[draft.effort].explain : 'Claude only'}</div>
            </div>
            <Segmented value={draft.effort} onChange={(v) => setDraft((d) => ({...d, effort: v}))} options={s.efforts.map((e) => ({value: e, label: EFFORT[e].label}))} />
          </div>
        </div>

        <div className={cx('mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4', changed.length === 0 && 'hidden')}>
          <span className="mr-auto text-[13px] text-warn-ink">
            {changed.length} unsaved {changed.length === 1 ? 'change' : 'changes'}
          </span>
          <Button variant="ghost" onClick={() => setDraft(live)} disabled={saving}>
            Undo
          </Button>
          <Button variant="primary" onClick={reviewAndSave} loading={saving} disabled={draft.provider !== rt.provider && !s.keys[draft.provider].set}>
            Save Changes
          </Button>
        </div>
        {draft.provider !== rt.provider && !s.keys[draft.provider].set && (
          <div className="mt-3">
            <Notice tone="warn">
              Add <code className="font-mono">{s.keys[draft.provider].variable}</code> to the server .env first.
            </Notice>
          </div>
        )}
      </Card>

      <AllowanceCard s={s} save={save} saving={saving} />

      <Card>
        <CardHeader title="API Keys" sub="Kept in the server .env" />
        <div className="divide-y divide-line">
          {(['claude', 'openai'] as const).map((p) => (
            <div key={p} className="flex flex-wrap items-center gap-3 py-2.5">
              <KeyRound size={16} className="text-fg-subtle" />
              <div className="min-w-48 flex-1">
                <div className="text-sm font-medium text-fg">{PROVIDER_LABEL[p]}</div>
                <code className="font-mono text-xs text-fg-subtle">{s.keys[p].variable}</code>
              </div>
              {s.keys[p].set ? (
                <>
                  <code className="font-mono text-xs text-fg-muted">{s.keys[p].hint}</code>
                  <Badge tone="good" dot>
                    Found
                  </Badge>
                </>
              ) : (
                <Badge tone={rt.provider === p ? 'bad' : 'neutral'} dot>
                  Not set
                </Badge>
              )}
            </div>
          ))}
        </div>
      </Card>

      <p className="text-xs text-fg-subtle">
        {rt.source === 'env' ? (
          <>Using the server .env until the first save here.</>
        ) : (
          <>
            Last changed {rt.updatedAt ? <span title={dateTime(rt.updatedAt)}>{timeAgo(rt.updatedAt)}</span> : ''}
            {rt.updatedByName ? ` by ${rt.updatedByName}` : ''}.
          </>
        )}
      </p>
    </div>
  );
};

const LABEL: Record<keyof Draft, string> = {provider: 'Provider', claudeModel: 'Claude model', openaiModel: 'OpenAI model', effort: 'Effort'};

const show = (s: AiSettings, k: keyof Draft, v: string) =>
  k === 'provider' ? PROVIDER_LABEL[v as AiProvider] : k === 'effort' ? EFFORT[v as AiEffort].label : (s.models.find((m) => m.model === v)?.label ?? v);

const StateBadge = ({ok, on, off}: {ok: boolean; on: string; off: string}) => (
  <span className={cx('inline-flex items-center gap-1.5 rounded-md px-2 py-1', ok ? 'bg-good-soft text-good-ink' : 'bg-bad-soft text-bad-ink')}>
    {ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
    {ok ? on : off}
  </span>
);

const ProviderCard = ({
  provider,
  selected,
  onSelect,
  model,
  onModel,
  models,
  keyInfo,
  live,
}: {
  provider: AiProvider;
  selected: boolean;
  onSelect: () => void;
  model: string;
  onModel: (m: string) => void;
  models: AiSettings['models'];
  keyInfo: AiSettings['keys'][AiProvider];
  live: boolean;
}) => {
  const [check, setCheck] = useState<ModelCheck | 'running' | null>(null);
  useEffect(() => setCheck(null), [model]);
  const price = models.find((m) => m.model === model);
  // A model set in the .env that is not on the price list still shows, so the form never hides what is live.
  const options = useMemo(
    () => [...(price ? [] : [{value: model, label: `${model} (not on the price list)`}]), ...models.map((m) => ({value: m.model, label: m.label ?? m.model}))],
    [models, model, price],
  );

  const run = async () => {
    setCheck('running');
    try {
      setCheck(await aiApi.check(provider, model));
    } catch (e) {
      setCheck({ok: false, ms: 0, displayName: null, message: errorText(e, 'The check failed.')});
    }
  };

  return (
    <div
      className={cx('rounded-xl border p-4 transition-colors', selected ? 'border-brand-500 bg-brand-500/5 ring-1 ring-brand-500/40' : 'border-line hover:border-line-strong')}
      onClick={selected ? undefined : onSelect}
      role={selected ? undefined : 'button'}
    >
      <div className="flex items-center justify-between gap-2">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="radio" name="ai-provider" checked={selected} onChange={onSelect} className="accent-brand-600" />
          <span className="font-semibold text-fg">{PROVIDER_LABEL[provider]}</span>
        </label>
        <div className="flex items-center gap-1.5">
          {live && (
            <Badge tone="brand" dot>
              Live
            </Badge>
          )}
          {keyInfo.set ? <Badge tone="good">Key found</Badge> : <Badge tone="warn">No key</Badge>}
        </div>
      </div>
      <div className="mt-3" onClick={(e) => e.stopPropagation()}>
        <Select value={model} onChange={onModel} options={options} label={`${PROVIDER_LABEL[provider]} model`} className="w-full" />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-fg-subtle">{price ? `${perM(price.inputUsd)} in · ${perM(price.outputUsd)} out / 1M tokens` : 'Not on the price list'}</span>
          <Button size="sm" variant="secondary" onClick={run} loading={check === 'running'} disabled={!keyInfo.set}>
            Test
          </Button>
        </div>
        {check && check !== 'running' && (
          <div className={cx('mt-2 rounded-md px-2.5 py-1.5 text-xs', check.ok ? 'bg-good-soft text-good-ink' : 'bg-bad-soft text-bad-ink')}>
            {check.ok ? `Working · ${check.ms} ms` : check.message}
          </div>
        )}
      </div>
    </div>
  );
};

/** The monthly limit every office gets (the plans' while billing is enforced, else the default set here). */
const AllowanceCard = ({s, save, saving}: {s: AiSettings; save: (p: SettingsPatch, done: string) => Promise<void>; saving: boolean}) => {
  const current = s.runtime.defaultBudgetMicros;
  const [text, setText] = useState(current === null ? '' : String(current / 1_000_000));
  useEffect(() => setText(current === null ? '' : String(current / 1_000_000)), [current]);
  const value = text.trim() === '' ? null : Number(text);
  const invalid = value !== null && (!Number.isFinite(value) || value < 0 || value > 100_000);
  const dirty = !invalid && (value === null ? current !== null : current === null || Math.round(value * 1_000_000) !== current);

  return (
    <Card>
      <CardHeader title="Monthly Limit" sub="Per office · stops until the 1st when reached" />
      {s.billing.enforced ? (
        <p className="mb-3 text-sm text-fg-body">Each office gets its plan’s limit.</p>
      ) : (
        <div className="mb-4 space-y-2">
          <p className="text-sm text-fg-body">Same limit for every office:</p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              icon={<span className="text-xs">$</span>}
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={String(s.billing.fallbackDefaultMicros / 1_000_000)}
              className={cx('w-56', invalid && 'border-bad')}
              aria-label="Monthly limit in US dollars"
            />
            <span className="text-xs text-fg-subtle">a month</span>
            <Button
              variant="primary"
              size="sm"
              disabled={!dirty}
              loading={saving}
              onClick={() => void save({defaultBudgetUsd: value}, value === null ? `Limit reset to ${usd(s.billing.fallbackDefaultMicros)}` : `Limit set to ${usd(value * 1_000_000)}`)}
            >
              Save
            </Button>
          </div>
          {invalid && <p className="text-xs text-bad-ink">Enter $0 to $100,000.</p>}
          <p className="text-xs text-fg-subtle">Empty uses {usd(s.billing.fallbackDefaultMicros)}. $0 turns it off.</p>
        </div>
      )}
      <div className="rounded-lg border border-line">
        <div className="border-b border-line bg-surface-2/60 px-3 py-2 text-xs text-fg-subtle">{s.billing.enforced ? 'Plan limits' : 'Plan limits (after billing starts)'}</div>
        <div className="px-3 py-1">
          {s.billing.plans.map((p) => (
            <KV key={p.plan} k={p.name}>
              {p.budgetMicros ? usd(p.budgetMicros) : <span className="text-fg-subtle">Not included</span>}
            </KV>
          ))}
        </div>
      </div>
    </Card>
  );
};
