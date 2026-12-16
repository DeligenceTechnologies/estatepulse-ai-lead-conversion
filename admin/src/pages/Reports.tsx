import {ArrowDown, ArrowUp, BarChart3, Search, Users} from 'lucide-react';
import {useMemo, useState, type ReactNode} from 'react';
import {useNavigate, useSearchParams} from 'react-router-dom';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Avatar, Card, CardHeader, Empty, Input, PageHeader, Segmented, StatusPill, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, num, timeAgo} from '@/lib/format';
import {pick} from '@/lib/messaging';
import {minutes, monthLabel, rate, REPORT_RANGES, useReports, type MonthStats, type OrgUsage, type ReportRange, type ReportsData} from '@/lib/reports';
import {Notice} from './NangoForms';

const TABS = ['overview', 'growth', 'outreach', 'cohorts', 'organizations'] as const;

const C = {blue: 'var(--s1)', orange: 'var(--s2)', teal: 'var(--s3)', amber: 'var(--s4)', pink: 'var(--s5)', green: 'var(--s6)', violet: 'var(--s7)'};

/**
 * Reports: how the customer base grows and uses RealtyVA, month by month, from live data. Overview,
 * growth, outreach, signup cohorts and every office's usage.
 */
export const Reports = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'overview');
  const range = pick(params.get('months'), ['3', '6', '12'] as const, '6');
  const set = (k: string, v: string, fallback: string) =>
    setParams(
      (p) => {
        if (v === fallback) p.delete(k);
        else p.set(k, v);
        return p;
      },
      {replace: true},
    );
  const {data, error} = useReports(range);

  return (
    <>
      <PageHeader
        title="Reports"
        sub={data ? `Live data · updated ${timeAgo(data.generatedAt)}` : 'Live data'}
        actions={
          <>
            <Segmented value={range as ReportRange} onChange={(v) => set('months', v, '6')} options={REPORT_RANGES.map((r) => ({value: r.value, label: r.label}))} />
          </>
        }
      />

      {error && !data && <Notice tone="bad">{error.message}</Notice>}
      {error && data && (
        <div className="mb-4">
          <Notice tone="warn">Could not update · showing data from {timeAgo(data.generatedAt)}.</Notice>
        </div>
      )}
      {!data && !error && (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({length: 8}, (_, i) => (
            <Card key={i} className="h-28 animate-pulse" children={null} />
          ))}
        </div>
      )}

      {data && (
        <>
          <Tabs
            value={tab}
            onChange={(t) => set('tab', t, 'overview')}
            tabs={[
              {value: 'overview', label: 'Overview'},
              {value: 'growth', label: 'Growth'},
              {value: 'outreach', label: 'Outreach'},
              {value: 'cohorts', label: 'Retention'},
              {value: 'organizations', label: 'Organizations', count: data.organizations.length || undefined},
            ]}
          />
          <div className="mt-4">
            {tab === 'overview' && <Overview d={data} />}
            {tab === 'growth' && <Growth d={data} />}
            {tab === 'outreach' && <Outreach d={data} />}
            {tab === 'cohorts' && <Cohorts d={data} />}
            {tab === 'organizations' && <Organizations d={data} />}
          </div>
        </>
      )}
    </>
  );
};

// ------------------------------------------------------------------ shared

const chartRows = (monthly: MonthStats[], keys: (keyof MonthStats)[]) =>
  monthly.map((m) => Object.fromEntries([['t', monthLabel(m.month, monthly.length > 6)], ...keys.map((k) => [k, m[k] as number | null])]) as Record<string, number | string | null>);

const ChartCard = ({
  title,
  sub,
  series,
  data,
  fmt,
  yMax,
}: {
  title: string;
  sub: string;
  series: Series[];
  data: Record<string, number | string | null>[];
  fmt?: (v: number) => string;
  yMax?: number;
}) => (
  <Card>
    <div className="mb-3">
      <h2 className="text-[15px] font-semibold text-fg">{title}</h2>
      <p className="mt-0.5 text-[13px] text-fg-subtle">{sub}</p>
    </div>
    <Legend series={series} className="mb-3" />
    {data.length > 1 ? (
      <LineChart data={data} x="t" series={series} height={230} fmt={fmt} yMax={yMax} area={series.length === 1} />
    ) : (
      <p className="py-16 text-center text-sm text-fg-subtle">Needs at least two months of data.</p>
    )}
  </Card>
);

/** A plain data table: right-aligned numbers, a header row and an optional total row. */
const Table = ({head, rows, foot}: {head: {label: string; num?: boolean}[]; rows: ReactNode[][]; foot?: ReactNode[]}) => (
  <div className="overflow-x-auto">
    <table className="w-full min-w-[720px] text-sm">
      <thead className="border-b border-line text-left text-xs text-fg-subtle">
        <tr>
          {head.map((h, i) => (
            <th key={h.label} className={cx('py-2.5 font-medium whitespace-nowrap', i === 0 ? 'pl-5' : 'px-3', i === head.length - 1 && 'pr-5', h.num && 'text-right')}>
              {h.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-line">
        {rows.map((r, k) => (
          <tr key={k} className="hover:bg-surface-2/60">
            {r.map((c, i) => (
              <td key={i} className={cx('py-2.5 whitespace-nowrap tnum', i === 0 ? 'pl-5 font-medium text-fg' : 'px-3 text-fg-body', i === r.length - 1 && 'pr-5', head[i]?.num && 'text-right')}>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {foot && (
        <tfoot className="border-t-2 border-line">
          <tr>
            {foot.map((c, i) => (
              <td key={i} className={cx('py-2.5 font-semibold whitespace-nowrap text-fg tnum', i === 0 ? 'pl-5' : 'px-3', i === foot.length - 1 && 'pr-5', head[i]?.num && 'text-right')}>
                {c}
              </td>
            ))}
          </tr>
        </tfoot>
      )}
    </table>
  </div>
);

const newestFirst = (monthly: MonthStats[]) => [...monthly].reverse();
const span = (d: ReportsData) => `last ${d.months} months`;

// ------------------------------------------------------------------ overview

const Overview = ({d}: {d: ReportsData}) => {
  const t = d.totals;
  const activeDelta = t.activeLastMonth ? ((t.activeThisMonth - t.activeLastMonth) / t.activeLastMonth) * 100 : undefined;
  const top = d.funnel[0]?.count ?? 0;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Customers" value={num(t.customers)} hint={`${num(t.newCustomers)} new · ${span(d)}`} />
        <Stat label="Active This Month" value={num(t.activeThisMonth)} delta={activeDelta} hint={t.activeSharePct === null ? undefined : `${rate(t.activeSharePct)} of customers`} />
        <Stat label="New Members" value={num(t.newMembers)} hint={span(d)} />
        <Stat label="Demo Requests" value={num(t.demos)} hint={span(d)} />
        <Stat label="AI Calls" value={num(t.calls)} hint={`${rate(t.answeredPct)} answered · ${minutes(t.talkMinutes)} talk`} />
        <Stat label="Texts Sent" value={num(t.texts)} hint={`${rate(t.deliveredPct)} delivered · ${num(t.replies)} replies`} />
        <Stat label="Assistant Questions" value={num(t.questions)} hint={span(d)} />
        <Stat label="Support Tickets" value={num(t.ticketsOpened)} hint={`${num(t.ticketsSolved)} solved`} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-5">
        <div className="xl:col-span-3">
          <ChartCard
            title="Customers"
            sub="Total and active, by month"
            series={[
              {key: 'customers', label: 'Total', color: C.blue},
              {key: 'activeCustomers', label: 'Active', color: C.green},
            ]}
            data={chartRows(d.monthly, ['customers', 'activeCustomers'])}
          />
        </div>
        <Card pad={false} className="xl:col-span-2">
          <div className="px-5 pt-5">
            <CardHeader title="Activation" sub={`Offices that signed up · ${span(d)}`} />
          </div>
          {top === 0 ? (
            <Empty icon={<Users size={20} />} title="No Signups Yet" body="Shows here once offices sign up." />
          ) : (
            <ol className="divide-y divide-line">
              {d.funnel.map((f, i) => {
                const prev = i ? d.funnel[i - 1].count : f.count;
                const ofAll = top ? (f.count / top) * 100 : 0;
                return (
                  <li key={f.key} className="flex items-center gap-3 px-5 py-3">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-3 text-xs font-semibold text-fg-muted">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-fg">{f.label}</span>
                    <span className="text-right">
                      <span className="block text-sm font-semibold text-fg tnum">{num(f.count)}</span>
                      <span className={cx('block text-[11px] tnum', i && prev && f.count / prev < 0.5 ? 'text-warn-ink' : 'text-fg-subtle')}>
                        {i === 0 ? '100%' : `${Math.round(ofAll)}% of signups`}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ol>
          )}
        </Card>
      </div>

      <div className="mt-4">
        <ChartCard
          title="Usage"
          sub="AI calls, texts and assistant questions, by month"
          series={[
            {key: 'calls', label: 'AI calls', color: C.blue},
            {key: 'texts', label: 'Texts', color: C.orange},
            {key: 'questions', label: 'Assistant', color: C.violet},
          ]}
          data={chartRows(d.monthly, ['calls', 'texts', 'questions'])}
        />
      </div>
    </>
  );
};

// ------------------------------------------------------------------ growth

const Growth = ({d}: {d: ReportsData}) => {
  const t = d.totals;
  return (
    <>
      <div className="grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Signups"
          sub="New customers and members, by month"
          series={[
            {key: 'newCustomers', label: 'Customers', color: C.blue},
            {key: 'newMembers', label: 'Members', color: C.teal},
          ]}
          data={chartRows(d.monthly, ['newCustomers', 'newMembers'])}
        />
        <ChartCard title="Demo Requests" sub="From the website, by month" series={[{key: 'demos', label: 'Requests', color: C.pink}]} data={chartRows(d.monthly, ['demos'])} />
      </div>
      <Card pad={false} className="mt-4">
        <div className="px-5 pt-5">
          <CardHeader title="By Month" sub="Newest first" />
        </div>
        <Table
          head={[
            {label: 'Month'},
            {label: 'Customers', num: true},
            {label: 'New', num: true},
            {label: 'Active', num: true},
            {label: 'Active %', num: true},
            {label: 'New Members', num: true},
            {label: 'Demo Requests', num: true},
            {label: 'Tickets Opened', num: true},
            {label: 'Tickets Solved', num: true},
          ]}
          rows={newestFirst(d.monthly).map((m) => [
            monthLabel(m.month),
            num(m.customers),
            num(m.newCustomers),
            num(m.activeCustomers),
            m.customers ? rate((m.activeCustomers / m.customers) * 100) : '—',
            num(m.newMembers),
            num(m.demos),
            num(m.ticketsOpened),
            num(m.ticketsSolved),
          ])}
          foot={['Total', num(t.customers), num(t.newCustomers), '', '', num(t.newMembers), num(t.demos), num(t.ticketsOpened), num(t.ticketsSolved)]}
        />
      </Card>
    </>
  );
};

// ------------------------------------------------------------------ outreach

const Outreach = ({d}: {d: ReportsData}) => {
  const t = d.totals;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="AI Calls" value={num(t.calls)} hint={`${minutes(t.talkMinutes)} talk time`} />
        <Stat label="Answered" value={rate(t.answeredPct)} hint="Of finished calls" />
        <Stat label="Texts Sent" value={num(t.texts)} hint={`${num(t.replies)} replies`} />
        <Stat label="Delivered" value={rate(t.deliveredPct)} hint="Of settled texts" />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <ChartCard
          title="Volume"
          sub="By month"
          series={[
            {key: 'calls', label: 'AI calls', color: C.blue},
            {key: 'texts', label: 'Texts', color: C.orange},
            {key: 'replies', label: 'Replies', color: C.green},
          ]}
          data={chartRows(d.monthly, ['calls', 'texts', 'replies'])}
        />
        <ChartCard
          title="Quality"
          sub="Answered and delivered, by month"
          series={[
            {key: 'answeredPct', label: 'Calls answered', color: C.blue},
            {key: 'deliveredPct', label: 'Texts delivered', color: C.orange},
          ]}
          data={chartRows(d.monthly, ['answeredPct', 'deliveredPct'])}
          fmt={(v) => `${v}%`}
          yMax={100}
        />
      </div>
      <Card pad={false} className="mt-4">
        <div className="px-5 pt-5">
          <CardHeader title="By Month" sub="Newest first" />
        </div>
        <Table
          head={[
            {label: 'Month'},
            {label: 'AI Calls', num: true},
            {label: 'Answered', num: true},
            {label: 'Talk Time', num: true},
            {label: 'Texts Sent', num: true},
            {label: 'Delivered', num: true},
            {label: 'Replies', num: true},
            {label: 'Assistant Questions', num: true},
          ]}
          rows={newestFirst(d.monthly).map((m) => [
            monthLabel(m.month),
            num(m.calls),
            rate(m.answeredPct),
            minutes(m.talkMinutes),
            num(m.texts),
            rate(m.deliveredPct),
            num(m.replies),
            num(m.questions),
          ])}
          foot={['Total', num(t.calls), rate(t.answeredPct), minutes(t.talkMinutes), num(t.texts), rate(t.deliveredPct), num(t.replies), num(t.questions)]}
        />
      </Card>
    </>
  );
};

// ------------------------------------------------------------------ cohorts

/** A cell's colour by share: green when most of the cohort is still active, red when few are. */
const heat = (v: number) =>
  v >= 80 ? 'bg-good-soft text-good-ink' : v >= 60 ? 'bg-good-soft/60 text-good-ink' : v >= 40 ? 'bg-warn-soft text-warn-ink' : v > 0 ? 'bg-bad-soft text-bad-ink' : 'bg-surface-2 text-fg-subtle';

const Cohorts = ({d}: {d: ReportsData}) => (
  <Card pad={false}>
    <div className="px-5 pt-5">
      <CardHeader title="Retention by Signup Month" sub="% of offices still active, each month after they joined" />
    </div>
    {d.cohorts.length === 0 ? (
      <Empty icon={<BarChart3 size={20} />} title="No Signups Yet" body={`No office signed up in the ${span(d)}.`} />
    ) : (
      <div className="overflow-x-auto px-5 pb-5">
        <table className="w-full min-w-[640px] border-separate border-spacing-1 text-sm">
          <thead>
            <tr className="text-xs text-fg-subtle">
              <th className="text-left font-medium">Joined</th>
              <th className="text-right font-medium">Offices</th>
              {Array.from({length: d.months}, (_, i) => (
                <th key={i} className="font-medium">
                  {i === 0 ? 'Month 1' : `+${i}`}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...d.cohorts].reverse().map((c) => (
              <tr key={c.month}>
                <td className="pr-3 font-medium whitespace-nowrap text-fg">{monthLabel(c.month)}</td>
                <td className="pr-2 text-right text-fg-muted tnum">{num(c.size)}</td>
                {c.active.map((v, i) => (
                  <td key={i} className={cx('h-9 min-w-12 rounded-md text-center text-xs font-semibold tnum', v === null ? '' : heat(v))}>
                    {v === null ? '' : `${Math.round(v)}%`}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-fg-subtle">Active: signed in, used the app, or RealtyVA called or texted for them that month.</p>
      </div>
    )}
  </Card>
);

// ------------------------------------------------------------------ organizations

type SortKey = 'name' | 'members' | 'calls' | 'answeredPct' | 'texts' | 'replies' | 'questions' | 'apps' | 'activeMonths' | 'lastSignInAt';

const COLUMNS: {key: SortKey; label: string; num?: boolean}[] = [
  {key: 'name', label: 'Organization'},
  {key: 'members', label: 'Members', num: true},
  {key: 'calls', label: 'AI Calls', num: true},
  {key: 'answeredPct', label: 'Answered', num: true},
  {key: 'texts', label: 'Texts', num: true},
  {key: 'replies', label: 'Replies', num: true},
  {key: 'questions', label: 'Assistant', num: true},
  {key: 'apps', label: 'Apps', num: true},
  {key: 'activeMonths', label: 'Active Months', num: true},
  {key: 'lastSignInAt', label: 'Last Sign-in', num: true},
];

const Organizations = ({d}: {d: ReportsData}) => {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<{key: SortKey; desc: boolean}>({key: 'calls', desc: true});
  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    const list = d.organizations.filter((o) => !term || o.name.toLowerCase().includes(term));
    const value = (o: OrgUsage) => o[sort.key];
    return [...list].sort((a, b) => {
      const x = value(a);
      const y = value(b);
      if (x === y) return a.name.localeCompare(b.name);
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y) : Number(x) - Number(y);
      return sort.desc ? -c : c;
    });
  }, [d.organizations, q, sort]);

  return (
    <Card pad={false}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4">
        <div>
          <h2 className="text-[15px] font-semibold text-fg">Usage by Organization</h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">Busiest first · {span(d)}</p>
        </div>
        <Input icon={<Search size={15} />} placeholder="Search organizations" value={q} onChange={(e) => setQ(e.target.value)} className="w-64" />
      </div>
      {rows.length === 0 ? (
        <Empty icon={<Search size={20} />} title="No Organizations" body={q ? 'Nothing matches that search.' : 'No customer yet.'} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="border-y border-line text-left text-xs text-fg-subtle">
              <tr>
                {COLUMNS.map((c, i) => (
                  <th key={c.key} className={cx('py-2.5 font-medium whitespace-nowrap', i === 0 ? 'pl-5' : 'px-3', i === COLUMNS.length - 1 && 'pr-5', c.num && 'text-right')}>
                    <button
                      className={cx('inline-flex items-center gap-1 hover:text-fg', sort.key === c.key && 'text-fg')}
                      onClick={() => setSort((s) => (s.key === c.key ? {key: c.key, desc: !s.desc} : {key: c.key, desc: c.key !== 'name'}))}
                    >
                      {c.label}
                      {sort.key === c.key && (sort.desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {rows.map((o) => (
                <tr key={o.id} className="cursor-pointer hover:bg-surface-2/60" onClick={() => navigate(`/organizations/${o.id}`)}>
                  <td className="py-2.5 pl-5">
                    <span className="flex items-center gap-2.5">
                      <Avatar name={o.name} size={28} square />
                      <span className="min-w-0">
                        <span className="block max-w-56 truncate font-medium text-fg">{o.name}</span>
                        <span className="block text-[11px] text-fg-subtle">Joined {monthLabel(o.createdAt.slice(0, 7))}</span>
                      </span>
                      {o.status !== 'active' && <StatusPill tone="neutral">Inactive</StatusPill>}
                    </span>
                  </td>
                  <td className="px-3 text-right tnum">{num(o.members)}</td>
                  <td className="px-3 text-right tnum">{num(o.calls)}</td>
                  <td className="px-3 text-right tnum text-fg-muted">{rate(o.answeredPct)}</td>
                  <td className="px-3 text-right tnum">{num(o.texts)}</td>
                  <td className="px-3 text-right tnum">{num(o.replies)}</td>
                  <td className="px-3 text-right tnum">{num(o.questions)}</td>
                  <td className="px-3 text-right tnum">{num(o.apps)}</td>
                  <td className="px-3 text-right tnum">
                    {o.activeMonths} <span className="text-fg-subtle">/ {d.months}</span>
                  </td>
                  <td className="px-3 pr-5 text-right whitespace-nowrap text-fg-muted">{o.lastSignInAt ? timeAgo(o.lastSignInAt) : 'Never'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d.organizations.length >= 50 && <p className="border-t border-line px-5 py-2.5 text-xs text-fg-subtle">Top 50 by usage.</p>}
    </Card>
  );
};
