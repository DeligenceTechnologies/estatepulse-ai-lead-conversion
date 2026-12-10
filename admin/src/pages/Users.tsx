import {Ban, Download, KeyRound, LogOut, Search, ShieldCheck, ShieldOff, UserCheck} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, Drawer, Input, KV, PageHeader, Select, Tabs, useConfirm, useToast} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {Stat} from '@/components/ui/Stat';
import {auditLog, users as SEED, type Role, type User, type UserStatus} from '@/data/seed';
import {ago, date, dateTime, downloadCsv, num} from '@/lib/format';
import {FilterBar, UserStatusPill} from './shared';

export const Users = () => {
  const [params] = useSearchParams();
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [list, setList] = useState(SEED);
  const [q, setQ] = useState(params.get('q') ?? '');
  const [tab, setTab] = useState<'all' | UserStatus>('all');
  const [role, setRole] = useState<'all' | Role>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const open = list.find((u) => u.id === openId);

  const rows = useMemo(
    () => list.filter((u) => (tab === 'all' || u.status === tab) && (role === 'all' || u.role === role) && (!q || `${u.name} ${u.email} ${u.orgName}`.toLowerCase().includes(q.toLowerCase()))),
    [list, q, tab, role],
  );
  const patch = (id: string, p: Partial<User>) => setList((l) => l.map((u) => (u.id === id ? {...u, ...p} : u)));

  const columns: Column<User>[] = [
    {
      key: 'name',
      header: 'User',
      sort: (u) => u.name,
      render: (u) => (
        <div className="flex items-center gap-3">
          <Avatar name={u.name} size={32} />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{u.name}</div>
            <div className="truncate text-xs text-fg-subtle">{u.email}</div>
          </div>
        </div>
      ),
    },
    {key: 'org', header: 'Organization', sort: (u) => u.orgName, hideBelow: 'md', render: (u) => <span className="text-fg-body">{u.orgName}</span>},
    {key: 'role', header: 'Role', sort: (u) => u.role, render: (u) => <Badge tone={u.role === 'Owner' ? 'brand' : u.role === 'Admin' ? 'info' : 'neutral'}>{u.role}</Badge>},
    {key: 'status', header: 'Status', sort: (u) => u.status, render: (u) => <UserStatusPill status={u.status} />},
    {
      key: '2fa',
      header: 'Security',
      hideBelow: 'lg',
      render: (u) => (
        <span className="flex items-center gap-1.5 text-xs text-fg-muted">
          {u.twoFactor ? <ShieldCheck size={14} className="text-good-ink" /> : <ShieldOff size={14} />}
          {u.twoFactor ? '2FA' : 'No 2FA'} · {u.signIn}
        </span>
      ),
    },
    {key: 'leads', header: 'Leads', align: 'right', hideBelow: 'xl', sort: (u) => u.leadsAssigned, render: (u) => num(u.leadsAssigned)},
    {key: 'last', header: 'Last active', sort: (u) => u.lastActiveAt, render: (u) => <span className="text-fg-muted">{u.lastActiveAt ? ago(u.lastActiveAt) : 'Never'}</span>},
  ];

  const active = list.filter((u) => u.status === 'active');
  const dau = active.filter((u) => u.lastActiveAt && Date.parse(u.lastActiveAt) > Date.parse('2026-12-09T10:30:00Z')).length;

  return (
    <>
      {node}
      <PageHeader
        title="Users"
        sub="Everyone with a login across all brokerages."
        actions={
          <Button icon={<Download size={15} />} onClick={() => downloadCsv('users.csv', rows as unknown as Record<string, unknown>[])}>
            Export CSV
          </Button>
        }
      />
      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Total users" value={num(list.length)} delta={6.8} hint="vs last month" />
        <Stat label="Active in last 24h" value={num(dau)} hint={`${Math.round((dau / active.length) * 100)}% of active users`} />
        <Stat label="Two-factor adoption" value={`${Math.round((list.filter((u) => u.twoFactor).length / list.length) * 100)}%`} delta={3.2} />
        <Stat label="Pending invites" value={list.filter((u) => u.status === 'invited').length} hint="awaiting acceptance" />
      </div>
      <Card pad={false}>
        <div className="px-3">
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              {value: 'all', label: 'All', count: list.length},
              {value: 'active', label: 'Active', count: active.length},
              {value: 'invited', label: 'Invited', count: list.filter((u) => u.status === 'invited').length},
              {value: 'suspended', label: 'Suspended', count: list.filter((u) => u.status === 'suspended').length},
            ]}
          />
        </div>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search name, email, brokerage…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
          <Select
            label="Role"
            value={role}
            onChange={setRole}
            options={[
              {value: 'all', label: 'All roles'},
              {value: 'Owner', label: 'Owner'},
              {value: 'Admin', label: 'Admin'},
              {value: 'Agent', label: 'Agent'},
              {value: 'Viewer', label: 'Viewer'},
            ]}
          />
        </FilterBar>
        <DataTable
          rows={rows}
          columns={columns}
          onRowClick={(u) => setOpenId(u.id)}
          selectable
          initialSort={{key: 'last', dir: 'desc'}}
          bulkActions={(ids, clear) => (
            <>
              <Button size="sm" icon={<LogOut size={14} />} onClick={() => (toast(`Signed out ${ids.length} users from all devices`), clear())}>
                Force sign-out
              </Button>
              <Button size="sm" icon={<KeyRound size={14} />} onClick={() => (toast(`Password reset sent to ${ids.length} users`), clear())}>
                Reset passwords
              </Button>
            </>
          )}
        />
      </Card>

      <Drawer
        open={!!open}
        onClose={() => setOpenId(null)}
        title={
          open && (
            <div className="flex items-center gap-3">
              <Avatar name={open.name} size={40} />
              <div>
                <div>{open.name}</div>
                <div className="text-sm font-normal text-fg-subtle">{open.email}</div>
              </div>
            </div>
          )
        }
        footer={
          open && (
            <>
              <Button icon={<KeyRound size={15} />} onClick={() => toast(`Password reset link sent to ${open.email}`)}>
                Reset password
              </Button>
              {open.status === 'suspended' ? (
                <Button variant="primary" icon={<UserCheck size={15} />} onClick={() => (patch(open.id, {status: 'active'}), toast('User reactivated'))}>
                  Reactivate
                </Button>
              ) : (
                <Button
                  variant="danger"
                  icon={<Ban size={15} />}
                  disabled={open.role === 'Owner'}
                  title={open.role === 'Owner' ? 'Transfer ownership before suspending the owner' : undefined}
                  onClick={() =>
                    ask({
                      title: `Suspend ${open.name}?`,
                      body: 'They are signed out everywhere and cannot sign in until reactivated. Their leads stay assigned.',
                      cta: 'Suspend user',
                      danger: true,
                      run: () => (patch(open.id, {status: 'suspended'}), toast('User suspended', 'bad')),
                    })
                  }
                >
                  Suspend
                </Button>
              )}
            </>
          )
        }
      >
        {open && (
          <div className="space-y-6">
            <div className="flex flex-wrap gap-2">
              <UserStatusPill status={open.status} />
              <Badge tone="brand">{open.role}</Badge>
              <Badge>{open.signIn} sign-in</Badge>
            </div>
            <div className="divide-y divide-line rounded-lg border border-line px-4">
              <KV k="Organization">
                <Link to={`/organizations/${open.orgId}`} className="text-brand-ink hover:underline">
                  {open.orgName}
                </Link>
              </KV>
              <KV k="User ID">
                <code className="text-xs">{open.id}</code>
              </KV>
              <KV k="Joined">{date(open.createdAt)}</KV>
              <KV k="Last active">{open.lastActiveAt ? ago(open.lastActiveAt) : 'Never'}</KV>
              <KV k="Leads assigned">{num(open.leadsAssigned)}</KV>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Security</h3>
              <div className="space-y-2">
                <div className="flex items-center justify-between rounded-lg border border-line px-4 py-3">
                  <div>
                    <div className="text-sm font-medium text-fg">Two-factor authentication</div>
                    <div className="text-xs text-fg-subtle">{open.twoFactor ? 'Authenticator app' : 'Not set up'}</div>
                  </div>
                  {open.twoFactor ? (
                    <Button size="sm" onClick={() => (patch(open.id, {twoFactor: false}), toast('2FA reset — user must enrol again'))}>
                      Reset 2FA
                    </Button>
                  ) : (
                    <Badge>Off</Badge>
                  )}
                </div>
                <div className="flex items-center justify-between rounded-lg border border-line px-4 py-3">
                  <div>
                    <div className="text-sm font-medium text-fg">Active sessions</div>
                    <div className="text-xs text-fg-subtle">Chrome on macOS · Safari on iPhone</div>
                  </div>
                  <Button size="sm" icon={<LogOut size={13} />} onClick={() => toast('Signed out of all devices')}>
                    Sign out all
                  </Button>
                </div>
              </div>
            </div>

            <div>
              <h3 className="mb-2 text-sm font-semibold text-fg">Recent activity</h3>
              <ul className="space-y-2.5">
                {auditLog
                  .filter((e) => e.actorType === 'user')
                  .slice(0, 4)
                  .map((e) => (
                    <li key={e.id} className="flex justify-between gap-3 text-sm">
                      <span className="text-fg-body">{e.action[0].toUpperCase() + e.action.slice(1)}</span>
                      <span className="text-xs whitespace-nowrap text-fg-subtle">{dateTime(e.at)}</span>
                    </li>
                  ))}
              </ul>
            </div>
          </div>
        )}
      </Drawer>
    </>
  );
};
