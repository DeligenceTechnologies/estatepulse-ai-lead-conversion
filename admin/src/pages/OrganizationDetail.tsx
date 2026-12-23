import {AlertTriangle, ArrowLeft, Ban, Bot, Clock, Globe, Mail, MessageSquare, Phone, PhoneCall, PlugZap, RotateCcw, ScrollText, Users} from 'lucide-react';
import {useState, type ReactNode} from 'react';
import {Link, useNavigate, useParams} from 'react-router-dom';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Avatar, Badge, Button, Card, CardHeader, CopyButton, Empty, KV, StatusPill, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, date, dateTime, money, num, pct, timeAgo} from '@/lib/format';
import {providerName, SOURCE_LABEL} from '@/lib/labels';
import {useApiGet, type OrgDetail} from '@/lib/organizations';
import {bucketLabel} from './Dashboard';
import {AccessCard, AccessModal} from './Access';
import {OrgStatus} from './Organizations';
import {ReactivateModal, SuspendedBanner, SuspendModal, SuspensionHistory, SUSPENSION_REASON, type SuspendTarget} from './Suspension';

type Tab = 'overview' | 'members' | 'integrations' | 'activity';

const TREND: Series[] = [
  {key: 'calls', label: 'AI calls', color: 'var(--s1)'},
  {key: 'texts', label: 'Texts', color: 'var(--s2)'},
];

const CONNECTION_TONE: Record<string, 'good' | 'warn' | 'bad' | 'neutral'> = {
  connected: 'good',
  reauth_required: 'warn',
  error: 'bad',
  disconnected: 'neutral',
};
const CONNECTION_LABEL: Record<string, string> = {
  connected: 'Connected',
  reauth_required: 'Needs reconnect',
  error: 'Error',
  disconnected: 'Disconnected',
};

/** "integration.sync_queued" → "Integration sync queued". */
const actionLabel = (a: string) => {
  const t = a.replace(/[._]/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export const OrganizationDetail = () => {
  const {id = ''} = useParams();
  const {data: o, error, loading, reload} = useApiGet<OrgDetail>(`/admin/organizations/${encodeURIComponent(id)}`, 'Could not load this organization.');
  const [tab, setTab] = useState<Tab>('overview');
  const [suspending, setSuspending] = useState<SuspendTarget | null>(null);
  const [reactivating, setReactivating] = useState<SuspendTarget | null>(null);
  const [givingAccess, setGivingAccess] = useState(false);

  const back = (
    <Link to="/organizations" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
      <ArrowLeft size={15} /> Organizations
    </Link>
  );

  if (error?.status === 404) {
    return (
      <>
        {back}
        <Empty icon={<Globe size={20} />} title="Organization not found" body="It may have been deleted, or the link is wrong." />
      </>
    );
  }
  if (!o || o.id !== id) {
    return (
      <>
        {back}
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-bad/30 bg-bad-soft px-4 py-2.5 text-sm text-bad-ink">
            <span className="flex items-center gap-2">
              <AlertTriangle size={15} /> {error.message}
            </span>
            <Button size="sm" onClick={() => void reload()}>
              Retry
            </Button>
          </div>
        ) : (
          <div aria-busy="true" className="space-y-4">
            <div className="h-16 w-80 animate-pulse rounded-xl bg-surface-2" />
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-[118px] animate-pulse rounded-xl bg-surface-2" />
              ))}
            </div>
            <div className="h-80 animate-pulse rounded-xl bg-surface-2" />
          </div>
        )}
      </>
    );
  }

  const suspended = o.status !== 'active';
  const activeMembers = o.members.filter((m) => m.status === 'active').length;
  const orgTarget: SuspendTarget = {
    kind: 'organization',
    id: o.id,
    name: o.name,
    members: activeMembers,
  };

  return (
    <div className={cx('transition-opacity', loading && 'opacity-60')}>
      {back}

      {suspended && <SuspendedBanner s={o.suspension} onReactivate={() => setReactivating(orgTarget)} />}

      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={o.name} square size={56} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{o.name}</h1>
            <OrgStatus status={o.status} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
            {o.owner && (
              <span className="flex items-center gap-1.5">
                <Mail size={13} /> {o.owner.email}
                <CopyButton value={o.owner.email} label="Email" />
              </span>
            )}
            {o.owner?.phone && (
              <span className="flex items-center gap-1.5">
                <Phone size={13} /> {o.owner.phone}
                <CopyButton value={o.owner.phone} label="Phone number" />
              </span>
            )}
            {o.settings.timezone && (
              <span className="flex items-center gap-1.5">
                <Globe size={13} /> {o.settings.timezone}
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <Clock size={13} /> {o.lastActiveAt ? `Active ${timeAgo(o.lastActiveAt)}` : 'Never active'}
            </span>
          </div>
        </div>
        <div className="ml-auto">
          {suspended ? (
            <Button icon={<RotateCcw size={15} />} onClick={() => setReactivating(orgTarget)}>
              Reactivate
            </Button>
          ) : (
            <Button variant="danger" icon={<Ban size={15} />} onClick={() => setSuspending(orgTarget)}>
              Suspend
            </Button>
          )}
        </div>
      </div>

      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          {value: 'overview', label: 'Overview'},
          {value: 'members', label: 'Members', count: o.members.length},
          {
            value: 'integrations',
            label: 'Integrations',
            count: o.connections.length + o.sources.length,
          },
          {value: 'activity', label: 'Activity', count: o.activity.length},
        ]}
      />

      <div className="mt-5">
        {tab === 'overview' && <Overview o={o} onAccess={() => setGivingAccess(true)} />}
        {tab === 'members' && <Members o={o} />}
        {tab === 'integrations' && <Integrations o={o} />}
        {tab === 'activity' && <ActivityTab o={o} />}
      </div>

      <AccessModal open={givingAccess} id={o.id} name={o.name} access={o.access} onClose={() => setGivingAccess(false)} onDone={() => void reload()} />
      <SuspendModal target={suspending} onClose={() => setSuspending(null)} onDone={() => void reload()} />
      <ReactivateModal target={reactivating} orgSuspended={suspended} onClose={() => setReactivating(null)} onDone={() => void reload()} />
    </div>
  );
};

/* ------------------------------------------------------------- overview */

const Overview = ({o, onAccess}: {o: OrgDetail; onAccess: () => void}) => {
  const m = o.last30d;
  const spark = (k: 'calls' | 'texts') => o.trend.map((t) => t[k]);
  const activeMembers = o.members.filter((x) => x.status === 'active').length;
  const connected = o.connections.filter((c) => c.status === 'connected').length;
  const broken = o.connections.length - connected;
  const answered = m.calls ? (m.connectedCalls / m.calls) * 100 : null;
  const delivered = m.textsSent ? ((m.textsSent - m.textsFailed) / m.textsSent) * 100 : null;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Members" value={num(activeMembers)} hint={o.members.length > activeMembers ? `${num(o.members.length - activeMembers)} suspended` : 'All active'} icon={<Users size={15} />} />
        <Stat label="AI calls · 30d" value={num(m.calls)} hint={`${num(m.connectedCalls)} connected · ${num(m.callMinutes)} min`} icon={<PhoneCall size={15} />} spark={spark('calls')} />
        <Stat
          label="Texts sent · 30d"
          value={num(m.textsSent)}
          hint={`${num(m.textsReceived)} replies${m.textsFailed ? ` · ${num(m.textsFailed)} failed` : ''}`}
          icon={<MessageSquare size={15} />}
          spark={spark('texts')}
        />
        <Stat label="Connected apps" value={num(connected)} hint={broken ? `${num(broken)} need attention` : 'All working'} icon={<PlugZap size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card>
            <CardHeader title="Activity" sub="Last 30 days" right={<Legend series={TREND} />} />
            <LineChart data={o.trend} x="at" series={TREND} xFmt={(v) => bucketLabel(v, false)} height={250} xTilt />
          </Card>

          <Card>
            <CardHeader title="Outreach" sub="Last 30 days" />
            <div className="grid gap-x-8 md:grid-cols-2">
              <div className="divide-y divide-line">
                <KV k="AI calls placed">{num(m.calls)}</KV>
                <KV k="Answered">{answered === null ? '—' : `${num(m.connectedCalls)} · ${pct(answered, 0)}`}</KV>
                <KV k="Talk time">{`${num(m.callMinutes)} min`}</KV>
              </div>
              <div className="divide-y divide-line">
                <KV k="Texts sent">{num(m.textsSent)}</KV>
                <KV k="Delivered">{delivered === null ? '—' : pct(delivered, 0)}</KV>
                <KV k="Replies received">{num(m.textsReceived)}</KV>
              </div>
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <AccessCard access={o.access} onChange={onAccess} />
          <Card>
            <CardHeader title="Account" />
            <div className="divide-y divide-line">
              <KV k="Owner">{o.owner?.name ?? o.owner?.email ?? '—'}</KV>
              {o.owner?.email && (
                <KV k="Owner email">
                  <span className="inline-flex max-w-full items-center gap-1.5">
                    <span className="truncate">{o.owner.email}</span>
                    <CopyButton value={o.owner.email} label="Email" />
                  </span>
                </KV>
              )}
              {o.owner?.phone && (
                <KV k="Owner phone">
                  <span className="inline-flex items-center gap-1.5">
                    {o.owner.phone}
                    <CopyButton value={o.owner.phone} label="Phone number" />
                  </span>
                </KV>
              )}
              <KV k="Members">{num(o.members.filter((x) => x.status === 'active').length)}</KV>
              <KV k="Joined">{date(o.createdAt)}</KV>
              <KV k="Last active">{o.lastActiveAt ? timeAgo(o.lastActiveAt) : 'Never'}</KV>
              <KV k="Time zone">{o.settings.timezone ?? '—'}</KV>
              <KV k="Calls and texts to">{o.settings.contactCountries.length ? o.settings.contactCountries.join(', ') : '—'}</KV>
              <KV k="ID">
                <CopyButton value={o.id} label="ID">
                  {o.id.slice(0, 8)}…
                </CopyButton>
              </KV>
            </div>
          </Card>

          <Card>
            <CardHeader title="Features" />
            <div className="divide-y divide-line">
              <KV k="AI texting">
                <OnOff on={o.settings.aiTexting} />
              </KV>
              <KV k="Live transfer">
                <OnOff on={o.settings.liveTransfer} />
              </KV>
              <KV k="Booking on calls">
                <OnOff on={o.settings.inCallBooking} />
              </KV>
              <KV k="Call recording">
                <OnOff on={!!o.settings.callRecording} />
              </KV>
              <KV k="Calls at once">{o.settings.maxConcurrentCalls ?? '—'}</KV>
            </div>
          </Card>

          <Card>
            <CardHeader title="Virtual Assistant" sub="This month" right={<Bot size={16} className="text-fg-subtle" />} />
            <div className="divide-y divide-line">
              <KV k="Requests">{num(o.assistant.requests)}</KV>
              <KV k="Cost">{money(o.assistant.costUsd, 2)}</KV>
            </div>
          </Card>
        </div>
      </div>
    </>
  );
};

const OnOff = ({on}: {on: boolean}) => (on ? <Badge tone="good">On</Badge> : <Badge>Off</Badge>);

/* --------------------------------------------------------------- tables */

const Table = ({head, children}: {head: {label: string; className?: string}[]; children: ReactNode}) => (
  <div className="overflow-x-auto">
    <table className="w-full text-sm">
      <thead>
        <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
          {head.map((h, i) => (
            <th key={i} className={cx('py-2.5 font-medium', i === 0 ? 'pl-4' : 'px-3', i === head.length - 1 && 'pr-4', h.className)}>
              {h.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  </div>
);

/** Each member opens their own page, where they are suspended or reactivated. */
const Members = ({o}: {o: OrgDetail}) => {
  const nav = useNavigate();
  return (
    <Card pad={false}>
      {o.members.length === 0 ? (
        <Empty icon={<Users size={18} />} title="No members" />
      ) : (
        <Table
          head={[
            {label: 'Member'},
            {label: 'Role'},
            {label: 'Status'},
            {label: 'Last sign-in', className: 'hidden md:table-cell'},
            {
              label: 'Joined',
              className: 'hidden pr-4 text-right lg:table-cell',
            },
          ]}
        >
          {o.members.map((u) => (
            <tr key={u.id} onClick={() => nav(`/users/${u.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
              <td className="max-w-72 py-2.5 pl-4">
                <div className="flex items-center gap-3">
                  <Avatar name={u.name ?? u.email} size={30} />
                  <div className="min-w-0">
                    <Link to={`/users/${u.id}`} onClick={(e) => e.stopPropagation()} className="block truncate font-medium text-fg hover:text-brand-ink hover:underline">
                      {u.name ?? '—'}
                    </Link>
                    <div className="truncate text-xs text-fg-subtle">{u.email}</div>
                  </div>
                </div>
              </td>
              <td className="px-3">
                <div className="flex flex-wrap gap-1">
                  {u.roles.length ? (
                    u.roles.map((r) => (
                      <Badge key={r} tone={u.owner && r === u.roles[0] ? 'brand' : 'neutral'}>
                        {r}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-fg-subtle">—</span>
                  )}
                </div>
              </td>
              <td className="px-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  {u.status === 'active' ? (
                    <StatusPill tone="good">Active</StatusPill>
                  ) : (
                    <span title={u.suspension ? `${SUSPENSION_REASON[u.suspension.reason]}: ${u.suspension.message}` : undefined}>
                      <StatusPill tone="bad">Suspended</StatusPill>
                    </span>
                  )}
                  {!u.verified && <Badge tone="warn">Unverified</Badge>}
                </div>
              </td>
              <td className="hidden px-3 text-fg-muted md:table-cell">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
              <td className="hidden pr-4 pl-3 text-right whitespace-nowrap text-fg-muted lg:table-cell">{date(u.createdAt)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
};

const Integrations = ({o}: {o: OrgDetail}) => (
  <div className="space-y-4">
    <Card pad={false}>
      <div className="px-5 pt-4">
        <CardHeader title="Connected apps" />
      </div>
      {o.connections.length === 0 ? (
        <Empty icon={<PlugZap size={18} />} title="No apps connected" />
      ) : (
        <Table head={[{label: 'App'}, {label: 'Status'}, {label: 'Last sync', className: 'hidden md:table-cell'}, {label: 'Connected', className: 'text-right'}]}>
          {o.connections.map((c) => (
            <tr key={c.id} className="border-t border-line/70">
              <td className="py-2.5 pl-4">
                <div className="font-medium text-fg">{providerName(c.provider)}</div>
                {c.account && <div className="text-xs text-fg-subtle">{c.account}</div>}
              </td>
              <td className="max-w-80 px-3">
                <StatusPill tone={CONNECTION_TONE[c.status] ?? 'neutral'}>{CONNECTION_LABEL[c.status] ?? c.status}</StatusPill>
                {c.lastError && c.status !== 'connected' && (
                  <div className="mt-1 truncate text-xs text-bad-ink" title={c.lastError}>
                    {c.lastError}
                  </div>
                )}
              </td>
              <td className="hidden px-3 text-fg-muted md:table-cell">{c.lastSyncedAt ? timeAgo(c.lastSyncedAt) : 'Never'}</td>
              <td className="pr-4 text-right whitespace-nowrap text-fg-muted">{date(c.createdAt)}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>

    <Card pad={false}>
      <div className="px-5 pt-4">
        <CardHeader title="Lead sources" sub="Where this organization's leads come in from" />
      </div>
      {o.sources.length === 0 ? (
        <Empty icon={<Phone size={18} />} title="No lead sources" />
      ) : (
        <Table head={[{label: 'Source'}, {label: 'Type'}, {label: 'Status', className: 'text-right'}]}>
          {o.sources.map((s) => (
            <tr key={s.id} className="border-t border-line/70">
              <td className="py-2.5 pl-4">
                <span className="font-medium text-fg">{s.name}</span>
              </td>
              <td className="px-3 text-fg-muted">{SOURCE_LABEL[s.provider] ?? s.provider}</td>
              <td className="pr-4 text-right">{s.active ? <StatusPill tone="good">On</StatusPill> : <StatusPill tone="neutral">Off</StatusPill>}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  </div>
);

const ActivityTab = ({o}: {o: OrgDetail}) => (
  <div className="space-y-4">
    <SuspensionHistory items={o.suspensionHistory} />
    <Card>
      {o.activity.length === 0 ? (
        <Empty icon={<ScrollText size={20} />} title="No activity recorded" />
      ) : (
        <>
          <div className="mb-4 flex items-center justify-between gap-2 text-[13px] text-fg-subtle">
            <span>Latest {num(o.activity.length)} events</span>
            <Link to={`/audit?orgId=${o.id}&range=all`} className="font-medium text-brand-ink hover:underline">
              Full audit log →
            </Link>
          </div>
          <ol className="relative ml-2 border-l border-line">
            {o.activity.map((e) => (
              <li key={e.id} className="mb-4 ml-5 last:mb-0">
                <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-brand-500" />
                <div className="text-sm text-fg">
                  <span className="font-medium">{e.actor ?? (e.actorType === 'ai' ? 'AI' : e.actorType === 'user' ? 'A member' : actionLabel(e.actorType))}</span>{' '}
                  <span className="text-fg-body">· {actionLabel(e.action)}</span>
                </div>
                <div className="mt-0.5 text-xs text-fg-subtle">{dateTime(e.at)}</div>
              </li>
            ))}
          </ol>
        </>
      )}
    </Card>
  </div>
);
