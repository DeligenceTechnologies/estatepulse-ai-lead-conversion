import {
  AlertTriangle,
  Bot,
  Building2,
  CalendarCheck,
  CheckCircle2,
  Clock,
  Flame,
  Inbox,
  MailWarning,
  MessageSquare,
  PhoneCall,
  PlugZap,
  RotateCcw,
  SearchCheck,
  UserSquare2,
  Users,
} from 'lucide-react';
import {useState, type ReactNode} from 'react';
import {useNavigate} from 'react-router-dom';
import {BarList, Legend, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Avatar, Badge, Button, Card, CardHeader, Empty, PageHeader, Segmented, StatusPill} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {useApp} from '@/lib/app';
import {useDashboard, type DashboardData, type DashboardRange} from '@/lib/dashboard';
import {compact, cx, date, duration, money, num, pct, timeAgo} from '@/lib/format';
import {LEAD_STATUS, SOURCE_LABEL, providerName} from '@/lib/labels';
import {DemoCallsCard} from './DemoCallsCard';

/* ------------------------------------------------------------- labels */


const ACTIVITY: Series[] = [
  {key: 'leads', label: 'Leads', color: 'var(--s1)'},
  {key: 'calls', label: 'AI calls', color: 'var(--s3)'},
  {key: 'texts', label: 'Texts', color: 'var(--s2)'},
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

const delta = (v: number | null) => (v === null ? undefined : v);
const orDash = (v: number | null, f: (n: number) => string) => (v === null ? '—' : f(v));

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
        sub={now.toLocaleDateString('en-US', {weekday: 'long', month: 'long', day: 'numeric'})}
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
          <Body d={data} days={days} />
        </div>
      ) : error ? null : (
        <Skeleton />
      )}
    </>
  );
};

/* ----------------------------------------------------------------- body */

const Body = ({d, days}: {d: DashboardData; days: DashboardRange}) => {
  const nav = useNavigate();
  const hourly = d.range.bucket === 'hour';
  const when = d.range.days === 1 ? 'today' : `${d.range.days}d`;
  // A sparkline needs two points; just after midnight "today" has one.
  const spark = (key: 'leads' | 'calls' | 'texts' | 'signups') => (d.trend.length > 1 ? d.trend.map((t) => t[key]) : undefined);
  const empty = d.organizations.active + d.organizations.inactive === 0;

  return (
    <>
      {empty && (
        <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-fg-muted">
          <Inbox size={16} className="shrink-0 text-fg-subtle" /> No customer organizations yet.
        </div>
      )}

      {/* Headline */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="Organizations"
          value={num(d.organizations.active)}
          delta={delta(d.organizations.newChangePct)}
          hint={`+${num(d.organizations.newInRange)} ${when}`}
          icon={<Building2 size={15} />}
          spark={spark('signups')}
        />
        <Stat label="Active users" value={num(d.users.signedInInRange)} hint={`of ${num(d.users.active)} · ${when}`} icon={<Users size={15} />} />
        <Stat
          label="Leads"
          value={compact(d.leads.inRange)}
          delta={delta(d.leads.changePct)}
          hint={`${compact(d.leads.total)} total`}
          icon={<UserSquare2 size={15} />}
          spark={spark('leads')}
        />
        <Stat
          label="Appointments"
          value={num(d.appointments.bookedInRange)}
          delta={delta(d.appointments.changePct)}
          hint={`${num(d.appointments.upcoming)} upcoming`}
          icon={<CalendarCheck size={15} />}
        />
      </div>

      {/* Activity + attention */}
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Activity" sub={hourly ? 'Today, by hour' : undefined} right={<Legend series={ACTIVITY} />} />
          <LineChart data={d.trend} x="at" series={ACTIVITY} xFmt={(v) => bucketLabel(v, hourly)} height={250} />
        </Card>
        <Attention d={d} />
      </div>

      {/* Outreach */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label="AI calls"
          value={compact(d.calls.inRange)}
          delta={delta(d.calls.changePct)}
          hint={`${orDash(d.calls.connectedPct, (v) => pct(v, 0))} connected`}
          icon={<PhoneCall size={15} />}
          spark={spark('calls')}
        />
        <Stat
          label="Texts sent"
          value={compact(d.sms.sentInRange)}
          delta={delta(d.sms.changePct)}
          hint={`${orDash(d.sms.deliveryRatePct, (v) => pct(v, 0))} delivered`}
          icon={<MessageSquare size={15} />}
          spark={spark('texts')}
        />
        <Stat
          label="Speed to lead"
          value={d.speedToLead.medianSeconds === null ? '—' : duration(d.speedToLead.medianSeconds)}
          hint={d.speedToLead.within60sPct === null ? 'median' : `${pct(d.speedToLead.within60sPct, 0)} under 60s`}
          icon={<Clock size={15} />}
        />
        <Stat
          label="AI assistant"
          value={compact(d.assistant.requests)}
          delta={delta(d.assistant.requestsChangePct)}
          hint={`${money(d.assistant.costUsd, 2)} this month`}
          icon={<Bot size={15} />}
        />
      </div>

      <DemoCallsCard days={days} />

      {/* Pipeline, sources, integrations */}
      <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        <Pipeline d={d} />
        <Card>
          <CardHeader title="Lead sources" />
          {d.leads.bySource.length ? (
            <BarList items={d.leads.bySource.slice(0, 7).map((s) => ({label: SOURCE_LABEL[s.provider] ?? s.provider, value: s.count}))} />
          ) : (
            <Empty icon={<UserSquare2 size={18} />} title="No leads" />
          )}
          <div className="mt-5 border-t border-line pt-4">
            <div className="mb-3 text-[13px] font-medium text-fg-muted">Open leads</div>
            <SegmentBar
              items={[
                {label: 'Hot', value: d.leads.openByTemperature.hot, color: 'var(--s8)'},
                {label: 'Warm', value: d.leads.openByTemperature.warm, color: 'var(--s4)'},
                {label: 'Cold', value: d.leads.openByTemperature.cold, color: 'var(--s1)'},
              ]}
            />
          </div>
        </Card>
        <Integrations d={d} />
      </div>

      {/* Organizations */}
      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <NewestOrgs d={d} />
        <Card>
          <CardHeader title="Top organizations" sub="By leads" />
          {d.topOrganizations.length ? (
            <ul className="space-y-3">
              {d.topOrganizations.map((o, i) => (
                <li key={o.id} onClick={() => nav(`/organizations/${o.id}`)} className="-mx-2 flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1 transition-colors hover:bg-surface-2">
                  <span className="w-4 text-right text-xs text-fg-subtle tnum">{i + 1}</span>
                  <Avatar name={o.name} square size={30} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-fg">{o.name}</div>
                    <div className="truncate text-xs text-fg-subtle">
                      {num(o.booked)} booked · {num(o.calls)} calls
                    </div>
                  </div>
                  <span className="text-sm font-semibold text-fg tnum">{num(o.leads)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <Empty icon={<Building2 size={18} />} title="No activity" />
          )}
        </Card>
      </div>
    </>
  );
};

/* ------------------------------------------------------------- sections */

const Attention = ({d}: {d: DashboardData}) => {
  const a = d.attention;
  type Item = {n: number; icon: ReactNode; tone: 'bad' | 'warn' | 'info'; title: string};
  const all: Item[] = [
    {n: a.connectionsNeedingReconnect, icon: <PlugZap size={15} />, tone: 'bad', title: 'Integrations to reconnect'},
    {n: a.newLeadsNotContacted, icon: <Clock size={15} />, tone: 'bad', title: 'Leads not contacted (1h+)'},
    {n: a.syncRunsFailed, icon: <RotateCcw size={15} />, tone: 'warn', title: 'Failed syncs'},
    {n: a.hotLeadsUnassigned, icon: <Flame size={15} />, tone: 'warn', title: 'Hot leads unassigned'},
    {n: a.leadsNeedingReview, icon: <SearchCheck size={15} />, tone: 'info', title: 'Leads to review'},
    {n: a.leadsAwaitingImportReview, icon: <Inbox size={15} />, tone: 'info', title: 'Imports to approve'},
    {n: a.unverifiedUsers, icon: <MailWarning size={15} />, tone: 'info', title: 'Unconfirmed emails'},
  ];
  const items = all.filter((i) => i.n > 0);
  const toneCls = {bad: 'bg-bad-soft text-bad-ink', warn: 'bg-warn-soft text-warn-ink', info: 'bg-info-soft text-info-ink'};

  return (
    <Card>
      <CardHeader title="Needs attention" right={items.length ? <Badge tone="warn">{items.length}</Badge> : undefined} />
      {items.length ? (
        <ul className="-mx-2 space-y-0.5">
          {items.map((i) => (
            <li key={i.title} className="flex items-center gap-3 rounded-lg px-2 py-2">
              <span className={cx('flex size-7 shrink-0 items-center justify-center rounded-lg', toneCls[i.tone])}>{i.icon}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-fg-body">{i.title}</span>
              <span className="text-sm font-semibold text-fg tnum">{num(i.n)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon={<CheckCircle2 size={18} />} title="All clear" />
      )}
    </Card>
  );
};

const Pipeline = ({d}: {d: DashboardData}) => {
  const rows = LEAD_STATUS.map((s) => ({...s, count: d.leads.byStatus[s.key] ?? 0})).filter((s) => s.count > 0);
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <Card>
      <CardHeader title="Lead pipeline" right={d.leads.bookedRatePct !== null ? <Badge tone="brand">{pct(d.leads.bookedRatePct, 1)} booked</Badge> : undefined} />
      {rows.length ? (
        <ul className="space-y-3">
          {rows.map((f) => (
            <li key={f.key}>
              <div className="mb-1 flex justify-between text-[13px]">
                <span className="text-fg-body">{f.label}</span>
                <span className="text-fg tnum">{num(f.count)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-surface-3">
                <div className="h-full rounded-full bg-brand-500" style={{width: `${(f.count / max) * 100}%`}} />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon={<UserSquare2 size={18} />} title="No leads" />
      )}
    </Card>
  );
};

const Integrations = ({d}: {d: DashboardData}) => {
  const i = d.integrations;
  return (
    <Card>
      <CardHeader
        title="Integrations"
        right={i.syncSuccessPct !== null ? <Badge tone={i.syncSuccessPct >= 95 ? 'good' : i.syncSuccessPct >= 80 ? 'warn' : 'bad'}>{pct(i.syncSuccessPct, 0)} syncs OK</Badge> : undefined}
      />
      <div className="grid grid-cols-3 gap-2 text-center">
        {[
          {k: 'Healthy', v: i.connected, cls: 'text-good-ink'},
          {k: 'Reconnect', v: i.reauthRequired, cls: i.reauthRequired ? 'text-warn-ink' : 'text-fg'},
          {k: 'Error', v: i.error, cls: i.error ? 'text-bad-ink' : 'text-fg'},
        ].map((x) => (
          <div key={x.k} className="rounded-lg border border-line bg-surface-2 px-2 py-2.5">
            <div className={cx('text-lg font-bold tnum', x.cls)}>{num(x.v)}</div>
            <div className="text-[11px] text-fg-subtle">{x.k}</div>
          </div>
        ))}
      </div>
      <div className="mt-4 border-t border-line pt-3">
        {i.broken.length ? (
          <ul className="space-y-2.5">
            {i.broken.map((b) => (
              <li key={b.id} className="flex items-start gap-2.5">
                <span className={cx('mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md', b.status === 'error' ? 'bg-bad-soft text-bad-ink' : 'bg-warn-soft text-warn-ink')}>
                  <PlugZap size={13} />
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium text-fg">
                    {providerName(b.provider)} · {b.organizationName}
                  </div>
                  <div className="truncate text-xs text-fg-subtle" title={b.error ?? undefined}>
                    {b.error ?? (b.status === 'error' ? 'Error' : 'Reconnect needed')} · {timeAgo(b.at)}
                  </div>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="flex items-center gap-2 text-[13px] text-fg-muted">
            <CheckCircle2 size={14} className="text-good-ink" /> All connections healthy
          </p>
        )}
      </div>
    </Card>
  );
};

const NewestOrgs = ({d}: {d: DashboardData}) => {
  const nav = useNavigate();
  return (
  <Card className="xl:col-span-2" pad={false}>
    <div className="px-5 pt-4 pb-3">
      <h2 className="text-[15px] font-semibold text-fg">Newest organizations</h2>
    </div>
    {d.newestOrganizations.length ? (
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-t border-line text-left text-xs text-fg-subtle">
              <th className="py-2 pl-5 font-medium">Organization</th>
              <th className="hidden px-3 font-medium md:table-cell">Owner</th>
              <th className="px-3 text-right font-medium">Members</th>
              <th className="px-3 text-right font-medium">Leads</th>
              <th className="hidden px-3 font-medium sm:table-cell">Last active</th>
              <th className="pr-5 text-right font-medium">Status</th>
            </tr>
          </thead>
          <tbody>
            {d.newestOrganizations.map((o) => (
              <tr key={o.id} onClick={() => nav(`/organizations/${o.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                <td className="py-2.5 pl-5">
                  <div className="flex items-center gap-3">
                    <Avatar name={o.name} square size={30} />
                    <div className="min-w-0">
                      <div className="truncate font-medium text-fg">{o.name}</div>
                      <div className="truncate text-xs text-fg-subtle" title={date(o.createdAt)}>
                        {timeAgo(o.createdAt)}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="hidden max-w-56 px-3 md:table-cell">
                  <div className="truncate text-fg-body">{o.ownerName || '—'}</div>
                  <div className="truncate text-xs text-fg-subtle">{o.ownerEmail ?? ''}</div>
                </td>
                <td className="px-3 text-right text-fg tnum">{num(o.members)}</td>
                <td className="px-3 text-right text-fg tnum">{num(o.leads)}</td>
                <td className="hidden px-3 text-xs text-fg-subtle sm:table-cell">{o.lastActiveAt ? timeAgo(o.lastActiveAt) : 'Never'}</td>
                <td className="pr-5 text-right">{o.status === 'active' ? <StatusPill tone="good">Active</StatusPill> : <StatusPill tone="neutral">Inactive</StatusPill>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    ) : (
      <Empty icon={<Building2 size={18} />} title="No organizations yet" />
    )}
  </Card>
  );
};

/* ------------------------------------------------------------- skeleton */

const Block = ({className}: {className?: string}) => <div className={cx('animate-pulse rounded-xl border border-line bg-surface', className)} />;

const Skeleton = () => (
  <div aria-busy="true" aria-label="Loading dashboard">
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Block key={i} className="h-[118px]" />
      ))}
    </div>
    <div className="mt-4 grid gap-4 xl:grid-cols-3">
      <Block className="h-[330px] xl:col-span-2" />
      <Block className="h-[330px]" />
    </div>
    <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <Block key={i} className="h-[118px]" />
      ))}
    </div>
  </div>
);
