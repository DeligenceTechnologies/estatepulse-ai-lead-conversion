import {AlertTriangle, CheckCircle2, KeyRound, Loader2, Power, ShieldCheck, XCircle} from 'lucide-react';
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
      toast(errorText(e, 'Could not save the AI settings.'), 'bad');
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
      title: 'Change the assistant for every office?',
      cta: 'Save and apply',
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
              The new model’s token prices are about {ratio > 1 ? `${ratio.toFixed(1)}× higher` : `${Math.round((1 - ratio) * 100)}% lower`}. Offices’ allowances stay the same, so they will reach them{' '}
              {ratio > 1 ? 'sooner' : 'later'}.
            </Notice>
          )}
          <p className="text-xs text-fg-subtle">
            Takes effect on the next message in every office, within about 10 seconds. Open chats carry on; the first answer after a switch may be a little slower.
          </p>
        </div>
      ),
      run: () => {
        const patch: SettingsPatch = {};
        for (const k of changed) Object.assign(patch, {[k]: draft[k]});
        void save(patch, 'Saved. The assistant uses the new settings from the next message.');
      },
    });
  };

  const toggleEnabled = (on: boolean) => {
    if (on) return void save({enabled: true}, 'The assistant is on again for every office.');
    confirm.ask({
      title: 'Turn the assistant off for every office?',
      danger: true,
      cta: 'Turn off',
      body: 'Nobody in any office can ask it anything until it is turned on again. Chats are kept. Use this in an emergency, such as a runaway bill or a provider outage.',
      run: () => void save({enabled: false}, 'The assistant is off for every office.'),
    });
  };

  return (
    <div className="space-y-4">
      {confirm.node}

      <Card>
        <CardHeader
          title="Assistant on or off"
          sub="The emergency switch for every office. Owners can still turn it off for their own office in Settings."
          right={
            <div className="flex items-center gap-2">
              {saving && <Loader2 size={15} className="animate-spin text-fg-subtle" />}
              <Toggle checked={rt.adminEnabled} onChange={toggleEnabled} label="Assistant on for every office" />
            </div>
          }
        />
        <div className="flex flex-wrap gap-2 text-[13px]">
          <StateBadge ok={rt.serverEnabled} on="ASSISTANT_ENABLED is on in the .env" off="ASSISTANT_ENABLED is off in the .env (needs a restart)" />
          <StateBadge ok={rt.adminEnabled} on="Switched on here" off="Switched off here" />
          <StateBadge ok={rt.keySet} on={`${s.keys[rt.provider].variable} found`} off={`${s.keys[rt.provider].variable} missing`} />
        </div>
      </Card>

      <Card>
        <CardHeader title="Which AI answers" sub="Pick the provider and model every office’s assistant uses. Only models on the Prices tab can be picked, so every answer is costed." />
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
              <div className="text-sm font-medium text-fg">How hard Claude thinks</div>
              <div className="text-xs text-fg-subtle">{draft.provider === 'claude' ? EFFORT[draft.effort].explain : 'Only used with Claude. OpenAI models use their own default.'}</div>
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
            Review and save
          </Button>
        </div>
        {draft.provider !== rt.provider && !s.keys[draft.provider].set && (
          <div className="mt-3">
            <Notice tone="warn">
              Add <code className="font-mono">{s.keys[draft.provider].variable}</code> to the server’s .env before switching to {PROVIDER_LABEL[draft.provider]}. It is picked up within seconds, no
              restart.
            </Notice>
          </div>
        )}
      </Card>

      <AllowanceCard s={s} save={save} saving={saving} />

      <Card>
        <CardHeader title="API keys" sub="Our own keys, kept in the server’s .env and never shown in full here. Edit the .env to add or rotate one: it is read again within seconds, no restart." />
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
          <>
            Nobody has saved settings here yet, so the server’s .env decides: AI_PROVIDER={s.env.provider}, ANTHROPIC_MODEL={s.env.claudeModel}, OPENAI_MODEL={s.env.openaiModel}. The first save here
            takes over from it.
          </>
        ) : (
          <>
            Last changed {rt.updatedAt ? <span title={dateTime(rt.updatedAt)}>{timeAgo(rt.updatedAt)}</span> : ''}
            {rt.updatedByName ? ` by ${rt.updatedByName}` : ''}. Every change is in the audit log.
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
    () => [...(price ? [] : [{value: model, label: `${model} (not on the price list)`}]), ...models.map((m) => ({value: m.model, label: m.label ? `${m.label} — ${m.model}` : m.model}))],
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
          <span className="text-xs text-fg-subtle">{price ? `${perM(price.inputUsd)} in · ${perM(price.outputUsd)} out per 1M tokens` : 'Add this model on the Prices tab to pick it.'}</span>
          <Button size="sm" variant="ghost" icon={<ShieldCheck size={14} />} onClick={run} loading={check === 'running'} disabled={!keyInfo.set}>
            Check
          </Button>
        </div>
        {check && check !== 'running' && (
          <div className={cx('mt-2 rounded-md px-2.5 py-1.5 text-xs', check.ok ? 'bg-good-soft text-good-ink' : 'bg-bad-soft text-bad-ink')}>
            {check.ok ? `The key can use ${check.displayName ?? model} (${check.ms} ms).` : check.message}
          </div>
        )}
      </div>
    </div>
  );
};

/** The monthly allowance every office gets (the plans' while billing is enforced, else the default set here). */
const AllowanceCard = ({s, save, saving}: {s: AiSettings; save: (p: SettingsPatch, done: string) => Promise<void>; saving: boolean}) => {
  const current = s.runtime.defaultBudgetMicros;
  const [text, setText] = useState(current === null ? '' : String(current / 1_000_000));
  useEffect(() => setText(current === null ? '' : String(current / 1_000_000)), [current]);
  const value = text.trim() === '' ? null : Number(text);
  const invalid = value !== null && (!Number.isFinite(value) || value < 0 || value > 100_000);
  const dirty = !invalid && (value === null ? current !== null : current === null || Math.round(value * 1_000_000) !== current);

  return (
    <Card>
      <CardHeader
        title="Monthly allowance per office"
        sub="When an office has spent its allowance, its assistant stops until the 1st. You can give one office a different allowance on the Office limits tab."
      />
      {s.billing.enforced ? (
        <p className="mb-3 text-sm text-fg-body">Billing is enforced, so each office gets its plan’s allowance:</p>
      ) : (
        <div className="mb-4 space-y-2">
          <p className="text-sm text-fg-body">Billing is not enforced yet, so every office gets the same allowance:</p>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              icon={<span className="text-xs">$</span>}
              inputMode="decimal"
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={`${s.billing.fallbackDefaultMicros / 1_000_000} (the highest plan’s)`}
              className={cx('w-56', invalid && 'border-bad')}
              aria-label="Default monthly allowance in US dollars"
            />
            <span className="text-xs text-fg-subtle">per office, per month</span>
            <Button
              variant="primary"
              size="sm"
              disabled={!dirty}
              loading={saving}
              onClick={() =>
                void save(
                  {defaultBudgetUsd: value},
                  value === null ? `Every office gets ${usd(s.billing.fallbackDefaultMicros)} a month again.` : `Every office now gets ${usd(value * 1_000_000)} a month.`,
                )
              }
            >
              Save
            </Button>
          </div>
          {invalid && <p className="text-xs text-bad-ink">Enter an amount from 0 to 100,000 dollars.</p>}
          <p className="text-xs text-fg-subtle">
            Leave it empty to use the highest plan’s allowance ({usd(s.billing.fallbackDefaultMicros)}). 0 stops the assistant for offices without an allowance of their own.
          </p>
        </div>
      )}
      <div className="rounded-lg border border-line">
        <div className="border-b border-line bg-surface-2/60 px-3 py-2 text-xs text-fg-subtle">{s.billing.enforced ? 'Plan allowances' : 'Plan allowances, once billing is enforced'}</div>
        <div className="px-3 py-1">
          {s.billing.plans.map((p) => (
            <KV key={p.plan} k={p.name}>
              {p.budgetMicros ? usd(p.budgetMicros) : <span className="text-fg-subtle">Not included</span>}
            </KV>
          ))}
        </div>
      </div>
      <p className="mt-2 flex items-center gap-1.5 text-xs text-fg-subtle">
        <Power size={12} /> Plan allowances are part of the plans’ definition in the code.
      </p>
    </Card>
  );
};
