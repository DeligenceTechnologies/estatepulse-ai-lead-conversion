import {Activity, AlertTriangle, Search, UserPlus, Users as UsersIcon, Wifi, X} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {Link, useNavigate, useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Card, Empty, IconButton, Input, PageHeader, Select, StatusPill, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, date, num, timeAgo} from '@/lib/format';
import {useApiGet, type OrgStatus} from '@/lib/organizations';
import type {UserListPage, UserRoleFilter, UserSort, UserStatusTab} from '@/lib/users';
import {Pager} from './DemoCalls';

const SORTS: {value: UserSort; label: string}[] = [
  {value: 'newest', label: 'Newest'},
  {value: 'active', label: 'Recently active'},
  {value: 'leads', label: 'Most open leads'},
  {value: 'name', label: 'Name A–Z'},
  {value: 'oldest', label: 'Oldest'},
];
const ROLES: {value: UserRoleFilter; label: string}[] = [
  {value: 'all', label: 'All roles'},
  {value: 'owner', label: 'Owners'},
  {value: 'member', label: 'Members'},
];
const SIZES = ['10', '25', '50', '100'] as const;
const TABS: UserStatusTab[] = ['all', 'active', 'suspended', 'never_signed_in', 'unverified'];
const DEFAULTS: Record<string, string> = {status: 'all', role: 'all', sort: 'newest', size: '25', page: '1'};

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);

/** A user's own status, or their organization's when that is what stops them. */
export const UserStatus = ({status, orgStatus}: {status: OrgStatus; orgStatus: OrgStatus}) =>
  status !== 'active' ? (
    <StatusPill tone="bad">Suspended</StatusPill>
  ) : orgStatus !== 'active' ? (
    <span title="Their organization is suspended">
      <StatusPill tone="warn">Org suspended</StatusPill>
    </span>
  ) : (
    <StatusPill tone="good">Active</StatusPill>
  );

/** Every customer login across all organizations, a page at a time. Filters live in the URL. */
export const Users = () => {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = pick(params.get('status'), TABS, 'all');
  const role = pick(
    params.get('role'),
    ROLES.map((r) => r.value),
    'all',
  );
  const sort = pick(
    params.get('sort'),
    SORTS.map((s) => s.value),
    'newest',
  );
  const size = pick(params.get('size'), SIZES, '25');
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);

  const update = useCallback(
    (next: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(next)) {
            if (v === null || v === '' || DEFAULTS[k] === v) p.delete(k);
            else p.set(k, v);
          }
          if (!('page' in next)) p.delete('page');
          return p;
        },
        {replace: true},
      ),
    [setParams],
  );

  // Typing waits a moment before it searches.
  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({q: text.trim() || null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({page: String(page), pageSize: size, status, role, sort});
  if (q) qs.set('q', q);
  const {data, error, loading, reload} = useApiGet<UserListPage>(`/admin/users?${qs}`, 'Could not load users.');

  useEffect(() => {
    if (data && data.total > 0 && page > data.pages) update({page: String(data.pages)});
  }, [data, page, update]);

  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const s = data?.summary;
  const share = (n: number) => (s && s.total ? `${Math.round((n / s.total) * 100)}% of users` : undefined);

  return (
    <>
      <PageHeader title="Users" sub="Everyone with a login across all customer organizations." />

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Users" value={s ? num(s.total) : '—'} hint={s ? `+${num(s.new30d)} in the last 30 days` : undefined} icon={<UsersIcon size={15} />} />
        <Stat label="Active · 24h" value={s ? num(s.active24h) : '—'} hint={s ? share(s.active24h) : undefined} icon={<Activity size={15} />} />
        <Stat label="Active · 7 days" value={s ? num(s.active7d) : '—'} hint={s ? share(s.active7d) : undefined} icon={<UserPlus size={15} />} />
        <Stat label="Using the app now" value={s ? num(s.signedInNow) : '—'} hint="Seen in the last 15 minutes" icon={<Wifi size={15} />} />
      </div>

      <Card pad={false}>
        <div className="px-3">
          <Tabs
            value={status}
            onChange={(v) => update({status: v})}
            tabs={[
              {value: 'all', label: 'All', count: data?.counts.all},
              {value: 'active', label: 'Active', count: data?.counts.active},
              {value: 'suspended', label: 'Suspended', count: data?.counts.suspended},
              {value: 'never_signed_in', label: 'Never signed in', count: data?.counts.never_signed_in},
              {value: 'unverified', label: 'Email not verified', count: data?.counts.unverified},
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Input
            icon={<Search size={15} />}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Name, email, organization or ID"
            maxLength={100}
            className="w-full sm:w-80"
            aria-label="Search users"
          />
          {text && (
            <IconButton label="Clear search" onClick={() => setText('')}>
              <X size={16} />
            </IconButton>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <Select label="Role" value={role} onChange={(v) => update({role: v})} options={ROLES} className="w-36" />
            <Select label="Sort" value={sort} onChange={(v) => update({sort: v})} options={SORTS} className="w-44" />
          </div>
        </div>

        {error && (
          <p className="m-3 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
            <AlertTriangle size={14} /> {error.message}
            <button onClick={() => void reload()} className="ml-auto font-medium hover:underline">
              Retry
            </button>
          </p>
        )}

        <div className={cx('overflow-x-auto transition-opacity', loading && data && 'opacity-60')}>
          {!data ? (
            error ? null : (
              <div className="space-y-2 p-4">
                {Array.from({length: 8}, (_, i) => (
                  <div key={i} className="h-12 animate-pulse rounded-lg bg-surface-2" />
                ))}
              </div>
            )
          ) : data.items.length === 0 ? (
            <Empty
              icon={<UsersIcon size={18} />}
              title={q || status !== 'all' || role !== 'all' ? 'Nothing matches' : 'No users yet'}
              body={q ? 'Try another name, email or organization.' : undefined}
            />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                  <th className="py-2.5 pl-4 font-medium">User</th>
                  <th className="hidden px-3 font-medium md:table-cell">Organization</th>
                  <th className="px-3 font-medium">Role</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="hidden px-3 text-right font-medium lg:table-cell">Open leads</th>
                  <th className="hidden px-3 text-right font-medium xl:table-cell">Devices</th>
                  <th className="px-3 font-medium">Last active</th>
                  <th className="hidden pr-4 text-right font-medium lg:table-cell">Joined</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((u) => (
                  <tr key={u.id} onClick={() => nav(`/users/${u.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                    <td className="max-w-72 py-2.5 pl-4">
                      <div className="flex items-center gap-3">
                        <Avatar name={u.name ?? u.email} size={32} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-fg">{u.name ?? '—'}</div>
                          <div className="truncate text-xs text-fg-subtle">{u.email}</div>
                        </div>
                      </div>
                    </td>
                    <td className="hidden max-w-56 px-3 md:table-cell">
                      <Link to={`/organizations/${u.organization.id}`} onClick={(e) => e.stopPropagation()} className="block truncate text-fg-body hover:text-brand-ink hover:underline">
                        {u.organization.name}
                      </Link>
                    </td>
                    <td className="px-3">
                      {u.owner ? <Badge tone="brand">Owner</Badge> : <Badge>{u.roles[0] ?? 'No role'}</Badge>}
                      {u.roles.length > 1 && <span className="ml-1 text-xs text-fg-subtle">+{u.roles.length - 1}</span>}
                    </td>
                    <td className="px-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <UserStatus status={u.status} orgStatus={u.organization.status} />
                        {!u.verified && <Badge tone="warn">Unverified</Badge>}
                      </div>
                    </td>
                    <td className="hidden px-3 text-right text-fg tnum lg:table-cell">{num(u.openLeads)}</td>
                    <td className="hidden px-3 text-right text-fg-body tnum xl:table-cell">{u.sessions ? num(u.sessions) : <span className="text-fg-subtle">—</span>}</td>
                    <td className="px-3 whitespace-nowrap text-fg-muted">{u.lastActiveAt ? timeAgo(u.lastActiveAt) : u.lastLoginAt ? timeAgo(u.lastLoginAt) : 'Never'}</td>
                    <td className="hidden pr-4 text-right whitespace-nowrap text-fg-muted lg:table-cell">{date(u.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {data && data.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-2.5 text-[13px] text-fg-muted">
            <div className="flex items-center gap-2">
              <span className="tnum">
                {num(from)}–{num(to)} of {num(data.total)}
              </span>
              <Select label="Rows per page" value={size} onChange={(v) => update({size: v})} options={SIZES.map((x) => ({value: x, label: `${x} / page`}))} className="h-8 w-28" />
            </div>
            <Pager page={data.page} pages={data.pages} go={(p) => update({page: String(p)})} />
          </div>
        )}
      </Card>
    </>
  );
};
