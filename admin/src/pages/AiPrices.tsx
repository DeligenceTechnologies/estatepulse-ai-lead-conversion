import {AlertTriangle, Pencil, Plus, Tag, Trash2} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Badge, Button, Card, CardHeader, Drawer, Empty, IconButton, Input, Segmented, useConfirm, useToast} from '@/components/ui';
import {aiApi, perM, PROVIDER_LABEL, type AiPrice, type AiProvider, type PriceInput} from '@/lib/ai';
import {ApiError} from '@/lib/api';
import {cx, dateTime, num, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {Notice} from './NangoForms';

const MODEL_ID = /^[a-z0-9][a-z0-9._:-]{1,63}$/i;

/** The price list every assistant request is costed with: what each model costs us per million tokens. */
export const AiPricesTab = ({refreshKey, onChanged}: {refreshKey: number; onChanged: () => void}) => {
  const {data, error, loading, reload} = useApiGet<{prices: AiPrice[]}>('/admin/ai/prices', 'Could not load the price list.');
  const toast = useToast();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<AiPrice | 'new' | null>(null);

  useEffect(() => {
    if (refreshKey) void reload();
  }, [refreshKey, reload]);

  const after = async (done: string) => {
    await reload();
    onChanged();
    toast(done);
  };

  const remove = (p: AiPrice) =>
    confirm.ask({
      title: `Remove ${p.label ?? p.model}?`,
      danger: true,
      cta: 'Remove',
      body: (
        <>
          It can no longer be picked, and any request answered by it would be costed at the highest price on the list.
          {p.requests30d > 0 && <> It answered {num(p.requests30d)} requests in the last 30 days.</>}
        </>
      ),
      run: async () => {
        try {
          await aiApi.deletePrice(p.id);
          await after(`${p.model} removed from the price list.`);
        } catch (e) {
          toast(e instanceof ApiError ? e.message : 'Could not remove it.', 'bad');
        }
      },
    });

  const groups = (['claude', 'openai'] as const).map((provider) => ({provider, rows: (data?.prices ?? []).filter((p) => p.provider === provider)}));

  return (
    <div className="space-y-4">
      {confirm.node}
      <Notice tone="info">
        Dollars per million tokens, as the provider bills us. A row matches every model id that starts with it (so <code className="font-mono">claude-opus-5-5</code> also covers a dated id). A changed
        price applies to requests from then on; what was already spent is not recalculated.
      </Notice>

      {error && !data ? (
        <Empty icon={<AlertTriangle size={18} />} title="Could not load the price list" body={error.message} />
      ) : (
        groups.map(({provider, rows}) => (
          <Card key={provider} pad={false}>
            <div className="px-5 pt-4">
              <CardHeader
                title={PROVIDER_LABEL[provider]}
                sub={provider === 'claude' ? 'Cache writes: 5-minute and 1-hour writes are billed differently.' : 'OpenAI caches on its own and does not bill cache writes.'}
                right={
                  provider === 'claude' ? (
                    <Button variant="primary" size="sm" icon={<Plus size={14} />} onClick={() => setEditing('new')}>
                      Add a model
                    </Button>
                  ) : undefined
                }
              />
            </div>
            {!data ? (
              <div className="space-y-2 p-4">
                {Array.from({length: 3}, (_, i) => (
                  <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-2" />
                ))}
              </div>
            ) : rows.length === 0 ? (
              <Empty icon={<Tag size={18} />} title={`No ${PROVIDER_LABEL[provider]} models on the list`} />
            ) : (
              <div className={cx('overflow-x-auto', loading && 'opacity-60')}>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                      <th className="py-2.5 pl-5 font-medium">Model</th>
                      <th className="px-3 text-right font-medium">Input</th>
                      <th className="px-3 text-right font-medium">Output</th>
                      <th className="px-3 text-right font-medium">Cache read</th>
                      {provider === 'claude' && <th className="hidden px-3 text-right font-medium lg:table-cell">Cache write 5m / 1h</th>}
                      <th className="hidden px-3 font-medium xl:table-cell">Long prompts</th>
                      <th className="px-3 text-right font-medium">Used (30 days)</th>
                      <th className="pr-4" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((p) => (
                      <tr key={p.id} className="border-t border-line/70 transition-colors hover:bg-surface-2">
                        <td className="py-2.5 pl-5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-fg">{p.label ?? p.model}</span>
                            {p.active && (
                              <Badge tone="brand" dot>
                                Answering now
                              </Badge>
                            )}
                            {p.inUse && !p.active && (
                              <Badge tone="neutral" title="Selected for its provider, used when you switch to it">
                                Selected
                              </Badge>
                            )}
                          </div>
                          <code className="font-mono text-[11px] text-fg-subtle">{p.model}</code>
                        </td>
                        <td className="px-3 text-right text-fg tnum">{perM(p.inputUsd)}</td>
                        <td className="px-3 text-right text-fg tnum">{perM(p.outputUsd)}</td>
                        <td className="px-3 text-right text-fg-body tnum">{perM(p.cacheReadUsd)}</td>
                        {provider === 'claude' && (
                          <td className="hidden px-3 text-right text-fg-body tnum lg:table-cell">
                            {perM(p.cacheWriteUsd)} / {perM(p.cacheWrite1hUsd)}
                          </td>
                        )}
                        <td className="hidden px-3 text-xs text-fg-muted xl:table-cell">
                          {p.longPromptTokens && p.longPromptMultiplier ? `×${p.longPromptMultiplier} above ${num(p.longPromptTokens)} tokens` : '—'}
                        </td>
                        <td className="px-3 text-right">
                          <div className="text-fg-body tnum">{num(p.requests30d)}</div>
                          {p.lastUsedAt && (
                            <div className="text-[11px] text-fg-subtle" title={dateTime(p.lastUsedAt)}>
                              {timeAgo(p.lastUsedAt)}
                            </div>
                          )}
                        </td>
                        <td className="py-2 pr-4 text-right whitespace-nowrap">
                          <IconButton label={`Edit ${p.model}`} onClick={() => setEditing(p)}>
                            <Pencil size={15} />
                          </IconButton>
                          <IconButton label={`Remove ${p.model}`} onClick={() => remove(p)} disabled={p.inUse} title={p.inUse ? 'Selected model: pick another one first' : undefined}>
                            <Trash2 size={15} />
                          </IconButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        ))
      )}

      <PriceDrawer
        editing={editing}
        onClose={() => setEditing(null)}
        onSaved={async (msg) => {
          setEditing(null);
          await after(msg);
        }}
      />
    </div>
  );
};

type Form = Record<'model' | 'label' | 'inputUsd' | 'outputUsd' | 'cacheReadUsd' | 'cacheWriteUsd' | 'cacheWrite1hUsd' | 'longPromptTokens' | 'longPromptMultiplier', string> & {provider: AiProvider};

const EMPTY: Form = {provider: 'claude', model: '', label: '', inputUsd: '', outputUsd: '', cacheReadUsd: '', cacheWriteUsd: '', cacheWrite1hUsd: '', longPromptTokens: '', longPromptMultiplier: ''};
const formOf = (p: AiPrice): Form => ({
  provider: p.provider,
  model: p.model,
  label: p.label ?? '',
  inputUsd: String(p.inputUsd),
  outputUsd: String(p.outputUsd),
  cacheReadUsd: String(p.cacheReadUsd),
  cacheWriteUsd: String(p.cacheWriteUsd),
  cacheWrite1hUsd: String(p.cacheWrite1hUsd),
  longPromptTokens: p.longPromptTokens === null ? '' : String(p.longPromptTokens),
  longPromptMultiplier: p.longPromptMultiplier === null ? '' : String(p.longPromptMultiplier),
});

const money = (v: string) => (v.trim() === '' ? null : Number(v));

const PriceDrawer = ({editing, onClose, onSaved}: {editing: AiPrice | 'new' | null; onClose: () => void; onSaved: (msg: string) => Promise<void>}) => {
  const [f, setF] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const isNew = editing === 'new';

  useEffect(() => {
    setF(editing && editing !== 'new' ? formOf(editing) : EMPTY);
    setErr(null);
  }, [editing]);

  const set = (k: keyof Form) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({...x, [k]: e.target.value}));

  const problems: string[] = [];
  if (isNew && !MODEL_ID.test(f.model.trim())) problems.push('The model id: letters, digits, dots, dashes, as the provider writes it.');
  for (const k of ['inputUsd', 'outputUsd'] as const) if (money(f[k]) === null || !(money(f[k])! >= 0)) problems.push(`${k === 'inputUsd' ? 'Input' : 'Output'} price is required.`);
  for (const k of ['inputUsd', 'outputUsd', 'cacheReadUsd', 'cacheWriteUsd', 'cacheWrite1hUsd'] as const) {
    const v = money(f[k]);
    if (v !== null && (!Number.isFinite(v) || v < 0 || v > 10_000)) problems.push('Prices are from 0 to 10,000 dollars per million tokens.');
  }
  const lpT = money(f.longPromptTokens);
  const lpM = money(f.longPromptMultiplier);
  if ((lpT === null) !== (lpM === null)) problems.push('Set both the long-prompt threshold and its multiplier, or neither.');

  const submit = async () => {
    if (problems.length) return setErr(problems[0]);
    setBusy(true);
    setErr(null);
    const body = {
      label: f.label.trim() || null,
      inputUsd: money(f.inputUsd)!,
      outputUsd: money(f.outputUsd)!,
      cacheReadUsd: money(f.cacheReadUsd) ?? 0,
      cacheWriteUsd: money(f.cacheWriteUsd) ?? 0,
      cacheWrite1hUsd: money(f.cacheWrite1hUsd) ?? 0,
      longPromptTokens: lpT,
      longPromptMultiplier: lpM,
    };
    try {
      if (isNew) {
        await aiApi.createPrice({...body, provider: f.provider, model: f.model.trim()} satisfies PriceInput);
        await onSaved(`${f.model.trim()} added. It can now be picked on the Model & keys tab.`);
      } else if (editing) {
        await aiApi.updatePrice(editing.id, body);
        await onSaved(`Prices of ${editing.model} saved. New requests are costed with them.`);
      }
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Could not save the prices.');
    } finally {
      setBusy(false);
    }
  };

  const field = (k: keyof Form, label: string, hint?: string) => (
    <label className="block">
      <span className="text-[13px] font-medium text-fg">{label}</span>
      <Input inputMode="decimal" value={f[k] as string} onChange={set(k)} className="mt-1" icon={<span className="text-xs">$</span>} />
      {hint && <span className="mt-1 block text-[11px] text-fg-subtle">{hint}</span>}
    </label>
  );

  return (
    <Drawer
      open={editing !== null}
      onClose={onClose}
      title={isNew ? 'Add a model to the price list' : `Prices of ${editing ? (editing.label ?? editing.model) : ''}`}
      sub="US dollars per million tokens, from the provider’s pricing page."
      width={520}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={submit} loading={busy}>
            {isNew ? 'Add model' : 'Save prices'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {err && <Notice tone="bad">{err}</Notice>}
        {isNew ? (
          <>
            <div>
              <span className="text-[13px] font-medium text-fg">Provider</span>
              <div className="mt-1">
                <Segmented
                  value={f.provider}
                  onChange={(v) => setF((x) => ({...x, provider: v}))}
                  options={[
                    {value: 'claude', label: 'Claude'},
                    {value: 'openai', label: 'OpenAI'},
                  ]}
                />
              </div>
            </div>
            <label className="block">
              <span className="text-[13px] font-medium text-fg">Model id</span>
              <Input value={f.model} onChange={set('model')} placeholder={f.provider === 'claude' ? 'claude-sonnet-5-5' : 'gpt-5-mini'} className="mt-1 font-mono" />
              <span className="mt-1 block text-[11px] text-fg-subtle">Exactly as the provider’s API names it. Use “Check” on the Model & keys tab after adding it.</span>
            </label>
          </>
        ) : (
          editing && (
            <div className="text-sm">
              <code className="font-mono text-fg-muted">{editing.model}</code> · {PROVIDER_LABEL[editing.provider]}
            </div>
          )
        )}
        <label className="block">
          <span className="text-[13px] font-medium text-fg">Name shown in the console</span>
          <Input value={f.label} onChange={set('label')} placeholder="e.g. Claude Sonnet 5.5" className="mt-1" />
        </label>
        <div className="grid grid-cols-2 gap-3">
          {field('inputUsd', 'Input')}
          {field('outputUsd', 'Output', 'Thinking counts as output.')}
          {field('cacheReadUsd', 'Cache read')}
          {(isNew ? f.provider : (editing?.provider ?? 'claude')) === 'claude' && (
            <>
              {field('cacheWriteUsd', 'Cache write, 5 min')}
              {field('cacheWrite1hUsd', 'Cache write, 1 hour')}
            </>
          )}
        </div>
        <div className="rounded-lg border border-line p-3">
          <div className="text-[13px] font-medium text-fg">Long prompts (optional)</div>
          <p className="mb-2 text-[11px] text-fg-subtle">Some models charge more for every token of a request whose prompt is longer than a threshold.</p>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="text-xs text-fg-muted">Above (prompt tokens)</span>
              <Input inputMode="numeric" value={f.longPromptTokens} onChange={set('longPromptTokens')} placeholder="100000" className="mt-1" />
            </label>
            <label className="block">
              <span className="text-xs text-fg-muted">Every price ×</span>
              <Input inputMode="decimal" value={f.longPromptMultiplier} onChange={set('longPromptMultiplier')} placeholder="5" className="mt-1" />
            </label>
          </div>
        </div>
      </div>
    </Drawer>
  );
};
