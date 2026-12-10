import {AlertTriangle, ArrowRight, Bot, Building2, CalendarClock, CreditCard, Download, LifeBuoy, MessageSquare, PlugZap, Target, TrendingUp, UserSquare2} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Link, useNavigate} from 'react-router-dom';
import {BarChart, Legend, LineChart, SegmentBar, type Series} from '@/components/charts';
import {Avatar, Badge, Button, Card, CardHeader, PageHeader, Segmented, StatusPill} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {aiDaily, currentMrr, integrationHealth, leads, leadsDaily, LEAD_STATUSES, messagingDaily, mrrSeries, organizations, PLAN_ORDER, PLANS, services, tickets} from '@/data/seed';
import {useApp} from '@/lib/app';
import {ago, compact, downloadCsv, inDays, money, num, pct, shortDate} from '@/lib/format';
import {PlanBadge, OrgStatusPill} from './shared';

const SOURCE_SERIES: Series[] = [
  {key: 'Google Sheets', label: 'Google Sheets', color: 'var(--s1)'},
  {key: 'Webhook', label: 'Webhook', color: 'var(--s2)'},
  {key: 'Google Forms', label: 'Google Forms', color: 'var(--s3)'},
  {key: 'Other', label: 'Other sources', color: 'var(--s4)'},
];

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const change = (cur: number, prev: number) => (prev ? ((cur - prev) / prev) * 100 : 0);

export const Dashboard = () => {
  const {admin} = useApp();
  const nav = useNavigate();
  const [range, setRange] = useState<'7' | '30'>('30');
  const n = Number(range);

  const k = useMemo(() => {
    const ld = leadsDaily.slice(-n).map((d) => d['Google Sheets'] + d.Webhook + d['Google Forms'] + d.Other);
    const ldPrev = leadsDaily.slice(-2 * n, -n).map((d) => d['Google Sheets'] + d.Webhook + d['Google Forms'] + d.Other);
    const msg = messagingDaily.slice(-n);
    const ai = aiDaily.slice(-n);
    const aiPrev = aiDaily.slice(-2 * n, -n);
    const sent = sum(msg.map((m) => m.smsSent));
    const delivered = sum(msg.map((m) => m.smsDelivered));
    return {
      leads: sum(ld),
      leadsDelta: n === 30 ? 12.4 : change(sum(ld), sum(ldPrev)),
      leadSpark: ld,
      delivery: (delivered / sent) * 100,
      deliverySpark: msg.map((m) => (m.smsDelivered / m.smsSent) * 100),
      convos: sum(ai.map((a) => a.conversations)),
      convosDelta: n === 30 ? 18.2 : change(sum(ai.map((a) => a.conversations)), sum(aiPrev.map((a) => a.conversations))),
      convoSpark: ai.map((a) => a.conversations),
    };
  }, [n]);

  const prevMrr = mrrSeries[10].mrr;
  const activeOrgs = organizations.filter((o) => o.status === 'active' || o.status === 'past_due').length;
  const booked = leads.filter((l) => l.status === 'appointment_booked' || l.status === 'closed').length;
  const conv = (booked / leads.length) * 100;

  const planMix = PLAN_ORDER.map((p, i) => ({
    label: PLANS[p].name,
    value: organizations.filter((o) => o.plan === p && o.status !== 'canceled').length,
    color: `var(--s${[1, 3, 2, 7][i]})`,
  }));

  const attention = [
    ...organizations
      .filter((o) => o.status === 'past_due')
      .map((o) => ({icon: <CreditCard size={15} />, tone: 'bad' as const, title: `${o.name} — payment failed`, sub: `${money(PLANS[o.plan].monthly)}/mo · ${PLANS[o.plan].name}`, to: `/organizations/${o.id}`})),
    ...organizations
      .filter((o) => o.status === 'trialing' && o.trialEndsAt && inDays(o.trialEndsAt) <= 5)
      .map((o) => ({icon: <CalendarClock size={15} />, tone: 'warn' as const, title: `${o.name} — trial ends in ${inDays(o.trialEndsAt!)}d`, sub: `${num(o.leads)} leads imported · ${o.seats} seats`, to: `/organizations/${o.id}`})),
    ...integrationHealth
      .filter((i) => i.state !== 'operational')
      .map((i) => ({icon: <PlugZap size={15} />, tone: 'warn' as const, title: `${i.name} sync degraded`, sub: i.lastIncident ?? '', to: '/integrations'})),
    ...tickets
      .filter((t) => t.priority === 'urgent' && t.status !== 'resolved')
      .map((t) => ({icon: <LifeBuoy size={15} />, tone: 'bad' as const, title: t.subject, sub: `${t.orgName} · ${ago(t.createdAt)}`, to: `/support?t=${t.id}`})),
  ];

  const funnel = LEAD_STATUSES.slice(0, 7).map((s) => ({...s, count: leads.filter((l) => l.status === s.key).length}));
  const recent = [...organizations].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6);
  const hour = 16;

  return (
    <>
      <PageHeader
        title={`Good ${hour < 12 ? 'morning' : hour < 17 ? 'afternoon' : 'evening'}, ${admin.name.split(' ')[0]}`}
        sub="Here is how RealtyVA is doing today, Thursday 10 December."
        actions={
          <>
            <Segmented
              value={range}
              onChange={setRange}
              options={[
                {value: '7', label: '7 days'},
                {value: '30', label: '30 days'},
              ]}
            />
            <Button icon={<Download size={15} />} onClick={() => downloadCsv('mrr.csv', mrrSeries)}>
              Export
            </Button>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Monthly recurring revenue" value={money(currentMrr)} delta={change(currentMrr, prevMrr)} hint="vs Nov" icon={<TrendingUp size={15} />} spark={mrrSeries.map((m) => m.mrr)} />
        <Stat label="Paying brokerages" value={activeOrgs} delta={8.3} hint={`${organizations.filter((o) => o.status === 'trialing').length} on trial`} icon={<Building2 size={15} />} spark={[22, 23, 23, 24, 25, 25, 26, 27, 27, 28, 29, activeOrgs]} />
        <Stat label={`Leads captured · ${range}d`} value={compact(k.leads)} delta={k.leadsDelta} hint="all sources" icon={<UserSquare2 size={15} />} spark={k.leadSpark} />
        <Stat label="Lead → appointment" value={pct(conv)} delta={2.1} hint="all orgs" icon={<Target size={15} />} spark={[9.1, 9.4, 9.2, 9.8, 10.3, 10.1, 10.7, 11.2, 11, 11.6, 11.9, conv]} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="Revenue"
            sub={`MRR ${money(currentMrr)} · ARR ${money(currentMrr * 12)}`}
            right={<Badge tone="good">+{change(currentMrr, mrrSeries[0].mrr).toFixed(0)}% YTD</Badge>}
          />
          <LineChart data={mrrSeries} x="month" series={[{key: 'mrr', label: 'MRR', color: 'var(--brand-500)'}]} area fmt={(v) => money(v)} height={250} />
        </Card>
        <Card>
          <CardHeader title="Plan mix" sub="Brokerages by plan (excl. canceled)" />
          <SegmentBar items={planMix} />
          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm">
            <div>
              <div className="text-xs text-fg-subtle">ARPA</div>
              <div className="mt-0.5 font-semibold text-fg">{money(currentMrr / Math.max(1, organizations.filter((o) => o.mrr > 0).length))}</div>
            </div>
            <div>
              <div className="text-xs text-fg-subtle">Net revenue retention</div>
              <div className="mt-0.5 font-semibold text-fg">108%</div>
            </div>
          </div>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Leads captured per day" sub="By source, last 30 days" right={<Legend series={SOURCE_SERIES} className="hidden md:flex" />} />
          <BarChart data={leadsDaily} x="date" series={SOURCE_SERIES} xFmt={(d) => shortDate(d)} height={250} />
          <Legend series={SOURCE_SERIES} className="mt-3 md:hidden" />
        </Card>
        <Card>
          <CardHeader title="Needs attention" sub={`${attention.length} items`} />
          <ul className="-mx-2 space-y-0.5">
            {attention.slice(0, 6).map((a, i) => (
              <li key={i}>
                <Link to={a.to} className="group flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-surface-2">
                  <span className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg ${a.tone === 'bad' ? 'bg-bad-soft text-bad-ink' : 'bg-warn-soft text-warn-ink'}`}>{a.icon}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-fg">{a.title}</span>
                    <span className="block truncate text-xs text-fg-subtle">{a.sub}</span>
                  </span>
                  <ArrowRight size={14} className="mt-1.5 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-4">
        <Stat label={`AI conversations · ${range}d`} value={compact(k.convos)} delta={k.convosDelta} icon={<Bot size={15} />} spark={k.convoSpark} />
        <Stat label="SMS delivery rate" value={pct(k.delivery)} delta={0.4} icon={<MessageSquare size={15} />} spark={k.deliverySpark} />
        <Card className="lg:col-span-2" pad={false}>
          <div className="flex items-center justify-between px-5 pt-4 pb-2">
            <h2 className="text-[15px] font-semibold text-fg">System status</h2>
            <Link to="/system" className="text-[13px] text-brand-ink hover:underline">
              View all
            </Link>
          </div>
          <ul className="grid grid-cols-2 gap-x-6 px-5 pb-4">
            {services.slice(0, 8).map((s) => (
              <li key={s.name} className="flex items-center justify-between border-b border-line/60 py-1.5 text-[13px] last:border-0">
                <span className="truncate text-fg-body">{s.name}</span>
                {s.state === 'operational' ? <StatusPill tone="good">OK</StatusPill> : <StatusPill tone="warn">Degraded</StatusPill>}
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader title="Lead pipeline" sub="All brokerages, current status" />
          <ul className="space-y-3">
            {funnel.map((f, i) => (
              <li key={f.key}>
                <div className="mb-1 flex justify-between text-[13px]">
                  <span className="text-fg-body">{f.label}</span>
                  <span className="text-fg tnum">{f.count}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-surface-3">
                  <div className="h-full rounded-full" style={{width: `${(f.count / Math.max(...funnel.map((x) => x.count))) * 100}%`, background: `color-mix(in oklch, var(--brand-500) ${100 - i * 9}%, var(--surface-3))`}} />
                </div>
              </li>
            ))}
          </ul>
        </Card>
        <Card className="xl:col-span-2" pad={false}>
          <div className="flex items-center justify-between px-5 pt-4 pb-3">
            <h2 className="text-[15px] font-semibold text-fg">Newest brokerages</h2>
            <Link to="/organizations" className="text-[13px] text-brand-ink hover:underline">
              All organizations
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <tbody>
                {recent.map((o) => (
                  <tr key={o.id} onClick={() => nav(`/organizations/${o.id}`)} className="cursor-pointer border-t border-line/70 hover:bg-surface-2">
                    <td className="py-2.5 pl-5">
                      <div className="flex items-center gap-3">
                        <Avatar name={o.name} square size={30} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-fg">{o.name}</div>
                          <div className="truncate text-xs text-fg-subtle">{o.market}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3">
                      <PlanBadge plan={o.plan} />
                    </td>
                    <td className="hidden px-3 md:table-cell">
                      <OrgStatusPill status={o.status} />
                    </td>
                    <td className="px-3 text-right text-fg tnum">{o.mrr ? money(o.mrr) : '—'}</td>
                    <td className="hidden pr-5 text-right text-xs text-fg-subtle sm:table-cell">{ago(o.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {attention.length > 6 && (
        <p className="mt-4 flex items-center gap-2 text-xs text-fg-subtle">
          <AlertTriangle size={13} /> {attention.length - 6} more items need attention — see Billing and Support.
        </p>
      )}
    </>
  );
};
