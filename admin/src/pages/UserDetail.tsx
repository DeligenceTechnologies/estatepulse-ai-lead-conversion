import {AlertTriangle, ArrowLeft, Ban, Building2, CalendarClock, Clock, Mail, Monitor, Phone, PhoneForwarded, ScrollText, Smartphone, Tablet, LogIn, MonitorSmartphone, UserX} from 'lucide-react';
import {useState} from 'react';
import {Link, useParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, CardHeader, CopyButton, Empty, KV, StatusPill, useConfirm, useToast} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {ApiError, apiFetch} from '@/lib/api';
import {cx, date, dateTime, num, timeAgo} from '@/lib/format';
import {useApiGet, type OrgStatus} from '@/lib/organizations';
import type {UserDetail as Detail} from '@/lib/users';
import {ReactivateModal, SuspendedBanner, SuspendModal, SuspensionHistory, type SuspendTarget} from './Suspension';

/** "user.password_reset_sent" → "Password reset sent". The entity is implied on a user's page. */
const actionLabel = (a: string) => {
  const t = a
    .replace(/^user\./, '')
    .replace(/[._]/g, ' ')
    .trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
};

const SOURCE: Record<string, string> = {web: 'Signed up on the website', calendly: 'Added from Calendly', cal: 'Added from Cal.com'};
const DEVICE_ICON = {desktop: Monitor, mobile: Smartphone, tablet: Tablet} as const;

/** A user's own status, or their organization's when that is what stops them. */
const UserStatus = ({status, orgStatus}: {status: OrgStatus; orgStatus: OrgStatus}) =>
  status !== 'active' ? (
    <StatusPill tone="bad">Suspended</StatusPill>
  ) : orgStatus !== 'active' ? (
    <span title="Their organization is suspended">
      <StatusPill tone="warn">Org suspended</StatusPill>
    </span>
  ) : (
    <StatusPill tone="good">Active</StatusPill>
  );

export const UserDetail = () => {
  const {id = ''} = useParams();
  const {data: u, error, loading, reload} = useApiGet<Detail>(`/admin/users/${encodeURIComponent(id)}`, 'Could not load this user.');
  const toast = useToast();
  const {ask, node} = useConfirm();
  const [suspending, setSuspending] = useState<SuspendTarget | null>(null);
  const [reactivating, setReactivating] = useState<SuspendTarget | null>(null);
  const [busy, setBusy] = useState<'signout' | 'reset' | null>(null);

  // Members are managed from their organization, so back goes there (or to the list while loading).
  const org = u && u.id === id ? u.organization : null;
  const back = (
    <Link to={org ? `/organizations/${org.id}` : '/organizations'} className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
      <ArrowLeft size={15} /> {org ? org.name : 'Organizations'}
    </Link>
  );

  if (error?.status === 404) {
    return (
      <>
        {back}
        <Empty icon={<UserX size={20} />} title="User not found" body="They may have been removed from their organization, or the link is wrong." />
      </>
    );
  }
  if (!u || u.id !== id) {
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

  const name = u.name ?? u.email;
  const suspended = u.status !== 'active';
  const orgSuspended = u.organization.status !== 'active';
  const target: SuspendTarget = {kind: 'member', id: u.id, name, email: u.email, orgName: u.organization.name, onlyOwner: u.onlyOwner};

  const run = async (kind: 'signout' | 'reset') => {
    setBusy(kind);
    try {
      if (kind === 'signout') {
        const r = await apiFetch<{ended: number}>(`/admin/users/${u.id}/sign-out`, {method: 'POST'});
        toast(r.ended ? `Signed out of ${r.ended === 1 ? '1 device' : `${r.ended} devices`}` : 'They were not signed in anywhere');
      } else {
        const r = await apiFetch<{sentTo: string}>(`/admin/users/${u.id}/password-reset`, {method: 'POST'});
        toast(`Reset link sent to ${r.sentTo}`);
      }
      void reload();
    } catch (err) {
      toast(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.', 'bad');
    } finally {
      setBusy(null);
    }
  };

  const w = u.work;

  return (
    <div className={cx('transition-opacity', loading && 'opacity-60')}>
      {node}
      {back}

      {suspended && <SuspendedBanner member s={u.suspension} onReactivate={() => setReactivating(target)} />}
      {!suspended && orgSuspended && (
        <div role="status" className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warn/30 bg-warn-soft px-4 py-3 text-sm text-warn-ink">
          <span className="flex items-center gap-2">
            <Ban size={16} /> {u.organization.name} is suspended, so {u.name ?? 'this user'} cannot sign in.
          </span>
          <Link to={`/organizations/${u.organization.id}`} className="text-[13px] font-medium hover:underline">
            Open organization
          </Link>
        </div>
      )}

      <div className="mb-6 flex flex-wrap items-center gap-4">
        <Avatar name={name} size={56} />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-fg">{u.name ?? u.email}</h1>
            <UserStatus status={u.status} orgStatus={u.organization.status} />
            {u.owner && <Badge tone="brand">Owner</Badge>}
            {!u.verified && <Badge tone="warn">Email not verified</Badge>}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-fg-muted">
            <span className="flex items-center gap-1.5">
              <Mail size={13} /> {u.email}
              <CopyButton value={u.email} label="Email" />
            </span>
            {u.phone && (
              <span className="flex items-center gap-1.5">
                <Phone size={13} /> {u.phone}
                <CopyButton value={u.phone} label="Phone number" />
              </span>
            )}
            <Link to={`/organizations/${u.organization.id}`} className="flex items-center gap-1.5 hover:text-fg hover:underline">
              <Building2 size={13} /> {u.organization.name}
            </Link>
            <span className="flex items-center gap-1.5">
              <Clock size={13} /> {u.lastActiveAt ? `Active ${timeAgo(u.lastActiveAt)}` : 'Never signed in'}
            </span>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap gap-2">
          <Button
            loading={busy === 'reset'}
            disabled={suspended || orgSuspended || busy !== null}
            title={suspended || orgSuspended ? 'Reactivate the account first' : undefined}
            onClick={() =>
              ask({
                title: 'Send a password reset link?',
                body: (
                  <>
                    <strong className="text-fg">{u.email}</strong> gets the same link "Forgot password" sends. It works once, for 30 minutes. Their current password keeps working until they use it.
                  </>
                ),
                cta: 'Send Link',
                run: () => void run('reset'),
              })
            }
          >
            Send Reset Link
          </Button>
          <Button
            loading={busy === 'signout'}
            disabled={busy !== null || u.sessions.length === 0}
            title={u.sessions.length === 0 ? 'Not signed in anywhere' : undefined}
            onClick={() =>
              ask({
                title: `Sign ${name} out everywhere?`,
                body: `Every device they use (${u.sessions.length}) is signed out. They can sign straight back in with their password.`,
                cta: 'Sign Out Everywhere',
                danger: true,
                run: () => void run('signout'),
              })
            }
          >
            Sign Out Everywhere
          </Button>
          {suspended ? (
            <Button variant="primary" onClick={() => setReactivating(target)}>
              Reactivate
            </Button>
          ) : (
            <Button variant="danger" onClick={() => setSuspending(target)}>
              Suspend
            </Button>
          )}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Last sign-in" value={u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'} hint={`Joined ${date(u.createdAt)}`} icon={<LogIn size={15} />} />
        <Stat
          label="Signed-in devices"
          value={num(u.sessions.length)}
          hint={u.sessions.length ? `Last seen ${timeAgo(u.sessions[0].lastSeenAt)}` : 'Not signed in anywhere'}
          icon={<MonitorSmartphone size={15} />}
        />
        <Stat
          label="Live transfers · 30d"
          value={num(w.transfersTaken30d)}
          hint={u.acceptsLiveTransfers ? `${num(w.transfersOffered30d)} offered` : 'Not taking transfers'}
          icon={<PhoneForwarded size={15} />}
        />
        <Stat label="Upcoming meetings" value={num(w.meetingsUpcoming)} hint={`${num(w.texts30d)} texts sent in 30d`} icon={<CalendarClock size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <div className="space-y-4 xl:col-span-2">
          <Card pad={false}>
            <div className="px-5 pt-4">
              <CardHeader title="Signed-in devices" sub={u.sessions.length ? `${u.sessions.length} active` : undefined} />
            </div>
            {u.sessions.length === 0 ? (
              <Empty icon={<Monitor size={18} />} title="Not signed in anywhere" />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                      <th className="py-2.5 pl-4 font-medium">Device</th>
                      <th className="px-3 font-medium">Last seen</th>
                      <th className="hidden pr-4 text-right font-medium sm:table-cell">Signed in</th>
                    </tr>
                  </thead>
                  <tbody>
                    {u.sessions.map((s) => {
                      const Icon = DEVICE_ICON[s.device];
                      return (
                        <tr key={s.id} className="border-t border-line/70">
                          <td className="py-2.5 pl-4">
                            <div className="flex items-center gap-2.5">
                              <Icon size={16} className="text-fg-subtle" />
                              <div>
                                <div className="text-fg">
                                  {s.browser} on {s.os}
                                </div>
                                {s.keepSignedIn && <div className="text-xs text-fg-subtle">Kept signed in</div>}
                              </div>
                            </div>
                          </td>
                          <td className="px-3 whitespace-nowrap text-fg-muted" title={dateTime(s.lastSeenAt)}>
                            {timeAgo(s.lastSeenAt)}
                          </td>
                          <td className="hidden pr-4 text-right whitespace-nowrap text-fg-muted sm:table-cell">{date(s.createdAt)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader
              title="Activity"
              sub="What they did, and what was done to their account"
              right={
                <Link to={`/audit?userId=${u.id}&range=all`} className="text-[13px] font-medium text-brand-ink hover:underline">
                  Full audit log →
                </Link>
              }
            />
            {u.activity.length === 0 ? (
              <Empty icon={<ScrollText size={20} />} title="No activity recorded" />
            ) : (
              <ol className="relative ml-2 border-l border-line">
                {u.activity.map((e) => (
                  <li key={e.id} className="mb-4 ml-5 last:mb-0">
                    <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-brand-500" />
                    <div className="text-sm text-fg">
                      <span className="font-medium">{e.bySelf ? 'They' : (e.actor ?? (e.actorType === 'ai' ? 'AI' : 'System'))}</span> <span className="text-fg-body">· {actionLabel(e.action)}</span>
                    </div>
                    <div className="mt-0.5 text-xs text-fg-subtle">{dateTime(e.at)}</div>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Account" />
            <div className="divide-y divide-line">
              <KV k="Organization">
                <Link to={`/organizations/${u.organization.id}`} className="text-brand-ink hover:underline">
                  {u.organization.name}
                </Link>
              </KV>
              <KV k="Roles">
                <div className="flex flex-wrap justify-end gap-1">{u.roles.length ? u.roles.map((r) => <Badge key={r}>{r}</Badge>) : '—'}</div>
              </KV>
              <KV k="Email">
                <span className="inline-flex max-w-full items-center gap-1.5">
                  <span className="truncate">{u.email}</span>
                  <CopyButton value={u.email} label="Email" />
                </span>
              </KV>
              <KV k="Phone">
                {u.phone ? (
                  <span className="inline-flex items-center gap-1.5">
                    {u.phone}
                    <CopyButton value={u.phone} label="Phone number" />
                  </span>
                ) : (
                  '—'
                )}
              </KV>
              <KV k="Time zone">{u.timezone}</KV>
              <KV k="Email verified">{u.emailVerifiedAt ? date(u.emailVerifiedAt) : <span className="text-warn-ink">Not yet</span>}</KV>
              <KV k="Last sign-in">{u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</KV>
              <KV k="Password changed">{u.passwordChangedAt ? date(u.passwordChangedAt) : 'Never'}</KV>
              <KV k="Joined">{date(u.createdAt)}</KV>
              <KV k="How they joined">{SOURCE[u.source] ?? u.source}</KV>
              <KV k="Live transfers">{u.acceptsLiveTransfers ? <Badge tone="good">On</Badge> : <Badge>Off</Badge>}</KV>
              <KV k="Service areas">{u.serviceAreas.length ? u.serviceAreas.join(', ') : 'Everywhere'}</KV>
              <KV k="ID">
                <CopyButton value={u.id} label="ID">
                  {u.id.slice(0, 8)}…
                </CopyButton>
              </KV>
            </div>
          </Card>

          <SuspensionHistory items={u.suspensionHistory} />

          {u.onlyOwner && (
            <div className="rounded-xl border border-line bg-surface-2 px-4 py-3 text-[13px] text-fg-muted">
              <StatusPill tone="info">Only owner</StatusPill>
              <p className="mt-2">They are the only active owner of {u.organization.name}. Suspending them leaves nobody who can manage its settings and members.</p>
            </div>
          )}
        </div>
      </div>

      <SuspendModal target={suspending} onClose={() => setSuspending(null)} onDone={() => void reload()} />
      <ReactivateModal target={reactivating} orgSuspended={orgSuspended} onClose={() => setReactivating(null)} onDone={() => void reload()} />
    </div>
  );
};
