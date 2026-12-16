import {AlertTriangle, Building2, DollarSign, MessageCircleQuestion, ThumbsUp, Users} from 'lucide-react';
import {useCallback, type ReactNode} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Button, Card, CardHeader, Empty, KV, PageHeader, Segmented, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {EFFORT, FEEDBACK_REASON, TOOL_LABEL, usd, type AiOverview, type AiSettings} from '@/lib/ai';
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
const share = (n: number, total: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '—');

/**
 * The Virtual Assistant (Ask RealtyVA inside the app) runs on our own AI account: what it costs and how
 * it is used across every customer, which model answers, the price list, and each office's monthly limit.
 */
export const AiUsage = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'overview');
  const period = pick(params.get('period'), PERIODS, '30');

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

  const overview = useApiGet<AiOverview>(tab === 'overview' ? `/admin/ai?days=${period}&tz=${encodeURIComponent(TIME_ZONE)}` : null, 'Could not load usage.');
  // For model names and the "assistant is off" banner on every tab.
  const settings = useApiGet<AiSettings>('/admin/ai/settings', 'Could not load the settings.');
  const rt = settings.data?.runtime;

  return (
    <>
      <PageHeader
        title="Virtual Assistant"
        sub={
          rt && settings.data ? (
            <>
              Answering with <span className="font-medium text-fg-body">{modelLabel(settings.data, rt.model)}</span>
              {rt.provider === 'claude' && <> · {EFFORT[rt.effort].label} effort</>}
            </>
          ) : (
            'Usage, model and monthly limits'
          )
        }
        actions={tab === 'overview' ? <Segmented value={period} onChange={(v) => update({period: v})} options={RANGES} /> : undefined}
      />

      {rt && !rt.enabled && (
        <div className="mb-4">
          <Notice tone="bad">
            <span className="font-medium">Off for every office.</span>{' '}
            {!rt.serverEnabled
              ? 'ASSISTANT_ENABLED is off in the server .env.'
              : !rt.adminEnabled
                ? 'Turned off in Settings.'
                : `${settings.data?.keys[rt.provider].variable} is missing from the server .env.`}{' '}
            {tab !== 'settings' && (
              <button onClick={() => update({tab: 'settings'})} className="font-medium underline">
                Open Settings
              </button>
            )}
          </Notice>
        </div>
      )}

      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={(v: Tab) => update({tab: v})}
          tabs={[
            {value: 'overview', label: 'Overview'},
            {value: 'offices', label: 'Office Limits'},
            {value: 'settings', label: 'Settings'},
            {value: 'prices', label: 'Prices'},
          ]}
        />
      </div>

      {tab === 'overview' && <Overview data={overview.data} error={overview.error} update={update} settings={settings.data} />}
      {tab === 'settings' && <AiSettingsTab settings={settings} />}
      {tab === 'prices' && <AiPricesTab refreshKey={0} onChanged={() => void settings.reload()} />}
      {tab === 'offices' && <AiOrgsTab params={params} update={update} refreshKey={0} />}
    </>
  );
};

const modelLabel = (s: AiSettings, id: string) => s.models.find((m) => id.startsWith(m.model))?.label ?? id;

/** A plain table: label, then right-aligned numbers. No bars. */
const Rows = ({head, rows, empty}: {head: string[]; rows: {key: string; cells: ReactNode[]; tone?: 'bad'}[]; empty: string}) =>
  rows.length === 0 ? (
    <p className="py-4 text-center text-[13px] text-fg-subtle">{empty}</p>
  ) : (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-xs text-fg-subtle">
          {head.map((h, i) => (
            <th key={h} className={cx('pb-2 font-medium', i === 0 ? 'text-left' : 'text-right')}>
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r) => (
          <tr key={r.key}>
            {r.cells.map((c, i) => (
              <td key={i} className={cx('py-2', i === 0 ? 'pr-3 text-fg-body' : 'pl-3 text-right whitespace-nowrap tnum', i === 0 && r.tone === 'bad' && 'text-bad-ink', i > 0 && 'text-fg')}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );

const Overview = ({data: d, error, update, settings}: {data: AiOverview | null; error: {message: string} | null; update: Update; settings: AiSettings | null}) => {
  if (error && !d) return <Empty icon={<AlertTriangle size={18} />} title="Could not load usage" body={error.message} />;
  if (!d)
    return (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({length: 8}, (_, i) => (
          <div key={i} className="h-28 animate-pulse rounded-xl bg-surface-2" />
        ))}
      </div>
    );

  const k = d.kpis;
  const m = d.month;
  const hourly = d.range.bucket === 'hour';
  const trend = d.trend.map((t) => ({t: t.t, cost: t.costMicros / 1_000_000, questions: t.questions, requests: t.requests}));
  const tokenTotal = k.tokens.input + k.tokens.cacheRead + k.tokens.cacheWrite + k.tokens.output;
  const name = (id: string) => (settings ? modelLabel(settings, id) : id);
  const empty = k.requests === 0;
  const monthName = new Date(`${m.period}-01T00:00:00Z`).toLocaleDateString('en-US', {month: 'long', timeZone: 'UTC'});
  const offices = (ofilter: string) => update({tab: 'offices', ofilter, opage: null});

  return (
    <div className="space-y-4">
      {m.over > 0 && (
        <Notice tone="bad">
          <span className="font-medium">{m.over === 1 ? '1 office has' : `${m.over} offices have`} reached the monthly limit.</span>{' '}
          <button onClick={() => offices('over')} className="font-medium underline">
            View
          </button>
        </Notice>
      )}
      {m.near > 0 && (
        <Notice tone="warn">
          {m.near === 1 ? '1 office is' : `${m.near} offices are`} close to the monthly limit.{' '}
          <button onClick={() => offices('near')} className="font-medium underline">
            View
          </button>
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Spend"
          value={usd(k.costMicros)}
          delta={change(k.costMicros, k.prevCostMicros)}
          goodWhen="down"
          hint={k.estimatedMicros > 0 ? `${usd(k.estimatedMicros)} estimated` : `${usd(k.costPerQuestionMicros, {exact: true})} per question`}
          icon={<DollarSign size={15} />}
          spark={trend.map((t) => t.cost)}
        />
        <Stat label="Questions" value={num(k.questions)} delta={change(k.questions, k.prevQuestions)} hint={`${num(k.chats)} chats`} icon={<MessageCircleQuestion size={15} />} />
        <Stat label="People using it" value={num(k.users)} delta={change(k.users, k.prevUsers)} hint={`${num(k.offices)} offices`} icon={<Users size={15} />} />
        <Stat
          label="Helpful answers"
          value={d.feedback.helpfulPct === null ? '—' : pct(d.feedback.helpfulPct, 0)}
          hint={`${num(d.feedback.up)} helpful · ${num(d.feedback.down)} not`}
          icon={<ThumbsUp size={15} />}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Spend" sub={hourly ? 'Per hour' : 'Per day'} />
          {empty ? (
            <Empty icon={<DollarSign size={18} />} title="No use in this period" />
          ) : (
            <LineChart data={trend} x="t" series={SPEND} xFmt={(v) => bucketLabel(v, hourly)} fmt={(v) => usd(v * 1_000_000)} height={230} area />
          )}
        </Card>
        <Card>
          <CardHeader title={monthName} sub="This month, all offices" />
          <div className="text-[28px] leading-none font-bold tracking-tight text-fg tnum">{usd(m.costMicros)}</div>
          <div className="mt-1.5 text-xs text-fg-subtle">
            On track for <span className="font-medium text-fg-body">{usd(m.projectedMicros)}</span> · last month {usd(m.lastMonthCostMicros)}
          </div>
          <div className="mt-4 divide-y divide-line">
            <KV k="Offices using it">{num(m.offices)}</KV>
            <KV k="Model requests">{num(m.requests)}</KV>
            <KV k="Near the limit">
              {m.near ? (
                <button className="font-medium text-warn-ink hover:underline" onClick={() => offices('near')}>
                  {num(m.near)}
                </button>
              ) : (
                '0'
              )}
            </KV>
            <KV k="Limit reached">
              {m.over ? (
                <button className="font-medium text-bad-ink hover:underline" onClick={() => offices('over')}>
                  {num(m.over)}
                </button>
              ) : (
                '0'
              )}
            </KV>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Questions" sub="One question can take several model requests" right={<Legend series={USE} />} />
          {empty ? (
            <Empty icon={<MessageCircleQuestion size={18} />} title="No questions in this period" />
          ) : (
            <LineChart data={trend} x="t" series={USE} xFmt={(v) => bucketLabel(v, hourly)} fmt={compact} height={220} />
          )}
        </Card>
        <Card>
          <CardHeader title="Tokens" sub={k.cacheHitPct === null ? undefined : `${pct(k.cacheHitPct, 0)} of input read from cache`} />
          <Rows
            head={['Kind', 'Tokens', 'Share']}
            empty="Nothing yet"
            rows={[
              {key: 'cr', cells: ['Read from cache', compact(k.tokens.cacheRead), share(k.tokens.cacheRead, tokenTotal)]},
              {key: 'cw', cells: ['Written to cache', compact(k.tokens.cacheWrite), share(k.tokens.cacheWrite, tokenTotal)]},
              {key: 'in', cells: ['Fresh input', compact(k.tokens.input), share(k.tokens.input, tokenTotal)]},
              {key: 'out', cells: ['Output', compact(k.tokens.output), share(k.tokens.output, tokenTotal)]},
            ].filter(() => tokenTotal > 0)}
          />
          {(k.refusals > 0 || k.cutOff > 0) && (
            <div className="mt-3 divide-y divide-line border-t border-line">
              {k.refusals > 0 && <KV k="Declined to answer">{num(k.refusals)}</KV>}
              {k.cutOff > 0 && <KV k="Cut off at the limit">{num(k.cutOff)}</KV>}
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader title="Models" />
          <Rows
            head={['Model', 'Requests', 'Spend']}
            empty="No requests in this period"
            rows={d.byModel.map((b) => ({key: b.model, cells: [name(b.model), num(b.requests), `${usd(b.costMicros)}${b.estimatedMicros > 0 ? '*' : ''}`]}))}
          />
        </Card>
        <Card>
          <CardHeader title="Tools used" />
          <Rows
            head={['Tool', 'Uses', 'Failed']}
            empty="No tools used in this period"
            rows={d.tools.map((t) => ({key: t.tool, tone: t.failed ? 'bad' : undefined, cells: [TOOL_LABEL(t.tool), num(t.calls), t.failed ? num(t.failed) : '—']}))}
          />
        </Card>
        <Card>
          <CardHeader title="Answer quality" />
          <div className="divide-y divide-line">
            <KV k="Rated helpful">{num(d.feedback.up)}</KV>
            <KV k="Rated not helpful">{num(d.feedback.down)}</KV>
            {d.feedback.reasons.map((r) => (
              <KV key={r.reason} k={`· ${FEEDBACK_REASON[r.reason] ?? r.reason}`}>
                {num(r.count)}
              </KV>
            ))}
            <KV k="Made-up references">
              <span title="Records an answer linked to but never looked up (this month)">{num(m.madeUpRefs)}</span>
            </KV>
            <KV k="Unsupported claims">
              <span title="Facts in answers that nothing looked up supports (this month)">{num(m.ungroundedClaims)}</span>
            </KV>
          </div>
        </Card>
      </div>

      <Card pad={false}>
        <div className="px-5 pt-5 pb-3">
          <CardHeader
            title="Top offices this month"
            right={
              <Button variant="ghost" size="sm" onClick={() => update({tab: 'offices', osort: 'spend', ofilter: 'active', opage: null})}>
                View All
              </Button>
            }
          />
        </div>
        {d.topOffices.length === 0 ? (
          <Empty icon={<Building2 size={18} />} title="No office has used it this month" />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-line bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2 pl-5 font-medium">Office</th>
                <th className="hidden px-3 text-right font-medium sm:table-cell">Requests</th>
                <th className="px-3 text-right font-medium">Spent</th>
                <th className="px-3 text-right font-medium">Limit</th>
                <th className="pr-5 text-right font-medium">Used</th>
              </tr>
            </thead>
            <tbody>
              {d.topOffices.map((o) => (
                <tr key={o.id} className="border-t border-line/70 first:border-t-0">
                  <td className="py-2.5 pl-5">
                    <div className="font-medium text-fg">{o.name}</div>
                    <div className="text-[11px] text-fg-subtle">
                      {o.plan} · {num(o.users)} {o.users === 1 ? 'person' : 'people'}
                    </div>
                  </td>
                  <td className="hidden px-3 text-right text-fg-body tnum sm:table-cell">{num(o.requests)}</td>
                  <td className="px-3 text-right font-medium text-fg tnum">{usd(o.usedMicros)}</td>
                  <td className="px-3 text-right text-fg-muted tnum">{usd(o.budgetMicros)}</td>
                  <td className={cx('pr-5 text-right font-medium tnum', o.share !== null && o.share >= 100 ? 'text-bad-ink' : o.share !== null && o.share >= 80 ? 'text-warn-ink' : 'text-good-ink')}>
                    {o.share === null ? '—' : pct(Math.min(o.share, 999), 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <p className="text-xs text-fg-subtle">RealtyVA’s own office is left out.{d.byModel.some((b) => b.estimatedMicros > 0) && ' * Partly estimated from tokens.'}</p>
    </div>
  );
};
