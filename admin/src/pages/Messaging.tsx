import {AlertTriangle, ArrowRightLeft, Building2, CheckCircle2, Clock, MessageSquare, Phone, PhoneCall, RefreshCw, Reply, X} from 'lucide-react';
import {useCallback, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {BarChart, BarList, Heatmap, Legend, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Button, Card, CardHeader, Empty, IconButton, KV, PageHeader, Segmented, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {TIME_ZONE, type DashboardRange} from '@/lib/dashboard';
import {compact, cx, dateTime, duration, num, pct, timeAgo} from '@/lib/format';
import {CALL_OUTCOME, pick, type MessagingOrgList, type MessagingOverview, type Update} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {bucketLabel, RANGES} from './Dashboard';
import {MessagingLogTab} from './MessagingLog';
import {MessagingOrgsTab} from './MessagingOrgs';
import {Notice} from './NangoForms';

const TABS = ['overview', 'organizations', 'log'] as const;
type Tab = (typeof TABS)[number];
const PERIODS = ['1', '7', '30', '90'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Query values left out of the URL when they are the default. Organization and log tabs keep their own (prefixed) keys. */
const DEFAULTS: Record<string, string> = {tab: 'overview', period: '30', ofilter: 'all', osort: 'texts', opage: '1', kind: 'texts', lstatus: 'all', lpage: '1', lsize: '25'};
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Percent change, or nothing to show when there was nothing before. */
const change = (cur: number, prev: number) => (prev > 0 ? ((cur - prev) / prev) * 100 : undefined);
const orDash = (v: number | null, f: (n: number) => string) => (v === null ? '—' : f(v));

/**
 * SMS & Calls: how the AI's texting and calling is going across every customer, why texts fail,
 * which organizations need a look (Telnyx key rejected, no number, low delivery), and a log of
 * every text and call. Each organization sends through its own Telnyx account.
 */
export const Messaging = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'overview');
  const period = pick(params.get('period'), PERIODS, '30');
  const org = UUID.test(params.get('org') ?? '') ? (params.get('org') as string) : null;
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

  const tz = encodeURIComponent(TIME_ZONE);
  const overview = useApiGet<MessagingOverview>(`/admin/messaging?days=${period}&tz=${tz}${org ? `&org=${org}` : ''}`, 'Could not load SMS & calls.');
  // The organization's name for the "showing one organization" chip.
  const orgLookup = useApiGet<MessagingOrgList>(org ? `/admin/messaging/organizations?days=${period}&tz=${tz}&q=${org}` : null, 'Could not load the organization.');
  const orgName = org ? (orgLookup.data?.rows[0]?.name ?? null) : null;

  return (
    <>
      <PageHeader
        title="SMS & Calls"
        sub="The AI’s texts and calls to leads across every customer. Each organization sends through its own Telnyx account."
        actions={
          <>
            <Segmented value={period} onChange={(v) => update({period: v, opage: null, lpage: null})} options={RANGES} />
            <IconButton
              label="Refresh"
              onClick={() => {
                setRefreshKey((n) => n + 1);
                if (tab === 'overview') void overview.reload();
              }}
              disabled={overview.loading}
            >
              <RefreshCw size={16} className={cx(overview.loading && 'animate-spin')} />
            </IconButton>
          </>
        }
      />

      {org && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-brand-500/30 bg-brand-500/5 px-3 py-2 text-[13px] text-fg-body">
          <Building2 size={15} className="text-brand-500" />
          Showing only{' '}
          <Link to={`/organizations/${org}`} className="font-medium text-fg hover:underline">
            {orgName ?? 'one organization'}
          </Link>
          <button onClick={() => update({org: null, lpage: null})} className="ml-auto inline-flex items-center gap-1 text-fg-muted hover:text-fg">
            <X size={14} /> Show all
          </button>
        </div>
      )}

      <div className="mb-4">
        <Tabs
          value={tab}
          onChange={(v: Tab) => update({tab: v})}
          tabs={[
            {value: 'overview', label: 'Overview'},
            {value: 'organizations', label: 'Organizations'},
            {value: 'log', label: 'Texts & calls log'},
          ]}
        />
      </div>

      {tab === 'overview' &&
        (overview.error && !overview.data ? (
          <Card>
            <Empty icon={<AlertTriangle size={18} />} title="Could not load SMS & calls" body={overview.error.message} />
          </Card>
        ) : !overview.data ? (
          <OverviewSkeleton />
        ) : (
          <Overview d={overview.data} scoped={Boolean(org)} update={update} />
        ))}
      {tab === 'organizations' && <MessagingOrgsTab params={params} update={update} period={period as `${DashboardRange}`} refreshKey={refreshKey} />}
      {tab === 'log' && <MessagingLogTab params={params} update={update} period={period as `${DashboardRange}`} org={org} refreshKey={refreshKey} />}
    </>
  );
};

const OverviewSkeleton = () => (
  <div className="space-y-4">
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
      {Array.from({length: 6}, (_, i) => (
        <div key={i} className="h-[116px] animate-pulse rounded-xl bg-surface-2" />
      ))}
    </div>
    <div className="grid gap-4 xl:grid-cols-2">
      <div className="h-80 animate-pulse rounded-xl bg-surface-2" />
      <div className="h-80 animate-pulse rounded-xl bg-surface-2" />
    </div>
  </div>
);

const TEXT_SERIES: Series[] = [
  {key: 'delivered', label: 'Delivered', color: 'var(--s1)'},
  {key: 'waiting', label: 'No receipt yet', color: 'var(--s5)'},
  {key: 'failed', label: 'Failed', color: 'var(--s8)'},
];
const CALL_SERIES: Series[] = [
  {key: 'calls', label: 'Calls', color: 'var(--s3)'},
  {key: 'connected', label: 'Talked to the lead', color: 'var(--s1)'},
];

const Overview = ({d, scoped, update}: {d: MessagingOverview; scoped: boolean; update: Update}) => {
  const hourly = d.range.bucket === 'hour';
  const per = hourly ? 'hour' : 'day';
  const trend = d.trend.map((r) => ({...r, waiting: Math.max(0, r.sent - r.delivered - r.failed)}));
  const {texts: t, calls: c} = d;
  const outcomeTotal = d.callOutcomes.reduce((n, o) => n + o.count, 0);
  const replies = d.replyHeatmap.flat().reduce((a, b) => a + b, 0);
  const showAttention = () => update({tab: 'organizations', ofilter: 'attention', opage: null});

  return (
    <div className="space-y-4">
      {/* What needs doing, before the numbers. */}
      {d.accounts.keyRejected > 0 && (
        <Notice tone="bad">
          <span className="font-medium">{d.accounts.keyRejected === 1 ? '1 organization’s' : `${d.accounts.keyRejected} organizations’`} Telnyx key is being rejected.</span> Their AI texts and calls
          are failing until they reconnect Telnyx.{' '}
          <button onClick={showAttention} className="font-medium underline">
            Show them
          </button>
        </Notice>
      )}
      {t.deliveryRate !== null && t.delivered + t.failed >= 20 && t.deliveryRate < 90 && (
        <Notice tone="warn">Only {pct(t.deliveryRate)} of texts were delivered. See “Why texts fail” below; carrier filtering and unregistered (10DLC) numbers are the usual causes.</Notice>
      )}
      {!scoped && d.accounts.missing > 0 && (
        <Notice tone="info">
          {d.accounts.connected} of {d.accounts.organizations} organizations have Telnyx connected. The others cannot text or call their leads.{' '}
          <button onClick={() => update({tab: 'organizations', ofilter: 'no_account', opage: null})} className="font-medium underline">
            See which
          </button>
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
        <Stat
          label="Texts sent"
          value={compact(t.sent)}
          delta={change(t.sent, t.prev.sent)}
          hint={`${num(t.byAi)} by AI · ${num(t.byAgent)} by agents`}
          icon={<MessageSquare size={15} />}
          spark={trend.map((r) => r.sent)}
        />
        <Stat
          label="Delivered"
          value={orDash(t.deliveryRate, (v) => pct(v))}
          hint={t.failed ? `${num(t.failed)} failed${t.prev.deliveryRate !== null ? ` · was ${pct(t.prev.deliveryRate)}` : ''}` : 'None failed'}
          icon={<CheckCircle2 size={15} />}
        />
        <Stat label="Leads who replied" value={orDash(t.replyRate, (v) => pct(v))} hint={`${num(t.leadsReplied)} of ${num(t.leadsTexted)} leads texted`} icon={<Reply size={15} />} />
        <Stat
          label="AI calls"
          value={compact(c.placed)}
          delta={change(c.placed, c.prev.placed)}
          hint={c.live ? `${c.live} on the line now` : undefined}
          icon={<Phone size={15} />}
          spark={trend.map((r) => r.calls)}
        />
        <Stat label="Reached a person" value={orDash(c.connectRate, (v) => pct(v))} hint={`${num(c.connected)} talked · ${num(c.voicemail)} voicemail`} icon={<PhoneCall size={15} />} />
        <Stat
          label="Talk time"
          value={c.minutes >= 60 ? duration(c.minutes * 60) : `${c.minutes}m`}
          delta={change(c.minutes, c.prev.minutes)}
          hint={c.avgConnectedSeconds ? `${duration(c.avgConnectedSeconds)} per conversation` : undefined}
          icon={<Clock size={15} />}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title={`Texts per ${per}`} sub={`${num(t.sent)} sent · ${num(t.received)} replies from leads`} right={<Legend series={TEXT_SERIES} />} />
          {t.sent ? (
            <BarChart data={trend} x="t" series={TEXT_SERIES} xFmt={(v) => bucketLabel(v, hourly)} fmt={compact} height={240} />
          ) : (
            <Empty icon={<MessageSquare size={18} />} title="No texts sent in this period" />
          )}
        </Card>
        <Card>
          <CardHeader title={`AI calls per ${per}`} sub={`${num(c.placed)} calls · ${num(c.minutes)} minutes`} right={<Legend series={CALL_SERIES} />} />
          {c.placed ? (
            <LineChart data={trend} x="t" series={CALL_SERIES} xFmt={(v) => bucketLabel(v, hourly)} fmt={compact} height={240} />
          ) : (
            <Empty icon={<Phone size={18} />} title="No calls in this period" />
          )}
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader title="How calls ended" sub={outcomeTotal ? `${num(outcomeTotal)} calls` : undefined} />
          {outcomeTotal ? (
            <BarList
              items={d.callOutcomes.map((o) => ({
                label: CALL_OUTCOME[o.outcome]?.label ?? o.outcome,
                value: o.count,
                sub: pct((o.count / outcomeTotal) * 100, 0),
                color: CALL_OUTCOME[o.outcome]?.color,
              }))}
              fmt={num}
            />
          ) : (
            <p className="py-8 text-center text-sm text-fg-subtle">No calls yet.</p>
          )}
        </Card>

        <Card>
          <CardHeader title="Who texted leads" />
          {t.sent ? (
            <SegmentBar
              items={[
                {label: 'AI', value: t.byAi, color: 'var(--s1)'},
                {label: 'Agents', value: t.byAgent, color: 'var(--s3)'},
              ]}
              fmt={num}
            />
          ) : (
            <p className="py-3 text-sm text-fg-subtle">No texts yet.</p>
          )}
          <div className="mt-3 divide-y divide-line">
            <KV k="Leads texted">{num(t.leadsTexted)}</KV>
            <KV k="Leads who replied">{num(t.leadsReplied)}</KV>
            <KV k="Replies received">{num(t.received)}</KV>
            <KV k="Opted out (STOP)">
              {num(d.optOuts.current)}
              {d.optOuts.prev > 0 && <span className="ml-1.5 text-xs text-fg-subtle">was {num(d.optOuts.prev)}</span>}
            </KV>
          </div>
        </Card>

        <Card>
          <CardHeader title="Handed to agents" sub="Live transfers from AI calls" />
          <div className="divide-y divide-line">
            <KV k="Transfers">
              <span className="inline-flex items-center gap-1.5">
                <ArrowRightLeft size={13} className="text-fg-subtle" />
                {num(d.transfers.total)}
              </span>
            </KV>
            <KV k="Agent took the call">
              {num(d.transfers.connected)}
              {d.transfers.total > 0 && <span className="ml-1.5 text-xs text-fg-subtle">{pct((d.transfers.connected / d.transfers.total) * 100, 0)}</span>}
            </KV>
            <KV k="No agent answered">{num(d.transfers.no_agent)}</KV>
            <KV k="Lead hung up while waiting">{num(d.transfers.abandoned)}</KV>
            <KV k="Asked not to be called">{num(c.dncDetected)}</KV>
            <KV k="Calls from leads (inbound)">{num(c.inbound)}</KV>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="When leads reply" sub="Texts from leads by weekday and hour, in each organization’s time zone" />
          {replies ? (
            <>
              <Heatmap grid={d.replyHeatmap} rows={DAYS} fmt={(v) => `${num(v)} ${v === 1 ? 'reply' : 'replies'}`} />
              <div className="mt-3 flex items-center gap-2 text-[11px] text-fg-subtle">
                Fewer
                <div className="h-2 w-28 rounded-full" style={{background: 'linear-gradient(90deg, color-mix(in oklch, var(--brand-500) 8%, var(--surface-3)), var(--brand-500))'}} />
                More
              </div>
            </>
          ) : (
            <p className="py-10 text-center text-sm text-fg-subtle">No replies in this period.</p>
          )}
        </Card>
        <Card>
          <CardHeader title="Telnyx accounts" sub={scoped ? undefined : `${num(d.accounts.organizations)} customer organizations`} />
          <div className="divide-y divide-line">
            <KV k="Connected">
              <span className="text-good-ink">{num(d.accounts.connected)}</span>
            </KV>
            <KV k="Not connected">
              <span className={cx(d.accounts.missing > 0 && 'text-warn-ink')}>{num(d.accounts.missing)}</span>
            </KV>
            <KV k="Key rejected by Telnyx">
              <span className={cx(d.accounts.keyRejected > 0 && 'font-semibold text-bad-ink')}>{num(d.accounts.keyRejected)}</span>
            </KV>
            <KV k="No number to send from">
              <span className={cx(d.accounts.noNumber > 0 && 'text-warn-ink')}>{num(d.accounts.noNumber)}</span>
            </KV>
          </div>
          <Button className="mt-4 w-full" onClick={showAttention}>
            Organizations that need a look
          </Button>
        </Card>
      </div>

      <Card pad={false}>
        <div className="px-5 pt-5 pb-3">
          <h2 className="text-[15px] font-semibold text-fg">Why texts fail</h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">From Telnyx’s delivery receipts, most common first</p>
        </div>
        {d.failureReasons.length === 0 ? (
          <div className="flex items-center gap-2 border-t border-line px-5 py-6 text-sm text-good-ink">
            <CheckCircle2 size={16} /> No text failed in this period.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y border-line bg-surface-2/60 text-left text-xs text-fg-subtle">
                  <th className="px-5 py-2 font-medium">Reason</th>
                  <th className="px-4 py-2 font-medium">Code</th>
                  <th className="px-4 py-2 text-right font-medium">Texts</th>
                  <th className="px-4 py-2 text-right font-medium">Organizations</th>
                  <th className="px-4 py-2 font-medium">Most common carrier</th>
                  <th className="px-5 py-2 font-medium">Last seen</th>
                </tr>
              </thead>
              <tbody>
                {d.failureReasons.map((f) => (
                  <tr key={f.code ?? 'none'} className="border-b border-line/70 last:border-0">
                    <td className="px-5 py-3 text-fg">{f.code === 'send_error' ? `Never sent: ${f.reason ?? 'Telnyx refused the request'}` : (f.reason ?? '—')}</td>
                    <td className="px-4 font-mono text-xs text-fg-muted">{f.code ?? '—'}</td>
                    <td className="px-4 text-right font-medium text-fg tnum">{num(f.count)}</td>
                    <td className="px-4 text-right text-fg-body tnum">{num(f.organizations)}</td>
                    <td className="px-4 text-fg-body">{f.topCarrier ?? '—'}</td>
                    <td className="px-5 whitespace-nowrap text-fg-muted" title={dateTime(f.lastAt)}>
                      {timeAgo(f.lastAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-line px-5 py-3">
          <button onClick={() => update({tab: 'log', kind: 'texts', lstatus: 'failed', lpage: null})} className="text-[13px] font-medium text-brand-600 hover:underline">
            See every failed text →
          </button>
        </div>
      </Card>
    </div>
  );
};
