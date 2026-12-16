import {AlertTriangle, Building2, ListChecks, Search, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Badge, Card, Empty, IconButton, Input, Select, StatusPill, Tabs} from '@/components/ui';
import {TIME_ZONE, type DashboardRange} from '@/lib/dashboard';
import {cx, dateTime, num, pct, timeAgo} from '@/lib/format';
import {ISSUE, pick, type MessagingOrgList, type MessagingOrgRow, type Update} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {Pager} from './DemoCalls';

const FILTERS = ['all', 'attention', 'active', 'no_account'] as const;
const SORTS = [
  {value: 'texts', label: 'Most texts'},
  {value: 'calls', label: 'Most calls'},
  {value: 'delivery', label: 'Lowest delivery'},
  {value: 'failed', label: 'Most failed texts'},
  {value: 'name', label: 'Name'},
] as const;
const PAGE_SIZE = 25;

const TelnyxCell = ({o}: {o: MessagingOrgRow}) => {
  const a = o.account;
  if (!a || a.status !== 'active') return <StatusPill tone="warn">Not connected</StatusPill>;
  if (a.keyRejected)
    return (
      <div className="flex flex-col items-start gap-1">
        <StatusPill tone="bad">Key rejected</StatusPill>
        {a.lastErrorAt && <span className="text-[11px] text-fg-subtle">since {timeAgo(a.lastErrorAt)}</span>}
      </div>
    );
  return (
    <div className="flex flex-col items-start gap-1">
      <StatusPill tone={a.phoneNumber ? 'good' : 'warn'}>{a.phoneNumber ? 'Connected' : 'No number'}</StatusPill>
      {a.phoneNumber && <span className="font-mono text-[11px] text-fg-subtle">{a.phoneNumber}</span>}
    </div>
  );
};

const DeliveryCell = ({o, low}: {o: MessagingOrgRow; low: number}) => {
  const r = o.texts.deliveryRate;
  if (r === null) return <span className="text-fg-subtle">—</span>;
  return (
    <div className="flex flex-col items-end">
      <span className={cx('font-medium tnum', r < low ? 'text-bad-ink' : r < 97 ? 'text-warn-ink' : 'text-fg')}>{pct(r)}</span>
      {o.texts.failed > 0 && <span className="text-[11px] text-fg-subtle">{num(o.texts.failed)} failed</span>}
    </div>
  );
};

/** Each customer organization: its Telnyx account and how its texting and calling went in the period. */
export const MessagingOrgsTab = ({params, update, period, refreshKey}: {params: URLSearchParams; update: Update; period: `${DashboardRange}`; refreshKey: number}) => {
  const filter = pick(params.get('ofilter'), FILTERS, 'all');
  const sort = pick(
    params.get('osort'),
    SORTS.map((s) => s.value),
    'texts',
  );
  const page = Math.max(1, Math.floor(Number(params.get('opage')) || 1));
  const q = params.get('oq') ?? '';
  const [text, setText] = useState(q);

  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({oq: text.trim() || null, opage: null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({days: period, tz: TIME_ZONE, filter, sort, page: String(page), pageSize: String(PAGE_SIZE), ...(q ? {q} : {})});
  const {data, error, loading, reload} = useApiGet<MessagingOrgList>(`/admin/messaging/organizations?${qs}`, 'Could not load organizations.');
  useEffect(() => {
    if (refreshKey) void reload();
  }, [refreshKey, reload]);
  // Asked for a page past the end (the list shrank): go to the last one.
  useEffect(() => {
    if (data && data.page !== page) update({opage: String(data.page)});
  }, [data, page, update]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <Card pad={false}>
      <div className="px-3">
        <Tabs
          value={filter}
          onChange={(v) => update({ofilter: v, opage: null})}
          tabs={[
            {value: 'all', label: 'All', count: data?.counts.all},
            {value: 'attention', label: 'Needs a look', count: data?.counts.attention},
            {value: 'active', label: 'Texting or calling', count: data?.counts.active},
            {value: 'no_account', label: 'No Telnyx', count: data?.counts.no_account},
          ]}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <Input icon={<Search size={15} />} value={text} onChange={(e) => setText(e.target.value)} placeholder="Organization name or id" className="w-full sm:w-72" aria-label="Search organizations" />
        {text && (
          <IconButton label="Clear search" onClick={() => setText('')}>
            <X size={16} />
          </IconButton>
        )}
        <Select value={sort} onChange={(v) => update({osort: v, opage: null})} options={[...SORTS]} label="Sort" className="ml-auto w-48" />
      </div>

      {filter === 'attention' && data && data.total > 0 && (
        <div className="flex items-start gap-2 border-b border-line bg-warn-soft/40 px-5 py-2.5 text-[13px] text-warn-ink">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          Worst first: a rejected Telnyx key stops everything; no Telnyx or no number means the AI cannot reach leads; low delivery means texts are not arriving.
        </div>
      )}

      {error && !data ? (
        <Empty icon={<AlertTriangle size={18} />} title="Could not load organizations" body={error.message} />
      ) : !data ? (
        <div className="space-y-2 p-4">
          {Array.from({length: 6}, (_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-lg bg-surface-2" />
          ))}
        </div>
      ) : data.rows.length === 0 ? (
        <Empty
          icon={<Building2 size={18} />}
          title={q ? 'No organization matches' : filter === 'attention' ? 'Nothing needs a look' : 'No organizations here'}
          body={filter === 'attention' && !q ? 'Every organization with leads has Telnyx working and texts are being delivered.' : undefined}
        />
      ) : (
        <div className={cx('overflow-x-auto', loading && 'opacity-60')}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2.5 pl-5 font-medium">Organization</th>
                <th className="px-3 font-medium">Telnyx</th>
                <th className="px-3 text-right font-medium">Texts sent</th>
                <th className="px-3 text-right font-medium">Delivered</th>
                <th className="hidden px-3 text-right font-medium lg:table-cell">Replies</th>
                <th className="px-3 text-right font-medium">Calls</th>
                <th className="hidden px-3 text-right font-medium lg:table-cell">Talk time</th>
                <th className="hidden px-3 text-right font-medium xl:table-cell">Opt-outs</th>
                <th className="hidden px-3 font-medium xl:table-cell">Last activity</th>
                <th className="px-3 font-medium">Needs</th>
                <th className="pr-4" />
              </tr>
            </thead>
            <tbody>
              {data.rows.map((o) => (
                <tr key={o.id} className="border-t border-line/70 align-top transition-colors hover:bg-surface-2">
                  <td className="py-3 pl-5">
                    <Link to={`/organizations/${o.id}`} className="font-medium text-fg hover:underline">
                      {o.name}
                    </Link>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-fg-subtle">
                      {num(o.leads)} leads
                      {o.suspended && <Badge tone="bad">Suspended</Badge>}
                    </div>
                  </td>
                  <td className="px-3 py-3">
                    <TelnyxCell o={o} />
                  </td>
                  <td className="px-3 py-3 text-right text-fg tnum">{num(o.texts.sent)}</td>
                  <td className="px-3 py-3 text-right">
                    <DeliveryCell o={o} low={data.lowDeliveryRate} />
                  </td>
                  <td className="hidden px-3 py-3 text-right text-fg-body tnum lg:table-cell">{num(o.texts.received)}</td>
                  <td className="px-3 py-3 text-right">
                    <div className="text-fg tnum">{num(o.calls.placed)}</div>
                    {o.calls.connectRate !== null && <div className="text-[11px] text-fg-subtle">{pct(o.calls.connectRate, 0)} reached</div>}
                  </td>
                  <td className="hidden px-3 py-3 text-right text-fg-body tnum lg:table-cell">{o.calls.minutes ? `${num(o.calls.minutes)}m` : '—'}</td>
                  <td className="hidden px-3 py-3 text-right text-fg-body tnum xl:table-cell">{num(o.optOuts)}</td>
                  <td className="hidden px-3 py-3 whitespace-nowrap text-fg-muted xl:table-cell" title={o.lastActivityAt ? dateTime(o.lastActivityAt) : undefined}>
                    {o.lastActivityAt ? timeAgo(o.lastActivityAt) : '—'}
                  </td>
                  <td className="px-3 py-3">
                    {o.issues.length ? (
                      <div className="flex flex-wrap gap-1">
                        {o.issues.map((i) => (
                          <Badge key={i} tone={ISSUE[i].tone === 'neutral' ? 'neutral' : ISSUE[i].tone} title={ISSUE[i].explain}>
                            {ISSUE[i].label}
                          </Badge>
                        ))}
                      </div>
                    ) : (
                      <span className="text-xs text-good-ink">All good</span>
                    )}
                  </td>
                  <td className="py-3 pr-4 text-right">
                    <IconButton label={`Texts and calls of ${o.name}`} title="Open its texts & calls log" onClick={() => update({tab: 'log', org: o.id, lpage: null})}>
                      <ListChecks size={16} />
                    </IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data && data.total > data.pageSize && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-xs text-fg-subtle">
          <span>
            {num((data.page - 1) * data.pageSize + 1)}–{num(Math.min(data.page * data.pageSize, data.total))} of {num(data.total)}
          </span>
          <Pager page={data.page} pages={pages} go={(p) => update({opage: String(p)})} />
        </div>
      )}
    </Card>
  );
};
