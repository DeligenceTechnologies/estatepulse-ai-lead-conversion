import {ArrowLeft, Ban, Gift, Globe, LogIn, Mail, MapPin, PlugZap, RefreshCw, Send, StickyNote} from 'lucide-react';
import {useMemo, useState} from 'react';
import {Link, useParams} from 'react-router-dom';
import {LineChart} from '@/components/charts';
import {Avatar, Badge, Button, Card, CardHeader, Empty, KV, Modal, Progress, Select, Tabs, useConfirm, useToast} from '@/components/ui';
import {DataTable} from '@/components/ui/DataTable';
import {auditLog, days30, invoices, leads, orgById, PLAN_ORDER, PLANS, users, type Plan} from '@/data/seed';
import {ago, compact, date, dateTime, inDays, money, num, shortDate} from '@/lib/format';
import {InvoicePill, LeadStatusBadge, OrgStatusPill, PlanBadge, Score, TempBadge, UserStatusPill} from './shared';

type Tab = 'overview' | 'members' | 'leads' | 'billing' | 'activity' | 'notes';

export const OrganizationDetail = () => {
  const {id} = useParams();
  const seed = orgById(id ?? '');
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [tab, setTab] = useState<Tab>('overview');
  const [org, setOrg] = useState(seed);
  const [planOpen, setPlanOpen] = useState(false);
  const [notes, setNotes] = useState([
    {by: 'Sunny Arora', at: '2026-12-02T09:12:00Z', body: 'Asked about Follow Up Boss two-way sync on onboarding call — interested in Business if it ships.'},
    {by: 'Rohit Yadav', at: '2026-11-18T14:40:00Z', body: 'Moved their Google Sheet to the new import mapper; no data loss.'},
  ]);
  const [draft, setDraft] = useState('');

  const members = useMemo(() => users.filter((u) => u.orgId === id), [id]);
  const orgLeads = useMemo(() => leads.filter((l) => l.orgId === id), [id]);
  const orgInvoices = useMemo(() => invoices.filter((i) => i.orgId === id), [id]);
  const events = useMemo(() => auditLog.filter((e) => e.target === seed?.name), [seed]);
  const daily = useMemo(() => {
    const base = Math.max(2, (seed?.leadsThisMonth ?? 30) / 30);
    return days30.map((d, i) => ({date: d, leads: Math.round(base * (0.6 + ((i * 7919) % 13) / 15)), replies: Math.round(base * 0.35 * (0.5 + ((i * 104729) % 11) / 12))}));
  }, [seed]);

  if (!org) return <Empty icon={<Globe size={20} />} title="Organization not found" body="It may have been deleted. Go back to the list and try again." />;

  const usage = [
    {label: 'Seats', used: org.seats, max: org.seatLimit, fmt: num},
    {label: 'Leads stored', used: org.leads, max: PLANS[org.plan].leads, fmt: compact},
    {label: 'AI credits this month', used: org.aiCreditsUsed, max: org.aiCreditsLimit, fmt: compact},
  ];

  return (
    <>
      {node}
      <Link to="/organizations" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
        <ArrowLeft size={15} /> Organizations
      </Link>

      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-center gap-4">
          <Avatar name={org.name} square size={56} />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-fg">{org.name}</h1>
              <PlanBadge plan={org.plan} />
              <OrgStatusPill status={org.status} />
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
              <span className="flex items-center gap-1.5">
                <MapPin size={13} /> {org.market}
              </span>
              <span className="flex items-center gap-1.5">
                <Globe size={13} /> {org.domain}
              </span>
              <span className="flex items-center gap-1.5">
                <Mail size={13} /> {org.ownerEmail}
              </span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button icon={<LogIn size={15} />} onClick={() => toast(`Signed in as ${org.owner} — session is logged`, 'info')}>
            Sign in as owner
          </Button>
          <Button icon={<RefreshCw size={15} />} onClick={() => setPlanOpen(true)}>
            Change plan
          </Button>
          {org.status === 'trialing' && (
            <Button icon={<Gift size={15} />} onClick={() => (setOrg({...org, trialEndsAt: new Date(Date.parse(org.trialEndsAt!) + 7 * 86_400_000).toISOString()}), toast('Trial extended by 7 days'))}>
              Extend trial
            </Button>
          )}
          <Button
            variant={org.status === 'suspended' ? 'primary' : 'danger'}
            icon={<Ban size={15} />}
            onClick={() =>
              org.status === 'suspended'
                ? (setOrg({...org, status: 'active'}), toast('Organization reactivated'))
                : ask({
                    title: `Suspend ${org.name}?`,
                    body: 'Members are signed out, follow-ups and SMS stop, and imports pause. Billing is not cancelled.',
                    cta: 'Suspend',
                    danger: true,
                    run: () => (setOrg({...org, status: 'suspended'}), toast('Organization suspended', 'bad')),
                  })
            }
          >
            {org.status === 'suspended' ? 'Reactivate' : 'Suspend'}
          </Button>
        </div>
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          {value: 'overview', label: 'Overview'},
          {value: 'members', label: 'Members', count: members.length},
          {value: 'leads', label: 'Leads', count: orgLeads.length},
          {value: 'billing', label: 'Billing', count: orgInvoices.length},
          {value: 'activity', label: 'Activity', count: events.length},
          {value: 'notes', label: 'Internal notes', count: notes.length},
        ]}
      />

      <div className="mt-5">
        {tab === 'overview' && (
          <div className="grid gap-4 xl:grid-cols-3">
            <div className="space-y-4 xl:col-span-2">
              <div className="grid gap-4 sm:grid-cols-4">
                {[
                  ['MRR', org.mrr ? money(org.mrr) : '—'],
                  ['Leads this month', num(org.leadsThisMonth)],
                  ['SMS this month', num(org.smsThisMonth)],
                  ['Conversion', `${org.conversion}%`],
                ].map(([k, v]) => (
                  <Card key={k} className="!p-4">
                    <div className="text-xs text-fg-subtle">{k}</div>
                    <div className="mt-1 text-xl font-bold text-fg">{v}</div>
                  </Card>
                ))}
              </div>
              <Card>
                <CardHeader title="Lead activity" sub="New leads and replies, last 30 days" />
                <LineChart
                  data={daily}
                  x="date"
                  series={[
                    {key: 'leads', label: 'New leads', color: 'var(--s1)'},
                    {key: 'replies', label: 'Replies', color: 'var(--s3)'},
                  ]}
                  xFmt={shortDate}
                  height={220}
                />
                <div className="mt-2 flex gap-4 text-[13px] text-fg-muted">
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-[3px] bg-[var(--s1)]" /> New leads
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="size-2.5 rounded-[3px] bg-[var(--s3)]" /> Replies
                  </span>
                </div>
              </Card>
              <Card>
                <CardHeader title="Plan usage" sub={`${PLANS[org.plan].name} plan limits`} />
                <div className="space-y-4">
                  {usage.map((u) => (
                    <div key={u.label}>
                      <div className="mb-1.5 flex justify-between text-[13px]">
                        <span className="text-fg-body">{u.label}</span>
                        <span className="text-fg tnum">
                          {u.fmt(u.used)} <span className="text-fg-subtle">/ {u.fmt(u.max)}</span>
                        </span>
                      </div>
                      <Progress value={u.used} max={u.max} />
                    </div>
                  ))}
                </div>
              </Card>
            </div>
            <div className="space-y-4">
              <Card>
                <CardHeader title="Account" />
                <div className="divide-y divide-line">
                  <KV k="Owner">{org.owner}</KV>
                  <KV k="Organization ID">
                    <code className="text-xs">{org.id}</code>
                  </KV>
                  <KV k="Billing">{org.interval === 'YEARLY' ? 'Yearly' : 'Monthly'}</KV>
                  <KV k={org.status === 'trialing' ? 'Trial ends' : 'Renews'}>{org.status === 'trialing' ? `${date(org.trialEndsAt!)} (${inDays(org.trialEndsAt!)}d)` : date(org.renewsAt)}</KV>
                  <KV k="Customer since">{date(org.createdAt)}</KV>
                  <KV k="Last active">{ago(org.lastActiveAt)}</KV>
                  <KV k="Health score">
                    <Score value={org.health} />
                  </KV>
                </div>
              </Card>
              <Card>
                <CardHeader title="Connected integrations" sub={`${org.integrations.length} connected`} />
                {org.integrations.length === 0 ? (
                  <p className="text-sm text-fg-subtle">No integrations connected yet.</p>
                ) : (
                  <ul className="space-y-2">
                    {org.integrations.map((i) => (
                      <li key={i} className="flex items-center justify-between rounded-lg border border-line px-3 py-2 text-sm">
                        <span className="flex items-center gap-2 text-fg">
                          <PlugZap size={14} className="text-fg-subtle" />
                          {i}
                        </span>
                        <Badge tone="good" dot>
                          Connected
                        </Badge>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === 'members' && (
          <Card pad={false}>
            <DataTable
              rows={members}
              columns={[
                {
                  key: 'name',
                  header: 'Member',
                  sort: (u) => u.name,
                  render: (u) => (
                    <div className="flex items-center gap-3">
                      <Avatar name={u.name} size={30} />
                      <div>
                        <div className="font-medium text-fg">{u.name}</div>
                        <div className="text-xs text-fg-subtle">{u.email}</div>
                      </div>
                    </div>
                  ),
                },
                {key: 'role', header: 'Role', sort: (u) => u.role, render: (u) => <Badge tone={u.role === 'Owner' ? 'brand' : 'neutral'}>{u.role}</Badge>},
                {key: 'status', header: 'Status', render: (u) => <UserStatusPill status={u.status} />},
                {key: '2fa', header: '2FA', hideBelow: 'md', render: (u) => (u.twoFactor ? <Badge tone="good">On</Badge> : <Badge>Off</Badge>)},
                {key: 'leads', header: 'Leads', align: 'right', sort: (u) => u.leadsAssigned, render: (u) => num(u.leadsAssigned)},
                {key: 'last', header: 'Last active', hideBelow: 'md', sort: (u) => u.lastActiveAt, render: (u) => <span className="text-fg-muted">{u.lastActiveAt ? ago(u.lastActiveAt) : 'Never'}</span>},
              ]}
            />
          </Card>
        )}

        {tab === 'leads' && (
          <Card pad={false}>
            <DataTable
              rows={orgLeads}
              emptyTitle="No sample leads for this organization"
              columns={[
                {key: 'name', header: 'Lead', sort: (l) => l.name, render: (l) => <div><div className="font-medium text-fg">{l.name}</div><div className="text-xs text-fg-subtle">{l.intent}</div></div>},
                {key: 'status', header: 'Status', render: (l) => <LeadStatusBadge status={l.status} />},
                {key: 'temp', header: 'Temperature', render: (l) => <TempBadge t={l.temperature} />},
                {key: 'source', header: 'Source', hideBelow: 'md', render: (l) => <span className="text-fg-muted">{l.source}</span>},
                {key: 'agent', header: 'Agent', hideBelow: 'lg', render: (l) => l.agent},
                {key: 'created', header: 'Created', sort: (l) => l.createdAt, render: (l) => <span className="text-fg-muted">{ago(l.createdAt)}</span>},
              ]}
            />
          </Card>
        )}

        {tab === 'billing' && (
          <Card pad={false}>
            <DataTable
              rows={orgInvoices}
              emptyTitle="No invoices yet"
              emptyBody="Invoices appear after the first paid billing period."
              columns={[
                {key: 'n', header: 'Invoice', render: (i) => <span className="font-medium text-fg">{i.number}</span>},
                {key: 'date', header: 'Issued', sort: (i) => i.issuedAt, render: (i) => date(i.issuedAt)},
                {key: 'plan', header: 'Plan', render: (i) => <PlanBadge plan={i.plan} />},
                {key: 'method', header: 'Payment method', hideBelow: 'md', render: (i) => <span className="text-fg-muted">{i.method}</span>},
                {key: 'status', header: 'Status', render: (i) => <InvoicePill status={i.status} />},
                {key: 'amt', header: 'Amount', align: 'right', sort: (i) => i.amount, render: (i) => money(i.amount)},
              ]}
            />
          </Card>
        )}

        {tab === 'activity' && (
          <Card>
            {events.length === 0 ? (
              <Empty icon={<StickyNote size={20} />} title="No recent activity" />
            ) : (
              <ol className="relative ml-2 border-l border-line">
                {events.map((e) => (
                  <li key={e.id} className="mb-5 ml-5 last:mb-0">
                    <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-brand-500" />
                    <div className="text-sm text-fg">
                      <span className="font-medium">{e.actor}</span> <span className="text-fg-body">{e.action}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-fg-subtle">
                      {dateTime(e.at)} · {e.ip}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        )}

        {tab === 'notes' && (
          <div className="grid gap-4 lg:grid-cols-3">
            <Card className="lg:col-span-2">
              <CardHeader title="Internal notes" sub="Only RealtyVA staff can see these." />
              <ul className="space-y-3">
                {notes.map((n, i) => (
                  <li key={i} className="rounded-lg border border-line bg-surface-2 p-3.5">
                    <div className="mb-1.5 flex items-center gap-2 text-xs text-fg-subtle">
                      <Avatar name={n.by} size={20} />
                      <span className="font-medium text-fg-body">{n.by}</span>· {ago(n.at)}
                    </div>
                    <p className="text-sm text-fg-body">{n.body}</p>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title="Add a note" />
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={5}
                placeholder="What should the team know about this account?"
                className="w-full resize-none rounded-lg border border-line bg-surface-2 p-3 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-brand-500"
              />
              <Button
                variant="primary"
                className="mt-3 w-full"
                icon={<Send size={14} />}
                disabled={!draft.trim()}
                onClick={() => {
                  setNotes([{by: 'Rohit Yadav', at: '2026-12-10T10:30:00Z', body: draft.trim()}, ...notes]);
                  setDraft('');
                  toast('Note added');
                }}
              >
                Save note
              </Button>
            </Card>
          </div>
        )}
      </div>

      <ChangePlan
        open={planOpen}
        current={org.plan}
        onClose={() => setPlanOpen(false)}
        onSave={(p) => {
          setOrg({...org, plan: p, seatLimit: PLANS[p].seats, aiCreditsLimit: PLANS[p].aiCredits, mrr: org.status === 'active' || org.status === 'past_due' ? PLANS[p].monthly : 0});
          toast(`Plan changed to ${PLANS[p].name} — prorated on next invoice`);
        }}
      />
    </>
  );
};

const ChangePlan = ({open, current, onClose, onSave}: {open: boolean; current: Plan; onClose: () => void; onSave: (p: Plan) => void}) => {
  const [p, setP] = useState<Plan>(current);
  const diff = PLANS[p].monthly - PLANS[current].monthly;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Change plan"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={p === current} onClick={() => (onSave(p), onClose())}>
            Apply change
          </Button>
        </>
      }
    >
      <Select label="Plan" value={p} onChange={setP} options={PLAN_ORDER.map((x) => ({value: x, label: `${PLANS[x].name} — ${money(PLANS[x].monthly)}/mo`}))} className="w-full" />
      <div className="mt-4 space-y-1 rounded-lg bg-surface-2 p-3 text-[13px]">
        <KV k="Seats">{PLANS[p].seats}</KV>
        <KV k="Leads">{compact(PLANS[p].leads)}</KV>
        <KV k="AI credits / month">{compact(PLANS[p].aiCredits)}</KV>
        <KV k="Change in MRR">
          <span className={diff >= 0 ? 'text-good-ink' : 'text-bad-ink'}>
            {diff >= 0 ? '+' : '−'}
            {money(Math.abs(diff))}
          </span>
        </KV>
      </div>
    </Modal>
  );
};
