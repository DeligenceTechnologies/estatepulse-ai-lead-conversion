import {Bot, Download, Search, Shield, User} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Avatar, Badge, Button, Card, Input, PageHeader, Select, type Tone} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {auditLog, type AuditEvent, type AuditKind} from '@/data/seed';
import {dateTime, downloadCsv} from '@/lib/format';
import {FilterBar} from './shared';

const KIND: Record<AuditKind, [Tone, string]> = {
  auth: ['neutral', 'Auth'],
  billing: ['info', 'Billing'],
  org: ['brand', 'Organization'],
  integration: ['neutral', 'Integration'],
  security: ['bad', 'Security'],
  admin: ['warn', 'Staff action'],
};

export const AuditLog = () => {
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | AuditKind>('all');
  const [actor, setActor] = useState<'all' | AuditEvent['actorType']>('all');
  const rows = useMemo(
    () => auditLog.filter((e) => (kind === 'all' || e.kind === kind) && (actor === 'all' || e.actorType === actor) && (!q || `${e.actor} ${e.action} ${e.target} ${e.ip}`.toLowerCase().includes(q.toLowerCase()))),
    [q, kind, actor],
  );

  const columns: Column<AuditEvent>[] = [
    {key: 'at', header: 'Time', sort: (e) => e.at, render: (e) => <span className="whitespace-nowrap text-fg-muted tnum">{dateTime(e.at)}</span>},
    {
      key: 'actor',
      header: 'Actor',
      sort: (e) => e.actor,
      render: (e) => (
        <div className="flex items-center gap-2.5">
          {e.actorType === 'system' ? (
            <span className="flex size-7 items-center justify-center rounded-full bg-surface-3 text-fg-subtle">
              <Bot size={14} />
            </span>
          ) : (
            <Avatar name={e.actor} size={28} />
          )}
          <div>
            <div className="font-medium text-fg">{e.actor}</div>
            <div className="flex items-center gap-1 text-[11px] text-fg-subtle">
              {e.actorType === 'admin' ? <Shield size={10} /> : e.actorType === 'user' ? <User size={10} /> : null}
              {e.actorType === 'admin' ? 'RealtyVA staff' : e.actorType === 'user' ? 'Customer' : 'Automated'}
            </div>
          </div>
        </div>
      ),
    },
    {key: 'action', header: 'Action', render: (e) => <span className="text-fg-body">{e.action[0].toUpperCase() + e.action.slice(1)}</span>},
    {key: 'target', header: 'Organization', sort: (e) => e.target, hideBelow: 'md', render: (e) => <span className="text-fg-body">{e.target}</span>},
    {key: 'kind', header: 'Type', sort: (e) => e.kind, render: (e) => <Badge tone={KIND[e.kind][0]}>{KIND[e.kind][1]}</Badge>},
    {key: 'ip', header: 'IP address', hideBelow: 'lg', render: (e) => <code className="text-xs text-fg-muted">{e.ip}</code>},
  ];

  return (
    <>
      <PageHeader
        title="Audit log"
        sub="Every sign-in, plan change, staff action and security event. Kept for 400 days."
        actions={
          <Button icon={<Download size={15} />} onClick={() => downloadCsv('audit-log.csv', rows as unknown as Record<string, unknown>[])}>
            Export CSV
          </Button>
        }
      />
      <Card pad={false}>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search actor, action, IP…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
          <Select label="Type" value={kind} onChange={setKind} options={[{value: 'all', label: 'All types'}, ...(Object.keys(KIND) as AuditKind[]).map((k) => ({value: k, label: KIND[k][1]}))]} />
          <Select
            label="Actor"
            value={actor}
            onChange={setActor}
            options={[
              {value: 'all', label: 'Anyone'},
              {value: 'admin', label: 'RealtyVA staff'},
              {value: 'user', label: 'Customers'},
              {value: 'system', label: 'System'},
            ]}
          />
        </FilterBar>
        <DataTable rows={rows} columns={columns} initialSort={{key: 'at', dir: 'desc'}} pageSize={15} />
      </Card>
    </>
  );
};
