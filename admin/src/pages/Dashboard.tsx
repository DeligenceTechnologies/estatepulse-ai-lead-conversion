import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock,
  Globe,
  Inbox,
  LifeBuoy,
  MailWarning,
  MessageSquare,
  Moon,
  PhoneCall,
  PhoneIncoming,
  PlugZap,
  RotateCcw,
  ShieldAlert,
  UserPlus,
  Users,
  Wrench,
} from 'lucide-react';
import {Fragment, useState, type ReactNode} from 'react';
import {useNavigate} from 'react-router-dom';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Avatar, Badge, Button, Card, CardHeader, Empty, PageHeader, Segmented, StatusPill} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {useApp} from '@/lib/app';
import {useDashboard, type DashboardData, type DashboardRange} from '@/lib/dashboard';
import {compact, cx, date, duration, num, pct, timeAgo} from '@/lib/format';

/* ------------------------------------------------------------- labels */

const GROWTH: Series[] = [
  {key: 'signups', label: 'New customers', color: 'var(--s1)'},
  {key: 'users', label: 'New users', color: 'var(--s3)'},
  {key: 'demos', label: 'Demo requests', color: 'var(--s4)'},
];

export const RANGES: {value: `${DashboardRange}`; label: string}[] = [
  {value: '1', label: 'Today'},
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
  {value: '90', label: '90 days'},
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The trend's `at` is local wall time ("2026-12-14T09:00"): read it as text, never through a Date. */
export const bucketLabel = (at: string, hourly: boolean) => {
  if (hourly) {
    const h = Number(at.slice(11, 13));
    return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  }
  return `${MONTHS[Number(at.slice(5, 7)) - 1]} ${Number(at.slice(8, 10))}`;
};

/** "Today" or "Last 30 days". */
const rangeLabel = (d: DashboardData) => (d.range.days === 1 ? 'Today' : `Last ${d.range.days} days`);

const delta = (v: number | null) => (v === null ? undefined : v);
const orDash = (v: number | null, f: (n: number) => string) => (v === null ? '—' : f(v));

type Tone = 'good' | 'warn' | 'bad' | 'neutral';

/** Higher is better: green from `good`, amber from `warn`, red below. */
const rateTone = (v: number | null, good: number, warn: number): Tone => (v === null ? 'neutral' : v >= good ? 'good' : v >= warn ? 'warn' : 'bad');
const countTone = (n: number, tone: Exclude<Tone, 'good' | 'neutral'>): Tone => (n > 0 ? tone : 'neutral');

/* ----------------------------------------------------------------- page */

export const Dashboard = () => {
  const {admin} = useApp();
  const [range, setRange] = useState<`${DashboardRange}`>('30');
  const days = Number(range) as DashboardRange;
  const {data, error, loading, reload} = useDashboard(days);

  const now = new Date();
  const hour = now.getHours();
  const greeting = `Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}${admin.name ? `, ${admin.name.split(' ')[0]}` : ''}`;

  return (
    <>
      <PageHeader
        title={greeting}
        sub={now.toLocaleDateString('en-GB', {weekday: 'long', day: 'numeric', month: 'long'}).replace(',', '')}
        actions={<Segmented value={range} onChange={setRange} options={RANGES} />}
      />

      {error && (
        <div role="alert" className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-sm text-bad-ink">
          <span className="flex items-center gap-2">
            <AlertTriangle size={15} /> {error}
          </span>
          <Button size="sm" onClick={() => void reload()}>
            Retry
          </Button>
        </div>
      )}

      {data ? (
        <div className={cx('transition-opacity duration-200', loading && 'opacity-60')}>
          <Body d={data} />
        </div>
      ) : error ? null : (
        <Skeleton />
      )}
    </>
  );
};

/* ----------------------------------------------------------------- body */

const Body = ({d}: {d: DashboardData}) => {
  const hourly = d.range.bucket === 'hour';
  const when = rangeLabel(d);
  const c = d.customers;
  // A sparkline needs two points; just after midnight "today" has one.
  const spark = (key: 'signups' | 'users' | 'demos') => (d.trend.length > 1 ? d.trend.map((t) => t[key]) : undefined);

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Customers"
          value={num(c.active)}
          delta={delta(c.newChangePct)}
          hint={`${num(c.newInRange)} new`}
          icon={<Building2 size={15} />}
          spark={spark('signups')}
        />
        <Stat
          label="Active users"
          value={num(d.users.signedInInRange)}
          delta={delta(d.users.signedInChangePct)}
          hint={`of ${num(d.users.active)} users`}
          icon={<Users size={15} />}
        />
        <Stat
          label="Website visitors"
          value={compact(d.acquisition.visitors)}
          delta={delta(d.acquisition.visitorsChangePct)}
          icon={<Globe size={15} />}
          hint="Bots excluded"
        />
        <Stat
          label="Demo requests"
          value={num(d.acquisition.demoRequests)}
          delta={delta(d.acquisition.demoChangePct)}
          hint="From the homepage"
          icon={<PhoneIncoming size={15} />}
          spark={spark('demos')}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Growth" sub={hourly ? 'Today, by hour' : `${when}, by day`} right={<Legend series={GROWTH} />} />
          <LineChart data={d.trend} x="at" series={GROWTH} xFmt={(v) => bucketLabel(v, hourly)} height={260} area />
        </Card>
        <Attention d={d} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Funnel d={d} />
        <CustomerHealth d={d} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Support d={d} />
        <PlatformHealth d={d} />
        <Usage d={d} />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <NewestCustomers d={d} />
        <MostActive d={d} />
      </div>
    </div>
  );
};

/* ------------------------------------------------------------- pieces */

const TONE_TEXT: Record<Tone, string> = {good: 'text-good-ink', warn: 'text-warn-ink', bad: 'text-bad-ink', neutral: 'text-fg'};
const TONE_DOT: Record<Tone, string> = {good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', neutral: 'bg-fg-subtle/40'};

/** One number in a small grid: a label, the value, and a line of context. */
const Tile = ({label, value, sub, tone = 'neutral', dot}: {label: string; value: ReactNode; sub?: ReactNode; tone?: Tone; dot?: boolean}) => (
  <div className="rounded-lg border border-line bg-surface-2 px-3.5 py-3">
    <div className="flex items-center gap-1.5 text-xs text-fg-muted">
      {dot && <span className={cx('size-1.5 shrink-0 rounded-full', TONE_DOT[tone])} />}
      <span className="truncate">{label}</span>
    </div>
    <div className={cx('mt-1 text-xl font-bold tracking-tight tnum', TONE_TEXT[tone])}>{value}</div>
    {sub && <div className="mt-0.5 truncate text-[11px] text-fg-subtle">{sub}</div>}
  </div>
);

const LinkButton = ({to, children}: {to: string; children: ReactNode}) => {
  const nav = useNavigate();
  return (
    <button type="button" onClick={() => nav(to)} className="inline-flex items-center gap-1 text-[13px] font-medium text-brand-ink hover:underline">
      {children} <ArrowRight size={13} />
    </button>
  );
};

/* ------------------------------------------------------------- sections */

const Attention = ({d}: {d: DashboardData}) => {
  const nav = useNavigate();
  const a = d.attention;
  type Item = {n: number; icon: ReactNode; tone: 'bad' | 'warn' | 'info'; title: string; sub?: string; to: string};
  const all: Item[] = [
    {n: a.supportOverdue, icon: <LifeBuoy size={15} />, tone: 'bad', title: 'Overdue tickets', to: '/support'},
    {n: a.probesLastHour >= 50 ? a.probesLastHour : 0, icon: <ShieldAlert size={15} />, tone: 'bad', title: 'Scanner probes', sub: 'Last hour · possible attack', to: '/activity'},
    {n: a.customersWithBrokenIntegration, icon: <PlugZap size={15} />, tone: 'warn', title: 'Broken integrations', sub: 'Leads may not arrive', to: '/integrations'},
    {n: a.syncRunsFailed, icon: <RotateCcw size={15} />, tone: 'warn', title: 'Failed syncs', to: '/integrations'},
    {n: a.supportUnassigned, icon: <LifeBuoy size={15} />, tone: 'warn', title: 'Unassigned tickets', to: '/support'},
    {n: a.blockedLoginsLastDay, icon: <ShieldAlert size={15} />, tone: 'warn', title: 'Blocked sign-ins', sub: 'Last 24 hours', to: '/activity'},
    {n: a.customersNotSetUp, icon: <Wrench size={15} />, tone: 'warn', title: 'Not set up', sub: 'No lead after 3 days', to: '/organizations'},
    {n: a.customersDormant, icon: <Moon size={15} />, tone: 'info', title: 'Inactive customers', sub: 'No sign-in for 30 days', to: '/organizations'},
    {n: a.enquiries, icon: <Inbox size={15} />, tone: 'info', title: 'Unanswered enquiries', to: '/support?tab=enquiries'},
    {n: a.unverifiedUsers, icon: <MailWarning size={15} />, tone: 'info', title: 'Unconfirmed emails', to: '/organizations'},
  ];
  const items = all.filter((i) => i.n > 0);
  const toneCls = {bad: 'bg-bad-soft text-bad-ink', warn: 'bg-warn-soft text-warn-ink', info: 'bg-info-soft text-info-ink'};

  return (
    <Card>
      <CardHeader title="Needs attention" right={items.length ? <Badge tone="warn">{items.length}</Badge> : undefined} />
      {items.length ? (
        <ul className="-mx-2 space-y-0.5">
          {items.map((i) => (
            <li key={i.title}>
              <button type="button" onClick={() => nav(i.to)} className="group flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition-colors hover:bg-surface-2">
                <span className={cx('flex size-8 shrink-0 items-center justify-center rounded-lg', toneCls[i.tone])}>{i.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-fg-body">{i.title}</span>
                  {i.sub && <span className="block truncate text-xs text-fg-subtle">{i.sub}</span>}
                </span>
                <span className="text-sm font-semibold text-fg tnum">{num(i.n)}</span>
                <ChevronRight size={14} className="text-fg-subtle transition-transform group-hover:translate-x-0.5" />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="flex h-[calc(100%-2.5rem)] min-h-48 flex-col items-center justify-center text-center">
          <span className="flex size-11 items-center justify-center rounded-full bg-good-soft text-good-ink">
            <CheckCircle2 size={20} />
          </span>
          <div className="mt-3 text-sm font-medium text-fg">All clear</div>
          <div className="mt-0.5 text-xs text-fg-subtle">Nothing needs you right now.</div>
        </div>
      )}
    </Card>
  );
};

/** Visitors to working customers, step by step. */
const Funnel = ({d}: {d: DashboardData}) => {
  const f = d.acquisition;
  const steps = [
    {label: 'Visitors', sub: 'Website', value: f.visitors, icon: <Globe size={15} />},
    {label: 'Demo requests', sub: 'Call me now', value: f.demoRequests, icon: <PhoneIncoming size={15} />},
    {label: 'Signups', sub: 'New customers', value: f.signups, icon: <UserPlus size={15} />},
    {label: 'Live', sub: 'First lead received', value: f.live, icon: <CheckCircle2 size={15} />},
  ];
  return (
    <Card className="xl:col-span-2">
      <CardHeader title="Acquisition" sub={`From first visit to a working account · ${rangeLabel(d)}`} right={<LinkButton to="/activity">Site activity</LinkButton>} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-stretch">
        {steps.map((s, i) => (
          <Fragment key={s.label}>
            {i > 0 && (
              <div className="flex shrink-0 items-center justify-center text-fg-subtle sm:w-5">
                <ChevronRight size={16} className="rotate-90 sm:rotate-0" />
              </div>
            )}
            <div className="relative flex-1 overflow-hidden rounded-lg border border-line bg-surface-2 px-4 py-4">
              <div className="flex items-center justify-between">
                <span className="flex size-8 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">{s.icon}</span>
                <span className="text-[11px] font-medium text-fg-subtle tnum">Step {i + 1}</span>
              </div>
              <div className="mt-4 text-[26px] leading-none font-bold tracking-tight text-fg tnum">{num(s.value)}</div>
              <div className="mt-2 text-[13px] font-medium text-fg-body">{s.label}</div>
              <div className="text-[11px] text-fg-subtle">{s.sub}</div>
            </div>
          </Fragment>
        ))}
      </div>
    </Card>
  );
};

const CustomerHealth = ({d}: {d: DashboardData}) => {
  const c = d.customers;
  return (
    <Card>
      <CardHeader title="Customer health" right={<LinkButton to="/organizations">All customers</LinkButton>} />
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Active this week" value={num(c.engaged)} sub={orDash(c.engagedPct, (v) => `${pct(v, 0)} of customers`)} tone={rateTone(c.engagedPct, 60, 30)} dot />
        <Tile label="Inactive 30+ days" value={num(c.dormant)} sub="No sign-ins" tone={countTone(c.dormant, 'warn')} dot />
        <Tile label="New and live" value={`${num(c.newLive)} / ${num(c.newInRange)}`} sub="Received a lead" tone={c.newInRange ? rateTone(c.newLivePct, 60, 30) : 'neutral'} dot />
        <Tile label="Not set up" value={num(c.notSetUp)} sub="No lead after 3 days" tone={countTone(c.notSetUp, 'warn')} dot />
      </div>
      <div className="mt-3 flex items-center justify-between rounded-lg px-1 text-[13px]">
        <span className="text-fg-muted">Suspended</span>
        <span className="font-semibold text-fg tnum">{num(c.inactive)}</span>
      </div>
    </Card>
  );
};

const Support = ({d}: {d: DashboardData}) => {
  const s = d.support;
  return (
    <Card>
      <CardHeader title="Support" sub={rangeLabel(d)} right={<LinkButton to="/support">Inbox</LinkButton>} />
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Open" value={num(s.open)} sub={`${num(s.waitingOnCustomer)} awaiting reply`} />
        <Tile label="Overdue" value={num(s.overdue)} sub={`${num(s.urgent)} high priority`} tone={countTone(s.overdue, 'bad')} dot />
        <Tile label="First response" value={s.avgFirstResponseSeconds === null ? '—' : duration(s.avgFirstResponseSeconds)} sub="Average" />
        <Tile label="SLA met" value={orDash(s.slaMetPct, (v) => pct(v, 0))} sub={`${num(s.newInRange)} new tickets`} tone={rateTone(s.slaMetPct, 90, 75)} dot />
      </div>
    </Card>
  );
};

const PlatformHealth = ({d}: {d: DashboardData}) => {
  const p = d.platform;
  const sec = d.security;
  const db = p.databaseLatencyMs;
  return (
    <Card>
      <CardHeader title="Platform health" sub="Right now" right={<LinkButton to="/system">System status</LinkButton>} />
      <div className="grid grid-cols-2 gap-2">
        <Tile label="Database" value={`${num(db)} ms`} sub="Query time" tone={db < 150 ? 'good' : db < 500 ? 'warn' : 'bad'} dot />
        <Tile label="Text delivery" value={orDash(p.textDeliveryPct, (v) => pct(v, 1))} sub="Delivered" tone={rateTone(p.textDeliveryPct, 95, 85)} dot />
        <Tile
          label="Integrations"
          value={`${num(p.integrationsConnected)}`}
          sub={p.integrationsBroken ? `${num(p.integrationsBroken)} broken` : `Connected · ${orDash(p.syncSuccessPct, (v) => pct(v, 0))} syncs OK`}
          tone={p.integrationsBroken ? 'warn' : 'good'}
          dot
        />
        <Tile
          label="Failed sign-ins"
          value={num(sec.failedLoginsLastDay)}
          sub={`Last 24h · ${num(sec.blockedLoginsLastDay)} blocked`}
          tone={sec.probesLastHour >= 50 ? 'bad' : sec.blockedLoginsLastDay ? 'warn' : 'neutral'}
          dot
        />
      </div>
    </Card>
  );
};

const Usage = ({d}: {d: DashboardData}) => {
  const p = d.platform;
  const month = new Date(`${p.assistantPeriod}-01T00:00:00`).toLocaleDateString('en-US', {month: 'long'});
  return (
    <Card>
      <CardHeader title="Product usage" sub={rangeLabel(d)} right={<LinkButton to="/messaging">SMS & Calls</LinkButton>} />
      <div className="grid grid-cols-2 gap-2">
        <Tile label="AI calls" value={compact(p.callsPlaced)} sub={`${orDash(p.callConnectPct, (v) => pct(v, 0))} connected`} />
        <Tile label="Call minutes" value={compact(p.callMinutes)} sub="Talk time" />
        <Tile label="Texts sent" value={compact(p.textsSent)} sub="SMS" />
        <Tile label="Ask RealtyVA" value={compact(p.assistantRequests)} sub={`Requests in ${month}`} />
      </div>
    </Card>
  );
};

const NewestCustomers = ({d}: {d: DashboardData}) => {
  const nav = useNavigate();
  return (
    <Card className="xl:col-span-2" pad={false}>
      <div className="flex items-center justify-between px-5 pt-4 pb-3">
        <h2 className="text-[15px] font-semibold text-fg">Newest customers</h2>
        <LinkButton to="/organizations">View all</LinkButton>
      </div>
      {d.newestCustomers.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-t border-line bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2 pl-5 font-medium">Customer</th>
                <th className="hidden px-3 font-medium md:table-cell">Owner</th>
                <th className="px-3 text-right font-medium">Members</th>
                <th className="hidden px-3 font-medium sm:table-cell">Setup</th>
                <th className="hidden px-3 font-medium lg:table-cell">Last active</th>
                <th className="pr-5 text-right font-medium">Status</th>
              </tr>
            </thead>
            <tbody>
              {d.newestCustomers.map((o) => (
                <tr key={o.id} onClick={() => nav(`/organizations/${o.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                  <td className="py-2.5 pl-5">
                    <div className="flex items-center gap-3">
                      <Avatar name={o.name} square size={30} />
                      <div className="min-w-0">
                        <div className="truncate font-medium text-fg">{o.name}</div>
                        <div className="truncate text-xs text-fg-subtle" title={date(o.createdAt)}>
                          Joined {timeAgo(o.createdAt)}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="hidden max-w-56 px-3 md:table-cell">
                    <div className="truncate text-fg-body">{o.ownerName || '—'}</div>
                    <div className="truncate text-xs text-fg-subtle">{o.ownerEmail ?? ''}</div>
                  </td>
                  <td className="px-3 text-right text-fg tnum">{num(o.members)}</td>
                  <td className="hidden px-3 sm:table-cell">
                    {o.live ? (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-good-ink">
                        <CheckCircle2 size={13} /> Live
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-xs text-fg-subtle" title="No lead yet">
                        <Clock size={13} /> Pending
                      </span>
                    )}
                  </td>
                  <td className="hidden px-3 text-xs text-fg-subtle lg:table-cell">{o.lastActiveAt ? timeAgo(o.lastActiveAt) : 'Never'}</td>
                  <td className="pr-5 text-right">{o.status === 'active' ? <StatusPill tone="good">Active</StatusPill> : <StatusPill tone="neutral">Suspended</StatusPill>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <Empty icon={<Building2 size={18} />} title="No customers yet" />
      )}
    </Card>
  );
};

const MostActive = ({d}: {d: DashboardData}) => {
  const nav = useNavigate();
  return (
    <Card>
      <CardHeader title="Most active" sub={`Calls and texts · ${rangeLabel(d)}`} />
      {d.mostActive.length ? (
        <ul className="-mx-2 space-y-1">
          {d.mostActive.map((o, i) => (
            <li key={o.id}>
              <button type="button" onClick={() => nav(`/organizations/${o.id}`)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-surface-2">
                <span className="w-4 text-right text-xs text-fg-subtle tnum">{i + 1}</span>
                <Avatar name={o.name} square size={30} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-fg">{o.name}</span>
                  <span className="flex items-center gap-2.5 text-xs text-fg-subtle">
                    <span className="inline-flex items-center gap-1 tnum">
                      <PhoneCall size={11} /> {num(o.calls)}
                    </span>
                    <span className="inline-flex items-center gap-1 tnum">
                      <MessageSquare size={11} /> {num(o.texts)}
                    </span>
                    <span className="inline-flex items-center gap-1 tnum">
                      <Users size={11} /> {num(o.members)}
                    </span>
                  </span>
                </span>
                <span className="text-xs text-fg-subtle">{o.lastActiveAt ? timeAgo(o.lastActiveAt) : 'Never'}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon={<Bot size={18} />} title="No activity yet" body="Shows once RealtyVA calls or texts for a customer." />
      )}
    </Card>
  );
};

/* ------------------------------------------------------------- skeleton */

const Block = ({className}: {className?: string}) => <div className={cx('animate-pulse rounded-xl border border-line bg-surface', className)} />;

const Skeleton = () => (
  <div aria-busy="true" aria-label="Loading dashboard" className="space-y-4">
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Block key={i} className="h-[118px]" />
      ))}
    </div>
    <div className="grid gap-4 xl:grid-cols-3">
      <Block className="h-[340px] xl:col-span-2" />
      <Block className="h-[340px]" />
    </div>
    <div className="grid gap-4 xl:grid-cols-3">
      <Block className="h-[240px] xl:col-span-2" />
      <Block className="h-[240px]" />
    </div>
  </div>
);
