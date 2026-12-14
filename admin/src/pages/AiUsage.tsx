import {AlertTriangle, Bot, Building2, DollarSign, MessageCircleQuestion, RefreshCw, ThumbsUp, Users, Zap} from 'lucide-react';
import {useCallback, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {BarChart, BarList, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Badge, Button, Card, CardHeader, Empty, IconButton, KV, PageHeader, Progress, Segmented, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {EFFORT, FEEDBACK_REASON, PROVIDER_LABEL, TOOL_LABEL, usd, type AiOverview, type AiSettings} from '@/lib/ai';
import {TIME_ZONE} from '@/lib/dashboard';
import {compact, cx, num, pct} from '@/lib/format';
import {pick, type Update} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {AiOrgsTab} from './AiOrgs';
import {AiPricesTab} from './AiPrices';
import {AiSettingsTab} from './AiSettings';
import {bucketLabel, RANGES} from './Dashboard';
import {Notice} from './NangoForms';

const TABS = ['overview', 'settings', 'prices', 'offices'] as const;
type Tab = (typeof TABS)[number];
const PERIODS = ['1', '7', '30', '90'] as const;
/** Query values left out of the URL when they are the default. */
const DEFAULTS: Record<string, string> = {tab: 'overview', period: '30', ofilter: 'all', osort: 'spend', opage: '1'};

const change = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : undefined);

const SPEND: Series[] = [{key: 'cost', label: 'Spend', color: 'var(--s1)'}];
const USE: Series[] = [
  {key: 'questions', label: 'Questions', color: 'var(--s2)'},
  {key: 'requests', label: 'Model requests', color: 'var(--s4)'},
];

/**
 * Ask RealtyVA, the assistant inside the app, runs on our own AI account: this page shows what it costs
 * and how it is used across every customer, and is where staff pick the model, keep the price list and
 * set how much each office may spend a month. Changes reach every office on its next message.
 */
export const AiUsage = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'overview');
  const period = pick(params.get('period'), PERIODS, '30');
  const [refreshKey, setRefreshKey] = useState(0);

  const update = useCallback<Update>(
    (next) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(next)) {
            if (v === null || v === '' || DEFAULTS[k] === v) p.delete(k);
            else p.set(k, v);
          }
          return p;
        },
        {replace: true},
      ),
    [setParams],
  );

  const overview = useApiGet<AiOverview>(tab === 'overview' ? `/admin/ai?days=${period}&tz=${encodeURIComponent(TIME_ZONE)}` : null, 'Could not load AI usage.');
  // For model names and the "assistant is off" banner on every tab.
  const settings = useApiGet<AiSettings>('/admin/ai/settings', 'Could not load the AI settings.');
  const rt = settings.data?.runtime;

  return (
    <>
      <PageHeader
        title="AI assistant"
        sub="Ask RealtyVA, the assistant inside the app, answers on our own AI account. See what it costs, choose the model, and set what each office may spend."
        actions={
          <>
            {tab === 'overview' && <Segmented value={period} onChange={(v) => update({period: v})} options={RANGES} />}
            <IconButton
              label="Refresh"
              onClick={() => {
                setRefreshKey((n) => n + 1);
                void settings.reload();
                if (tab === 'overview') void overview.reload();
              }}
              disabled={overview.loading && tab === 'overview'}
            >
              <RefreshCw size={16} className={cx(overview.loading && tab === 'overview' && 'animate-spin')} />
            </IconButton>
          </>
        }
      />

      {rt && !rt.enabled && (
        <div className="mb-4">
          <Notice tone="bad">
            <span className="font-medium">The assistant is off for every office.</span>{' '}
            {!rt.serverEnabled
              ? 'ASSISTANT_ENABLED is off in the server’s .env (this one needs a restart to change).'
              : !rt.adminEnabled
                ? 'It was switched off on the Model & keys tab.'
                : `${settings.data?.keys[rt.provider].variable} is missing from the server’s .env.`}{' '}
            {tab !== 'settings' && (
              <button onClick={() => update({tab: 'settings'})} className="font-medium underline">
                Open Model & keys
              </button>
            )}
          </Notice>
        </div>
      )}

      <Card pad={false} className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3">
          <Tabs
            value={tab}
            onChange={(v: Tab) => update({tab: v})}
            tabs={[
              {value: 'overview', label: 'Overview'},
              {value: 'settings', label: 'Model & keys'},
              {value: 'prices', label: 'Prices'},
              {value: 'offices', label: 'Office limits'},
            ]}
          />
          {rt && (
            <div className="flex items-center gap-2 py-2 pr-2 text-xs text-fg-muted">
              <Bot size={14} />
              <span>
                Answering with <span className="font-medium text-fg">{modelLabel(settings.data!, rt.model)}</span>
                {rt.provider === 'claude' && <> · {EFFORT[rt.effort].label.toLowerCase()} effort</>}
              </span>
              {rt.source === 'env' && (
                <Badge tone="neutral" title="Nobody has saved settings in the admin console yet, so the server’s .env decides.">
                  from .env
                </Badge>
              )}
            </div>
          )}
        </div>
      </Card>

      {tab === 'overview' && <Overview data={overview.data} error={overview.error} update={update} settings={settings.data} />}
      {tab === 'settings' && <AiSettingsTab settings={settings} />}
      {tab === 'prices' && <AiPricesTab refreshKey={refreshKey} onChanged={() => void settings.reload()} />}
      {tab === 'offices' && <AiOrgsTab params={params} update={update} refreshKey={refreshKey} />}
    </>
  );
};

const modelLabel = (s: AiSettings, id: string) => s.models.find((m) => id.startsWith(m.model))?.label ?? id;

const Overview = ({data: d, error, update, settings}: {data: AiOverview | null; error: {message: string} | null; update: Update; settings: AiSettings | null}) => {
  if (error && !d) return <Empty icon={<AlertTriangle size={18} />} title="Could not load AI usage" body={error.message} />;
  if (!d)
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {Array.from({length: 6}, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl bg-surface-2" />
        ))}
      </div>
    );

  const k = d.kpis;
  const m = d.month;
  const hourly = d.range.bucket === 'hour';
  const trend = d.trend.map((t) => ({t: t.t, cost: t.costMicros / 1_000_000, questions: t.questions, requests: t.requests}));
  const promptTokens = k.tokens.input + k.tokens.cacheRead + k.tokens.cacheWrite;
  const name = (id: string) => (settings ? modelLabel(settings, id) : id);
  const empty = k.requests === 0;

  return (
    <div className="space-y-4">
      {m.over > 0 && (
        <Notice tone="bad">
          <span className="font-medium">{m.over === 1 ? '1 office has' : `${m.over} offices have`} used up this month’s allowance.</span> Their people cannot use the assistant until the 1st, unless
          you raise it.{' '}
          <button onClick={() => update({tab: 'offices', ofilter: 'over', opage: null})} className="font-medium underline">
            Show them
          </button>
        </Notice>
      )}
      {m.near > 0 && (
        <Notice tone="warn">
          {m.near === 1 ? '1 office is' : `${m.near} offices are`} close to this month’s allowance.{' '}
          <button onClick={() => update({tab: 'offices', ofilter: 'near', opage: null})} className="font-medium underline">
            See which
          </button>
        </Notice>
      )}
      {k.estimatedMicros > 0 && (
        <Notice tone="info">
          {usd(k.estimatedMicros)} of this period’s spend is worked out from tokens at today’s prices: those requests ran before each request’s cost was saved. Office allowances always used the real
          cost.
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat
          label="Spend"
          value={usd(k.costMicros)}
          delta={change(k.costMicros, k.prevCostMicros)}
          goodWhen="down"
          hint="vs period before"
          icon={<DollarSign size={15} />}
          spark={trend.map((t) => t.cost)}
        />
        <Stat label="Questions asked" value={num(k.questions)} delta={change(k.questions, k.prevQuestions)} hint={`${num(k.chats)} chats`} icon={<MessageCircleQuestion size={15} />} />
        <Stat label="Cost per question" value={usd(k.costPerQuestionMicros, {exact: true})} hint={`${num(k.requests)} model requests`} icon={<Zap size={15} />} />
        <Stat label="People using it" value={num(k.users)} delta={change(k.users, k.prevUsers)} hint={`in ${num(k.offices)} offices`} icon={<Users size={15} />} />
        <Stat
          label="Helpful answers"
          value={d.feedback.helpfulPct === null ? '—' : pct(d.feedback.helpfulPct, 0)}
          hint={`${num(d.feedback.up)} 👍 · ${num(d.feedback.down)} 👎`}
          icon={<ThumbsUp size={15} />}
        />
        <Stat label="Read from cache" value={k.cacheHitPct === null ? '—' : pct(k.cacheHitPct, 0)} hint="of prompt tokens (cheaper)" icon={<Bot size={15} />} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title={`Spend per ${hourly ? 'hour' : 'day'}`} sub="What the assistant cost us, at the price list’s rates" />
          {empty ? (
            <Empty icon={<DollarSign size={18} />} title="No assistant use in this period" />
          ) : (
            <BarChart data={trend} x="t" series={SPEND} xFmt={(v) => bucketLabel(v, hourly)} fmt={(v) => usd(v * 1_000_000)} height={240} />
          )}
        </Card>
        <Card>
          <CardHeader title={`This month (${new Date(`${m.period}-01T00:00:00Z`).toLocaleDateString('en-US', {month: 'long', timeZone: 'UTC'})})`} sub="Against every office’s allowance (UTC month)" />
          <div className="text-[28px] leading-none font-bold tracking-tight text-fg">{usd(m.costMicros)}</div>
          <div className="mt-1 text-xs text-fg-subtle">
            On track for about <span className="font-medium text-fg-body">{usd(m.projectedMicros)}</span> · last month {usd(m.lastMonthCostMicros)}
          </div>
          <div className="mt-4 space-y-0.5">
            <KV k="Offices using it">{num(m.offices)}</KV>
            <KV k="Model requests">{num(m.requests)}</KV>
            <KV k="Near their allowance">
              {m.near ? (
                <button className="font-medium text-warn-ink underline" onClick={() => update({tab: 'offices', ofilter: 'near', opage: null})}>
                  {num(m.near)}
                </button>
              ) : (
                '0'
              )}
            </KV>
            <KV k="Used it all up">
              {m.over ? (
                <button className="font-medium text-bad-ink underline" onClick={() => update({tab: 'offices', ofilter: 'over', opage: null})}>
                  {num(m.over)}
                </button>
              ) : (
                '0'
              )}
            </KV>
            <KV k="Made-up references">
              <span title="Links to records the answer named but never looked up. More than 1 per 100 requests is a quality problem.">{num(m.madeUpRefs)}</span>
            </KV>
            <KV k="Unsupported claims">
              <span title="Names, numbers, dates or statuses in answers that nothing the assistant looked up supports.">{num(m.ungroundedClaims)}</span>
            </KV>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Questions and model requests" sub="One question can take several requests while the assistant looks things up" />
          {empty ? (
            <Empty icon={<MessageCircleQuestion size={18} />} title="No questions in this period" />
          ) : (
            <LineChart data={trend} x="t" series={USE} xFmt={(v) => bucketLabel(v, hourly)} fmt={compact} height={220} />
          )}
        </Card>
        <Card>
          <CardHeader title="Where the money goes" sub="Tokens in this period" />
          {promptTokens + k.tokens.output === 0 ? (
            <p className="text-sm text-fg-subtle">Nothing yet.</p>
          ) : (
            <>
              <SegmentBar
                fmt={compact}
                items={[
                  {label: 'Read from cache', value: k.tokens.cacheRead, color: 'var(--s3)'},
                  {label: 'Written to cache', value: k.tokens.cacheWrite, color: 'var(--s5)'},
                  {label: 'Fresh input', value: k.tokens.input, color: 'var(--s1)'},
                  {label: 'Output', value: k.tokens.output, color: 'var(--s8)'},
                ]}
              />
              <p className="mt-3 text-xs text-fg-subtle">
                Cache reads cost about a tenth of fresh input, so a high cache share keeps the bill down. Output (including {compact(k.tokens.thinking)} thinking tokens) is the most expensive kind.
              </p>
              {(k.refusals > 0 || k.cutOff > 0) && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {k.refusals > 0 && (
                    <Badge tone="warn" title="The model declined to answer for safety reasons">
                      {num(k.refusals)} declined
                    </Badge>
                  )}
                  {k.cutOff > 0 && (
                    <Badge tone="warn" title="The answer hit the output limit and was cut short">
                      {num(k.cutOff)} cut off
                    </Badge>
                  )}
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader title="By model" sub="Spend and requests per model" />
          {d.byModel.length === 0 ? (
            <p className="text-sm text-fg-subtle">No requests in this period.</p>
          ) : (
            <BarList
              fmt={(v) => usd(v)}
              items={d.byModel.map((b, i) => ({
                label: name(b.model),
                value: b.costMicros,
                sub: `${num(b.requests)} requests${b.estimatedMicros > 0 ? ' · partly estimated' : ''}`,
                color: `var(--s${(i % 8) + 1})`,
              }))}
            />
          )}
        </Card>
        <Card>
          <CardHeader title="What it was asked to do" sub="Tools the assistant used" />
          {d.tools.length === 0 ? (
            <p className="text-sm text-fg-subtle">No tools used in this period.</p>
          ) : (
            <BarList
              items={d.tools.map((t) => ({
                label: TOOL_LABEL(t.tool),
                value: t.calls,
                sub: [t.writes ? `${num(t.done)} of ${num(t.writes)} changes done` : null, t.declined ? `${num(t.declined)} declined` : null, t.failed ? `${num(t.failed)} failed` : null]
                  .filter(Boolean)
                  .join(' · '),
                color: t.failed ? 'var(--bad)' : 'var(--s2)',
              }))}
            />
          )}
        </Card>
        <Card>
          <CardHeader title="Answer quality" sub="Thumbs people gave answers" />
          {d.feedback.up + d.feedback.down === 0 ? (
            <p className="text-sm text-fg-subtle">No ratings in this period.</p>
          ) : (
            <>
              <SegmentBar
                items={[
                  {label: 'Helpful', value: d.feedback.up, color: 'var(--s3)'},
                  {label: 'Not helpful', value: d.feedback.down, color: 'var(--s8)'},
                ]}
              />
              {d.feedback.reasons.length > 0 && (
                <div className="mt-4 space-y-0.5">
                  {d.feedback.reasons.map((r) => (
                    <KV key={r.reason} k={FEEDBACK_REASON[r.reason] ?? r.reason}>
                      {num(r.count)}
                    </KV>
                  ))}
                </div>
              )}
            </>
          )}
        </Card>
      </div>

      <Card>
        <CardHeader
          title="Biggest spenders this month"
          sub="Offices by spend against their allowance"
          right={
            <Button variant="ghost" size="sm" onClick={() => update({tab: 'offices', osort: 'spend', ofilter: 'active', opage: null})}>
              All offices
            </Button>
          }
        />
        {d.topOffices.length === 0 ? (
          <Empty icon={<Building2 size={18} />} title="No office has used the assistant this month" />
        ) : (
          <ul className="divide-y divide-line">
            {d.topOffices.map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-3 py-2.5">
                <div className="min-w-40 flex-1">
                  <div className="font-medium text-fg">{o.name}</div>
                  <div className="text-[11px] text-fg-subtle">
                    {o.plan} · {num(o.requests)} requests · {num(o.users)} {o.users === 1 ? 'person' : 'people'}
                  </div>
                </div>
                <div className="w-56">
                  <Progress
                    value={Math.min(o.usedMicros, o.budgetMicros || 1)}
                    max={o.budgetMicros || 1}
                    tone={o.share !== null && o.share >= 100 ? 'bad' : o.share !== null && o.share >= 80 ? 'warn' : 'good'}
                  />
                </div>
                <div className="w-40 text-right text-sm tnum">
                  <span className="font-medium text-fg">{usd(o.usedMicros)}</span> <span className="text-fg-subtle">of {usd(o.budgetMicros)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <p className="text-xs text-fg-subtle">
        Now answering with {PROVIDER_LABEL[d.runtime.provider]} · {name(d.runtime.model)}
        {d.runtime.provider === 'claude' ? ` · ${EFFORT[d.runtime.effort].label.toLowerCase()} effort` : ''}. RealtyVA staff’s own office is left out of every number here.
      </p>
    </div>
  );
};
