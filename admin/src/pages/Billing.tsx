import {CreditCard, Download, FileText, MoreHorizontal, RefreshCw, RotateCcw, Search, TrendingDown, TrendingUp, Wallet} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Link} from 'react-router-dom';
import {BarChart, Legend, type Series} from '@/components/charts';
import {Card, CardHeader, IconButton, Input, Menu, PageHeader, Button, Tabs, useConfirm, useToast} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {Stat} from '@/components/ui/Stat';
import {currentMrr, invoices as SEED, mrrSeries, organizations, PLAN_ORDER, PLANS, type Invoice, type InvoiceStatus} from '@/data/seed';
import {compact, date, downloadCsv, money} from '@/lib/format';
import {FilterBar, InvoicePill, PlanBadge} from './shared';

const MOVES: Series[] = [
  {key: 'newMrr', label: 'New', color: 'var(--s1)'},
  {key: 'expansion', label: 'Expansion', color: 'var(--s3)'},
];
const CHURN: Series = {key: 'churn', label: 'Churn', color: 'var(--s8)'};

export const Billing = () => {
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [list, setList] = useState(SEED);
  const [tab, setTab] = useState<'all' | InvoiceStatus>('all');
  const [q, setQ] = useState('');
  const rows = useMemo(() => list.filter((i) => (tab === 'all' || i.status === tab) && (!q || `${i.number} ${i.orgName}`.toLowerCase().includes(q.toLowerCase()))), [list, tab, q]);
  const set = (id: string, status: InvoiceStatus) => setList((l) => l.map((i) => (i.id === id ? {...i, status} : i)));

  const failed = list.filter((i) => i.status === 'failed');
  const last = mrrSeries[11];
  const churnRate = (last.churn / mrrSeries[10].mrr) * 100;

  const byPlan = PLAN_ORDER.map((p) => {
    const os = organizations.filter((o) => o.plan === p);
    return {plan: p, count: os.length, paying: os.filter((o) => o.mrr > 0).length, mrr: os.reduce((n, o) => n + o.mrr, 0), yearly: os.filter((o) => o.interval === 'YEARLY').length};
  });

  const columns: Column<Invoice>[] = [
    {
      key: 'n',
      header: 'Invoice',
      sort: (i) => i.number,
      render: (i) => (
        <div className="flex items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-lg bg-surface-3 text-fg-subtle">
            <FileText size={15} />
          </span>
          <span className="font-medium text-fg">{i.number}</span>
        </div>
      ),
    },
    {
      key: 'org',
      header: 'Organization',
      sort: (i) => i.orgName,
      render: (i) => (
        <Link to={`/organizations/${i.orgId}`} onClick={(e) => e.stopPropagation()} className="text-fg-body hover:text-brand-ink hover:underline">
          {i.orgName}
        </Link>
      ),
    },
    {key: 'plan', header: 'Plan', hideBelow: 'md', render: (i) => <PlanBadge plan={i.plan} />},
    {key: 'date', header: 'Issued', sort: (i) => i.issuedAt, hideBelow: 'md', render: (i) => <span className="text-fg-muted">{date(i.issuedAt)}</span>},
    {key: 'method', header: 'Method', hideBelow: 'xl', render: (i) => <span className="flex items-center gap-1.5 text-fg-muted"><CreditCard size={13} />{i.method}</span>},
    {key: 'status', header: 'Status', sort: (i) => i.status, render: (i) => <InvoicePill status={i.status} />},
    {key: 'amt', header: 'Amount', align: 'right', sort: (i) => i.amount, render: (i) => <span className="text-fg">{money(i.amount)}</span>},
    {
      key: 'x',
      header: '',
      className: 'w-10',
      render: (i) => (
        <Menu
          trigger={(t) => (
            <IconButton label="Invoice actions" onClick={t}>
              <MoreHorizontal size={17} />
            </IconButton>
          )}
          items={[
            {label: 'Download PDF', icon: <Download size={15} />, onClick: () => toast(`${i.number}.pdf downloaded`, 'info')},
            ...(i.status === 'failed' || i.status === 'open' ? [{label: 'Retry charge', icon: <RefreshCw size={15} />, onClick: () => (set(i.id, 'paid'), toast(`${i.number} charged successfully`))}] : []),
            ...(i.status === 'paid'
              ? [
                  'sep' as const,
                  {
                    label: 'Refund',
                    icon: <RotateCcw size={15} />,
                    danger: true,
                    onClick: () =>
                      ask({
                        title: `Refund ${money(i.amount)}?`,
                        body: `${i.number} for ${i.orgName} is refunded to ${i.method}. It takes 5–10 days to reach the customer. The subscription stays active.`,
                        cta: 'Issue refund',
                        danger: true,
                        run: () => (set(i.id, 'refunded'), toast(`Refund issued for ${i.number}`)),
                      }),
                  },
                ]
              : []),
          ]}
        />
      ),
    },
  ];

  return (
    <>
      {node}
      <PageHeader
        title="Billing"
        sub="Subscriptions, revenue movement and invoices (Stripe)."
        actions={
          <Button icon={<Download size={15} />} onClick={() => downloadCsv('invoices.csv', rows as unknown as Record<string, unknown>[])}>
            Export invoices
          </Button>
        }
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="MRR" value={money(currentMrr)} delta={((currentMrr - mrrSeries[10].mrr) / mrrSeries[10].mrr) * 100} icon={<TrendingUp size={15} />} spark={mrrSeries.map((m) => m.mrr)} />
        <Stat label="ARR run-rate" value={money(currentMrr * 12)} hint="MRR × 12" icon={<Wallet size={15} />} />
        <Stat label="Revenue churn (Dec)" value={`${churnRate.toFixed(1)}%`} delta={-0.6} goodWhen="down" icon={<TrendingDown size={15} />} spark={mrrSeries.map((m) => m.churn)} />
        <Stat label="Failed payments" value={money(failed.reduce((n, i) => n + i.amount, 0))} hint={`${failed.length} invoices to recover`} icon={<CreditCard size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="MRR movement" sub="New and expansion above the line, churn below" right={<Legend series={[...MOVES, CHURN]} />} />
          <BarChart data={mrrSeries} x="month" series={MOVES} negativeKey={CHURN} fmt={(v) => `$${compact(v)}`} height={260} />
        </Card>
        <Card pad={false}>
          <div className="px-5 pt-5 pb-3">
            <h2 className="text-[15px] font-semibold text-fg">Plans</h2>
            <p className="mt-0.5 text-[13px] text-fg-subtle">Brokerages and MRR per plan</p>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="border-y border-line text-left text-xs text-fg-subtle uppercase">
                <th className="px-5 py-2 font-medium">Plan</th>
                <th className="px-2 py-2 text-right font-medium">Paying</th>
                <th className="px-5 py-2 text-right font-medium">MRR</th>
              </tr>
            </thead>
            <tbody>
              {byPlan.map((p) => (
                <tr key={p.plan} className="border-b border-line/70 last:border-0">
                  <td className="px-5 py-3">
                    <div className="font-medium text-fg">{PLANS[p.plan].name}</div>
                    <div className="text-xs text-fg-subtle">
                      {money(PLANS[p.plan].monthly)}/mo · {p.yearly} yearly
                    </div>
                  </td>
                  <td className="px-2 text-right text-fg tnum">
                    {p.paying}
                    <span className="text-fg-subtle">/{p.count}</span>
                  </td>
                  <td className="px-5 text-right font-medium text-fg tnum">{money(p.mrr)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>

      <Card pad={false} className="mt-4">
        <div className="px-3">
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              {value: 'all', label: 'All invoices', count: list.length},
              {value: 'paid', label: 'Paid', count: list.filter((i) => i.status === 'paid').length},
              {value: 'open', label: 'Open', count: list.filter((i) => i.status === 'open').length},
              {value: 'failed', label: 'Failed', count: failed.length},
              {value: 'refunded', label: 'Refunded', count: list.filter((i) => i.status === 'refunded').length},
            ]}
          />
        </div>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search invoice # or organization…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
        </FilterBar>
        <DataTable rows={rows} columns={columns} initialSort={{key: 'date', dir: 'desc'}} pageSize={10} />
      </Card>
    </>
  );
};
