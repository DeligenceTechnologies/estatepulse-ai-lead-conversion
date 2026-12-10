import {AlertTriangle, CheckCircle2, Clock, Loader2, PlugZap, RefreshCw, Search, XCircle} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Badge, Button, Card, CardHeader, Drawer, Input, KV, PageHeader, Select, StatusPill, useToast} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {Stat} from '@/components/ui/Stat';
import {integrationHealth, syncRuns, type IntegrationHealth, type SyncRun} from '@/data/seed';
import {ago, cx, num} from '@/lib/format';
import {FilterBar, HealthPill} from './shared';

const RunStatus = ({s}: {s: SyncRun['status']}) =>
  s === 'success' ? (
    <StatusPill tone="good">Success</StatusPill>
  ) : s === 'failed' ? (
    <StatusPill tone="bad">Failed</StatusPill>
  ) : s === 'partial' ? (
    <StatusPill tone="warn">Partial</StatusPill>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info-ink">
      <Loader2 size={12} className="animate-spin" /> Running
    </span>
  );

export const Integrations = () => {
  const toast = useToast();
  const [open, setOpen] = useState<IntegrationHealth | null>(null);
  const [cat, setCat] = useState<'all' | IntegrationHealth['category']>('all');
  const [runFilter, setRunFilter] = useState<'all' | SyncRun['status']>('all');
  const [q, setQ] = useState('');
  const [retrying, setRetrying] = useState<string | null>(null);

  const cards = integrationHealth.filter((i) => cat === 'all' || i.category === cat);
  const runs = useMemo(() => syncRuns.filter((r) => (runFilter === 'all' || r.status === runFilter) && (!q || `${r.integration} ${r.orgName}`.toLowerCase().includes(q.toLowerCase()))), [runFilter, q]);

  const total = integrationHealth.reduce((n, i) => n + i.connections, 0);
  const syncs = integrationHealth.reduce((n, i) => n + i.syncs24h, 0);
  const errors = integrationHealth.reduce((n, i) => n + i.errors24h, 0);

  const columns: Column<SyncRun>[] = [
    {key: 'int', header: 'Integration', sort: (r) => r.integration, render: (r) => <span className="font-medium text-fg">{r.integration}</span>},
    {key: 'org', header: 'Organization', sort: (r) => r.orgName, hideBelow: 'md', render: (r) => <span className="text-fg-body">{r.orgName}</span>},
    {key: 'trigger', header: 'Trigger', hideBelow: 'lg', render: (r) => <Badge>{r.trigger}</Badge>},
    {
      key: 'status',
      header: 'Status',
      sort: (r) => r.status,
      render: (r) => (
        <div>
          <RunStatus s={r.status} />
          {r.error && <div className="mt-1 max-w-56 truncate font-mono text-[11px] text-bad-ink">{r.error}</div>}
        </div>
      ),
    },
    {key: 'records', header: 'Records', align: 'right', sort: (r) => r.records, render: (r) => num(r.records)},
    {key: 'dur', header: 'Duration', align: 'right', hideBelow: 'md', sort: (r) => r.durationMs, render: (r) => <span className="text-fg-muted">{(r.durationMs / 1000).toFixed(1)}s</span>},
    {key: 'at', header: 'Started', sort: (r) => r.at, render: (r) => <span className="text-fg-muted">{ago(r.at)}</span>},
    {
      key: 'x',
      header: '',
      render: (r) =>
        r.status === 'failed' ? (
          <Button
            size="sm"
            loading={retrying === r.id}
            icon={<RefreshCw size={13} />}
            onClick={(e) => {
              e.stopPropagation();
              setRetrying(r.id);
              setTimeout(() => (setRetrying(null), toast(`${r.integration} sync re-queued for ${r.orgName}`)), 900);
            }}
          >
            Retry
          </Button>
        ) : null,
    },
  ];

  return (
    <>
      <PageHeader title="Integrations" sub="Connection health across every brokerage. OAuth runs through self-hosted Nango." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Live connections" value={num(total)} delta={9.1} icon={<PlugZap size={15} />} />
        <Stat label="Syncs (24h)" value={num(syncs)} icon={<RefreshCw size={15} />} />
        <Stat label="Sync success rate" value={`${(100 - (errors / syncs) * 100).toFixed(2)}%`} delta={-0.3} hint="HubSpot rate limits" />
        <Stat label="Errors (24h)" value={num(errors)} delta={42} goodWhen="down" icon={<AlertTriangle size={15} />} />
      </div>

      {integrationHealth.some((i) => i.state !== 'operational') && (
        <div className="mt-4 flex items-start gap-3 rounded-xl border border-warn/40 bg-warn-soft px-4 py-3 text-sm">
          <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warn-ink" />
          <div>
            <div className="font-semibold text-fg">HubSpot sync is degraded</div>
            <div className="text-fg-body">{integrationHealth.find((i) => i.state !== 'operational')?.lastIncident}</div>
          </div>
        </div>
      )}

      <div className="mt-6 mb-3 flex items-center justify-between">
        <h2 className="text-[15px] font-semibold text-fg">Providers</h2>
        <Select
          label="Category"
          value={cat}
          onChange={setCat}
          options={[
            {value: 'all', label: 'All categories'},
            {value: 'Lead source', label: 'Lead sources'},
            {value: 'CRM', label: 'CRMs'},
            {value: 'Email', label: 'Email'},
            {value: 'Messaging', label: 'Messaging'},
            {value: 'Calendar', label: 'Calendar'},
            {value: 'Team', label: 'Team'},
          ]}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
        {cards.map((i) => (
          <button
            key={i.name}
            onClick={() => setOpen(i)}
            className={cx('anim-rise rounded-xl border bg-surface p-4 text-left shadow-card transition-colors hover:border-line-strong', i.state === 'operational' ? 'border-line' : 'border-warn/50')}
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold text-fg">{i.name}</div>
                <div className="text-xs text-fg-subtle">
                  {i.category} · via {i.via}
                </div>
              </div>
              <HealthPill state={i.state} />
            </div>
            <div className="mt-4 grid grid-cols-3 gap-2 text-center">
              {[
                ['Connected', num(i.connections)],
                ['Success', `${i.successRate}%`],
                ['p95', `${(i.p95ms / 1000).toFixed(1)}s`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg bg-surface-2 py-2">
                  <div className="text-sm font-semibold text-fg tnum">{v}</div>
                  <div className="text-[11px] text-fg-subtle">{k}</div>
                </div>
              ))}
            </div>
          </button>
        ))}
      </div>

      <Card pad={false} className="mt-6">
        <div className="px-5 pt-5">
          <CardHeader title="Recent sync runs" sub="Newest first across all brokerages" />
        </div>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search integration or organization…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
          <Select
            label="Status"
            value={runFilter}
            onChange={setRunFilter}
            options={[
              {value: 'all', label: 'All runs'},
              {value: 'success', label: 'Success'},
              {value: 'partial', label: 'Partial'},
              {value: 'failed', label: 'Failed'},
              {value: 'running', label: 'Running'},
            ]}
          />
        </FilterBar>
        <DataTable rows={runs} columns={columns} pageSize={10} />
      </Card>

      <Drawer open={!!open} onClose={() => setOpen(null)} title={open?.name} sub={open && `${open.category} · via ${open.via}`}>
        {open && (
          <div className="space-y-6">
            <HealthPill state={open.state} />
            {open.lastIncident && <p className="rounded-lg bg-warn-soft px-3 py-2 text-sm text-fg">{open.lastIncident}</p>}
            <div className="divide-y divide-line rounded-lg border border-line px-4">
              <KV k="Connected organizations">{num(open.connections)}</KV>
              <KV k="Syncs in last 24h">{num(open.syncs24h)}</KV>
              <KV k="Errors in last 24h">{num(open.errors24h)}</KV>
              <KV k="Success rate">{open.successRate}%</KV>
              <KV k="p95 latency">{num(open.p95ms)} ms</KV>
            </div>
            {open.scopes && (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-fg">OAuth scopes requested</h3>
                <div className="flex flex-wrap gap-1.5">
                  {open.scopes.map((s) => (
                    <code key={s} className="rounded-md border border-line bg-surface-2 px-2 py-1 text-xs text-fg-body">
                      {s}
                    </code>
                  ))}
                </div>
              </div>
            )}
            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Latest runs</h3>
              <ul className="space-y-2">
                {syncRuns
                  .filter((r) => r.integration === open.name)
                  .slice(0, 6)
                  .map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 rounded-lg border border-line px-3 py-2 text-sm">
                      <span className="flex items-center gap-2">
                        {r.status === 'success' ? <CheckCircle2 size={14} className="text-good-ink" /> : r.status === 'failed' ? <XCircle size={14} className="text-bad-ink" /> : <Clock size={14} className="text-warn-ink" />}
                        <span className="text-fg">{r.orgName}</span>
                      </span>
                      <span className="text-xs text-fg-subtle">{ago(r.at)}</span>
                    </li>
                  ))}
              </ul>
            </div>
            <Button icon={<RefreshCw size={15} />} onClick={() => toast(`Health check queued for ${open.name}`, 'info')}>
              Run health check
            </Button>
          </div>
        )}
      </Drawer>
    </>
  );
};
