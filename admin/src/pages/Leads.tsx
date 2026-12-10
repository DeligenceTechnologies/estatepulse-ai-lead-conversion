import {Download, Mail, MessageSquare, Phone, Search} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {BarList} from '@/components/charts';
import {Avatar, Button, Card, CardHeader, Drawer, Input, KV, PageHeader, Select} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {Stat} from '@/components/ui/Stat';
import {LEAD_SOURCES, LEAD_STATUSES, leads, type Lead, type LeadSource, type LeadStatus, type Temperature} from '@/data/seed';
import {ago, dateTime, downloadCsv, pct} from '@/lib/format';
import {FilterBar, LeadStatusBadge, Score, TempBadge} from './shared';

export const Leads = () => {
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [status, setStatus] = useState<'all' | LeadStatus>('all');
  const [source, setSource] = useState<'all' | LeadSource>('all');
  const [temp, setTemp] = useState<'all' | Temperature>('all');
  const [open, setOpen] = useState<Lead | null>(null);

  const rows = useMemo(
    () =>
      leads.filter(
        (l) =>
          (status === 'all' || l.status === status) &&
          (source === 'all' || l.source === source) &&
          (temp === 'all' || l.temperature === temp) &&
          (!q || `${l.name} ${l.email} ${l.phone} ${l.orgName}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [q, status, source, temp],
  );

  const columns: Column<Lead>[] = [
    {
      key: 'name',
      header: 'Lead',
      sort: (l) => l.name,
      render: (l) => (
        <div className="flex items-center gap-3">
          <Avatar name={l.name} size={30} />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{l.name}</div>
            <div className="truncate text-xs text-fg-subtle">{l.intent}</div>
          </div>
        </div>
      ),
    },
    {key: 'org', header: 'Brokerage', sort: (l) => l.orgName, hideBelow: 'lg', render: (l) => <span className="text-fg-body">{l.orgName}</span>},
    {key: 'status', header: 'Status', sort: (l) => LEAD_STATUSES.findIndex((s) => s.key === l.status), render: (l) => <LeadStatusBadge status={l.status} />},
    {key: 'temp', header: 'Temp', sort: (l) => l.score, hideBelow: 'md', render: (l) => <TempBadge t={l.temperature} />},
    {key: 'score', header: 'AI score', sort: (l) => l.score, hideBelow: 'md', render: (l) => <Score value={l.score} />},
    {key: 'source', header: 'Source', sort: (l) => l.source, hideBelow: 'xl', render: (l) => <span className="text-fg-muted">{l.source}</span>},
    {key: 'created', header: 'Created', sort: (l) => l.createdAt, render: (l) => <span className="text-fg-muted">{ago(l.createdAt)}</span>},
  ];

  const hot = leads.filter((l) => l.temperature === 'hot').length;
  const booked = leads.filter((l) => l.status === 'appointment_booked' || l.status === 'closed').length;
  const bySource = LEAD_SOURCES.map((s) => ({label: s, value: leads.filter((l) => l.source === s).length})).sort((a, b) => b.value - a.value);

  return (
    <>
      <PageHeader
        title="Leads"
        sub="A live sample across every brokerage — read-only for support and QA."
        actions={
          <Button icon={<Download size={15} />} onClick={() => downloadCsv('leads.csv', rows as unknown as Record<string, unknown>[])}>
            Export CSV
          </Button>
        }
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Leads (30 days)" value="48,210" delta={12.4} />
        <Stat label="Hot leads" value={pct((hot / leads.length) * 100, 0)} hint="AI score above 72" delta={1.8} />
        <Stat label="Booked or closed" value={pct((booked / leads.length) * 100)} delta={2.1} />
        <Stat label="Median first reply" value="1m 42s" delta={-14.5} goodWhen="down" hint="AI text after capture" />
      </div>
      <div className="grid gap-4 xl:grid-cols-4">
        <Card pad={false} className="xl:col-span-3">
          <FilterBar>
            <Input icon={<Search size={15} />} placeholder="Search name, phone, email…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-64" />
            <Select label="Status" value={status} onChange={setStatus} options={[{value: 'all', label: 'All statuses'}, ...LEAD_STATUSES.map((s) => ({value: s.key, label: s.label}))]} />
            <Select label="Source" value={source} onChange={setSource} options={[{value: 'all', label: 'All sources'}, ...LEAD_SOURCES.map((s) => ({value: s, label: s}))]} />
            <Select
              label="Temperature"
              value={temp}
              onChange={setTemp}
              options={[
                {value: 'all', label: 'Any temperature'},
                {value: 'hot', label: 'Hot'},
                {value: 'warm', label: 'Warm'},
                {value: 'cold', label: 'Cold'},
              ]}
            />
          </FilterBar>
          <DataTable rows={rows} columns={columns} onRowClick={setOpen} initialSort={{key: 'created', dir: 'desc'}} />
        </Card>
        <Card>
          <CardHeader title="By source" sub="Sample of 180 leads" />
          <BarList items={bySource} />
        </Card>
      </div>

      <Drawer open={!!open} onClose={() => setOpen(null)} title={open?.name} sub={open?.intent}>
        {open && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center gap-3">
              <LeadStatusBadge status={open.status} />
              <TempBadge t={open.temperature} />
              <Score value={open.score} />
            </div>
            <div className="divide-y divide-line rounded-lg border border-line px-4">
              <KV k="Phone">
                <span className="flex items-center gap-1.5">
                  <Phone size={13} /> {open.phone}
                </span>
              </KV>
              <KV k="Email">
                <span className="flex items-center gap-1.5">
                  <Mail size={13} /> {open.email}
                </span>
              </KV>
              <KV k="Brokerage">
                <Link to={`/organizations/${open.orgId}`} className="text-brand-ink hover:underline">
                  {open.orgName}
                </Link>
              </KV>
              <KV k="Assigned agent">{open.agent}</KV>
              <KV k="Budget">{open.budget}</KV>
              <KV k="Source">{open.source}</KV>
              <KV k="Captured">{dateTime(open.createdAt)}</KV>
            </div>
            <div>
              <h3 className="mb-3 text-sm font-semibold text-fg">Conversation</h3>
              <div className="space-y-2.5">
                <Bubble side="out" at={open.createdAt}>
                  Hi {open.name.split(' ')[0]}, thanks for reaching out to {open.orgName}! Are you looking to {open.intent.startsWith('Sell') ? 'sell' : 'buy'} in the next few months?
                </Bubble>
                {open.status !== 'new' && open.status !== 'contacting' && open.status !== 'unresponsive' && (
                  <>
                    <Bubble side="in" at={open.lastTouchAt}>
                      Yes, ideally before spring. Budget is around {open.budget}.
                    </Bubble>
                    <Bubble side="out" at={open.lastTouchAt}>
                      Great — {open.agent.split(' ')[0]} can walk you through a few options. Does Saturday at 11 work for a quick call?
                    </Bubble>
                  </>
                )}
                {open.status === 'unresponsive' && <p className="text-center text-xs text-fg-subtle">3 follow-ups sent · no reply</p>}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </>
  );
};

const Bubble = ({side, at, children}: {side: 'in' | 'out'; at: string; children: React.ReactNode}) => (
  <div className={side === 'out' ? 'flex justify-end' : 'flex'}>
    <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm ${side === 'out' ? 'rounded-br-md bg-brand-600 text-white' : 'rounded-bl-md bg-surface-3 text-fg'}`}>
      {children}
      <div className={`mt-1 flex items-center gap-1 text-[10px] ${side === 'out' ? 'text-white/70' : 'text-fg-subtle'}`}>
        <MessageSquare size={10} /> {side === 'out' ? 'AI · SMS' : 'SMS'} · {ago(at)}
      </div>
    </div>
  </div>
);
