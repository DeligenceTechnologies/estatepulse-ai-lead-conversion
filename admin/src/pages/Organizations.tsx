import {Ban, Building2, Download, ExternalLink, Gift, LogIn, MoreHorizontal, Plus, Search} from 'lucide-react';
import {useMemo, useState} from 'react';
import {useNavigate} from 'react-router-dom';
import {Avatar, Button, Card, IconButton, Input, Menu, Modal, PageHeader, Progress, Select, Tabs, useConfirm, useToast} from '@/components/ui';
import {DataTable, type Column} from '@/components/ui/DataTable';
import {organizations as SEED, PLAN_ORDER, PLANS, type Organization, type OrgStatus, type Plan} from '@/data/seed';
import {ago, compact, downloadCsv, money, num} from '@/lib/format';
import {FilterBar, OrgStatusPill, PlanBadge, Score} from './shared';

export const Organizations = () => {
  const nav = useNavigate();
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [orgs, setOrgs] = useState(SEED);
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<'all' | OrgStatus>('all');
  const [plan, setPlan] = useState<'all' | Plan>('all');
  const [creating, setCreating] = useState(false);

  const rows = useMemo(
    () =>
      orgs.filter(
        (o) =>
          (tab === 'all' || o.status === tab) &&
          (plan === 'all' || o.plan === plan) &&
          (!q || `${o.name} ${o.owner} ${o.ownerEmail} ${o.market}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [orgs, q, tab, plan],
  );

  const setStatus = (ids: string[], status: OrgStatus) => setOrgs((os) => os.map((o) => (ids.includes(o.id) ? {...o, status, mrr: status === 'suspended' ? 0 : o.mrr} : o)));

  const actions = (o: Organization) => (
    <Menu
      trigger={(t) => (
        <IconButton label="Actions" onClick={(e) => (e.stopPropagation(), t())}>
          <MoreHorizontal size={17} />
        </IconButton>
      )}
      items={[
        {label: 'Open details', icon: <ExternalLink size={15} />, onClick: () => nav(`/organizations/${o.id}`)},
        {label: 'Sign in as owner', icon: <LogIn size={15} />, onClick: () => toast(`Impersonation session opened for ${o.owner} (logged)`, 'info')},
        {label: 'Extend trial 7 days', icon: <Gift size={15} />, onClick: () => toast(`Trial extended for ${o.name}`)},
        'sep',
        {
          label: o.status === 'suspended' ? 'Reactivate' : 'Suspend',
          icon: <Ban size={15} />,
          danger: o.status !== 'suspended',
          onClick: () =>
            o.status === 'suspended'
              ? (setStatus([o.id], 'active'), toast(`${o.name} reactivated`))
              : ask({
                  title: `Suspend ${o.name}?`,
                  body: 'All members are signed out, follow-ups and SMS stop, and lead imports pause. Billing is not cancelled. You can reactivate at any time.',
                  cta: 'Suspend organization',
                  danger: true,
                  run: () => (setStatus([o.id], 'suspended'), toast(`${o.name} suspended`, 'bad')),
                }),
        },
      ]}
    />
  );

  const columns: Column<Organization>[] = [
    {
      key: 'name',
      header: 'Organization',
      sort: (o) => o.name,
      render: (o) => (
        <div className="flex items-center gap-3">
          <Avatar name={o.name} square size={34} />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{o.name}</div>
            <div className="truncate text-xs text-fg-subtle">
              {o.owner} · {o.market}
            </div>
          </div>
        </div>
      ),
    },
    {key: 'plan', header: 'Plan', sort: (o) => PLAN_ORDER.indexOf(o.plan), render: (o) => <PlanBadge plan={o.plan} />},
    {key: 'status', header: 'Status', sort: (o) => o.status, render: (o) => <OrgStatusPill status={o.status} />},
    {key: 'mrr', header: 'MRR', align: 'right', sort: (o) => o.mrr, render: (o) => (o.mrr ? <span className="text-fg">{money(o.mrr)}</span> : <span className="text-fg-subtle">—</span>)},
    {
      key: 'seats',
      header: 'Seats',
      hideBelow: 'lg',
      sort: (o) => o.seats / o.seatLimit,
      render: (o) => (
        <div className="w-20">
          <div className="mb-1 text-xs text-fg tnum">
            {o.seats}/{o.seatLimit}
          </div>
          <Progress value={o.seats} max={o.seatLimit} />
        </div>
      ),
    },
    {key: 'leads', header: 'Leads', align: 'right', hideBelow: 'md', sort: (o) => o.leads, render: (o) => <span title={`${num(o.leadsThisMonth)} this month`}>{compact(o.leads)}</span>},
    {key: 'health', header: 'Health', hideBelow: 'xl', sort: (o) => o.health, render: (o) => <Score value={o.health} />},
    {key: 'active', header: 'Last active', hideBelow: 'xl', sort: (o) => o.lastActiveAt, render: (o) => <span className="text-fg-muted">{ago(o.lastActiveAt)}</span>},
    {key: 'x', header: '', render: actions, className: 'w-10'},
  ];

  const count = (s: OrgStatus) => orgs.filter((o) => o.status === s).length;

  return (
    <>
      {node}
      <PageHeader
        title="Organizations"
        sub={`${orgs.length} brokerages · ${money(orgs.reduce((n, o) => n + o.mrr, 0))} MRR`}
        actions={
          <>
            <Button icon={<Download size={15} />} onClick={() => downloadCsv('organizations.csv', rows as unknown as Record<string, unknown>[])}>
              Export CSV
            </Button>
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setCreating(true)}>
              New organization
            </Button>
          </>
        }
      />
      <Card pad={false}>
        <div className="px-3">
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              {value: 'all', label: 'All', count: orgs.length},
              {value: 'active', label: 'Active', count: count('active')},
              {value: 'trialing', label: 'Trial', count: count('trialing')},
              {value: 'past_due', label: 'Past due', count: count('past_due')},
              {value: 'suspended', label: 'Suspended', count: count('suspended')},
              {value: 'canceled', label: 'Canceled', count: count('canceled')},
            ]}
          />
        </div>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search name, owner, market…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
          <Select label="Plan" value={plan} onChange={setPlan} options={[{value: 'all', label: 'All plans'}, ...PLAN_ORDER.map((p) => ({value: p, label: PLANS[p].name}))]} />
        </FilterBar>
        <DataTable
          rows={rows}
          columns={columns}
          onRowClick={(o) => nav(`/organizations/${o.id}`)}
          selectable
          initialSort={{key: 'mrr', dir: 'desc'}}
          bulkActions={(ids, clear) => (
            <>
              <Button size="sm" onClick={() => (downloadCsv('selected-organizations.csv', orgs.filter((o) => ids.includes(o.id)) as unknown as Record<string, unknown>[]), clear())}>
                Export
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() =>
                  ask({
                    title: `Suspend ${ids.length} organizations?`,
                    body: 'Members are signed out and all outreach stops until you reactivate them.',
                    cta: 'Suspend all',
                    danger: true,
                    run: () => (setStatus(ids, 'suspended'), clear(), toast(`${ids.length} organizations suspended`, 'bad')),
                  })
                }
              >
                Suspend
              </Button>
            </>
          )}
        />
      </Card>
      <NewOrgModal
        open={creating}
        onClose={() => setCreating(false)}
        onCreate={(o) => {
          setOrgs((os) => [o, ...os]);
          toast(`${o.name} created — invite sent to ${o.ownerEmail}`);
        }}
      />
    </>
  );
};

const NewOrgModal = ({open, onClose, onCreate}: {open: boolean; onClose: () => void; onCreate: (o: Organization) => void}) => {
  const [name, setName] = useState('');
  const [owner, setOwner] = useState('');
  const [email, setEmail] = useState('');
  const [plan, setPlan] = useState<Plan>('STARTER');
  const valid = name.trim().length > 1 && owner.trim().length > 1 && /\S+@\S+\.\S+/.test(email);
  const submit = () => {
    const now = new Date('2026-12-10T10:30:00Z').toISOString();
    onCreate({
      id: `org_new${Date.now().toString(36)}`,
      name: name.trim(),
      domain: email.split('@')[1],
      market: '—',
      owner: owner.trim(),
      ownerEmail: email.trim(),
      plan,
      interval: 'MONTHLY',
      status: 'trialing',
      mrr: 0,
      seats: 1,
      seatLimit: PLANS[plan].seats,
      leads: 0,
      leadsThisMonth: 0,
      conversion: 0,
      aiCreditsUsed: 0,
      aiCreditsLimit: PLANS[plan].aiCredits,
      smsThisMonth: 0,
      callsThisMonth: 0,
      integrations: [],
      health: 70,
      createdAt: now,
      lastActiveAt: now,
      renewsAt: now,
      trialEndsAt: new Date(Date.parse(now) + 14 * 86_400_000).toISOString(),
    });
    setName('');
    setOwner('');
    setEmail('');
    onClose();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="New organization"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} onClick={submit} icon={<Building2 size={15} />}>
            Create and invite
          </Button>
        </>
      }
    >
      <div className="space-y-3.5">
        <Field label="Brokerage name">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Harbor Point Realty" autoFocus />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Owner name">
            <Input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="Sarah Johnson" />
          </Field>
          <Field label="Plan">
            <Select label="Plan" value={plan} onChange={setPlan} options={PLAN_ORDER.map((p) => ({value: p, label: PLANS[p].name}))} />
          </Field>
        </div>
        <Field label="Owner email">
          <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="sarah@harborpoint.com" />
        </Field>
        <p className="text-xs text-fg-subtle">Starts a 14-day trial. The owner gets an email invite to set a password.</p>
      </div>
    </Modal>
  );
};

export const Field = ({label, children}: {label: string; children: React.ReactNode}) => (
  <div>
    <div className="mb-1.5 text-[13px] font-medium text-fg-body">{label}</div>
    {children}
  </div>
);
