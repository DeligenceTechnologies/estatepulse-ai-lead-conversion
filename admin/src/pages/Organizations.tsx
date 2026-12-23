import {AlertTriangle, Building2, Search, X} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {useNavigate, useSearchParams} from 'react-router-dom';
import {Avatar, Card, Empty, IconButton, Input, PageHeader, Select, StatusPill, Tabs} from '@/components/ui';
import {cx, date, num, timeAgo} from '@/lib/format';
import {useApiGet, type OrgAccessFilter, type OrgListPage, type OrgSort} from '@/lib/organizations';
import {AccessCell} from './Access';
import {Pager} from './DemoCalls';

type Status = 'all' | 'active' | 'inactive';

const SORTS: {value: OrgSort; label: string}[] = [
  {value: 'newest', label: 'Newest'},
  {value: 'active', label: 'Recently active'},
  {value: 'members', label: 'Most members'},
  {value: 'name', label: 'Name A–Z'},
  {value: 'oldest', label: 'Oldest'},
];
const ACCESS: {value: OrgAccessFilter; label: string}[] = [
  {value: 'all', label: 'Any access'},
  {value: 'trial', label: 'On free trial'},
  {value: 'ending', label: 'Ending in 7 days'},
  {value: 'ended', label: 'Ended'},
  {value: 'given', label: 'Given by us'},
];
const SIZES = ['10', '25', '50', '100'] as const;
const STATUSES: Status[] = ['all', 'active', 'inactive'];

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);

/** Only RealtyVA staff switch an organization off, so inactive reads as suspended. */
export const OrgStatus = ({status}: {status: string}) => (status === 'active' ? <StatusPill tone="good">Active</StatusPill> : <StatusPill tone="bad">Suspended</StatusPill>);

/** Every customer organization, a page at a time. Filters live in the URL. */
export const Organizations = () => {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const status = pick(params.get('status'), STATUSES, 'all');
  const sort = pick(params.get('sort'), SORTS.map((s) => s.value), 'newest');
  const access = pick(params.get('access'), ACCESS.map((a) => a.value), 'all');
  const size = pick(params.get('size'), SIZES, '25');
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const q = params.get('q') ?? '';
  const [text, setText] = useState(q);

  const update = useCallback(
    (next: Record<string, string | null>) =>
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          const defaults: Record<string, string> = {status: 'all', access: 'all', sort: 'newest', size: '25', page: '1'};
          for (const [k, v] of Object.entries(next)) {
            if (v === null || v === '' || defaults[k] === v) p.delete(k);
            else p.set(k, v);
          }
          if (!('page' in next)) p.delete('page');
          return p;
        },
        {replace: true},
      ),
    [setParams],
  );

  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({q: text.trim() || null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({page: String(page), pageSize: size, status, sort, access});
  if (q) qs.set('q', q);
  const {data, error, loading, reload} = useApiGet<OrgListPage>(`/admin/organizations?${qs}`, 'Could not load organizations.');

  // Past the last page (an old link, or rows went away): go to the last one.
  useEffect(() => {
    if (data && data.total > 0 && page > data.pages) update({page: String(data.pages)});
  }, [data, page, update]);

  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;

  return (
    <>
      <PageHeader title="Organizations" sub={data ? `${num(data.counts.all)} customer ${data.counts.all === 1 ? 'organization' : 'organizations'}` : 'Customer organizations'} />

      <Card pad={false}>
        <div className="px-3">
          <Tabs
            value={status}
            onChange={(v) => update({status: v})}
            tabs={[
              {value: 'all', label: 'All', count: data?.counts.all},
              {value: 'active', label: 'Active', count: data?.counts.active},
              {value: 'inactive', label: 'Suspended', count: data?.counts.inactive},
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Input
            icon={<Search size={15} />}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Name, member, email or ID"
            maxLength={100}
            className="w-full sm:w-80"
            aria-label="Search organizations"
          />
          {text && (
            <IconButton label="Clear search" onClick={() => setText('')}>
              <X size={16} />
            </IconButton>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <Select label="Access" value={access} onChange={(v) => update({access: v})} options={ACCESS} className="w-44" />
            <Select label="Sort" value={sort} onChange={(v) => update({sort: v})} options={SORTS} className="w-48" />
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
            <Empty icon={<Building2 size={18} />} title={q || status !== 'all' || access !== 'all' ? 'Nothing matches' : 'No organizations yet'} body={q ? 'Try another name or email.' : undefined} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                  <th className="py-2.5 pl-4 font-medium">Organization</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="px-3 font-medium">Access</th>
                  <th className="px-3 text-right font-medium">Members</th>
                  <th className="hidden px-3 text-right font-medium md:table-cell">AI calls 30d</th>
                  <th className="hidden px-3 text-right font-medium lg:table-cell">Integrations</th>
                  <th className="hidden px-3 font-medium xl:table-cell">Last active</th>
                  <th className="hidden pr-4 text-right font-medium md:table-cell">Joined</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((o) => (
                  <tr key={o.id} onClick={() => nav(`/organizations/${o.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                    <td className="max-w-72 py-2.5 pl-4">
                      <div className="flex items-center gap-3">
                        <Avatar name={o.name} square size={34} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-fg">{o.name}</div>
                          <div className="truncate text-xs text-fg-subtle">{o.owner ? (o.owner.name ?? o.owner.email) : 'No owner'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3">
                      <OrgStatus status={o.status} />
                    </td>
                    <td className="px-3 whitespace-nowrap">
                      <AccessCell access={o.access} />
                    </td>
                    <td className="px-3 text-right text-fg tnum">{num(o.members)}</td>
                    <td className="hidden px-3 text-right text-fg-body tnum md:table-cell">{num(o.calls30d)}</td>
                    <td className="hidden px-3 text-right text-fg-body tnum lg:table-cell">{o.connections ? num(o.connections) : <span className="text-fg-subtle">—</span>}</td>
                    <td className="hidden px-3 text-fg-muted xl:table-cell">{o.lastActiveAt ? timeAgo(o.lastActiveAt) : 'Never'}</td>
                    <td className="hidden pr-4 text-right whitespace-nowrap text-fg-muted md:table-cell">{date(o.createdAt)}</td>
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
              <Select label="Rows per page" value={size} onChange={(v) => update({size: v})} options={SIZES.map((s) => ({value: s, label: `${s} / page`}))} className="h-8 w-28" />
            </div>
            <Pager page={data.page} pages={data.pages} go={(p) => update({page: String(p)})} />
          </div>
        )}
      </Card>
    </>
  );
};

/** A labelled form field (used by Settings). */
export const Field = ({label, children}: {label: string; children: React.ReactNode}) => (
  <div>
    <div className="mb-1.5 text-[13px] font-medium text-fg-body">{label}</div>
    {children}
  </div>
);
