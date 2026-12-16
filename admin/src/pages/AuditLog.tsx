import {ArrowDown, ArrowRight, ArrowUp, Building2, ChevronRight, Copy, Download, ScrollText, Search, Shield, User, X} from 'lucide-react';
import {useEffect, useMemo, useState} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, Drawer, Empty, IconButton, Input, KV, PageHeader, Select, useToast, type Tone} from '@/components/ui';
import {apiFetch, ApiError} from '@/lib/api';
import {
  ACTOR,
  actionLabel,
  AUTOMATED_ICON,
  CATEGORY,
  CATEGORY_ORDER,
  changesOf,
  describe,
  factsOf,
  fieldLabel,
  RANGES,
  sentence,
  show,
  type AuditActor,
  type AuditCategory,
  type AuditDetail,
  type AuditEvent,
  type AuditList,
  type AuditRange,
} from '@/lib/audit';
import {cx, dateTime, downloadCsv, timeAgo} from '@/lib/format';
import {providerName} from '@/lib/labels';
import {useApiGet} from '@/lib/organizations';
import {Pager} from './DemoCalls';
import {Notice} from './NangoForms';
import {FilterBar} from './shared';

const ACTORS: {value: '' | AuditActor; label: string}[] = [
  {value: '', label: 'Anyone'},
  {value: 'staff', label: 'RealtyVA staff'},
  {value: 'customer', label: 'Customers'},
  {value: 'automated', label: 'AI & system'},
];

const PAGE_SIZES = [25, 50, 100] as const;

/** Badge colour per category, like the rest of the console's type badges. */
const CATEGORY_TONE: Record<AuditCategory, Tone> = {
  account: 'neutral',
  organization: 'brand',
  billing: 'info',
  leads: 'good',
  integrations: 'neutral',
  assistant: 'brand',
  support: 'warn',
  system: 'bad',
  other: 'neutral',
};

const full = (iso: string) => new Date(iso).toLocaleString('en-US', {weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit'});

/**
 * Every change recorded in RealtyVA: by customers, by RealtyVA staff and by the system.
 * The URL holds the filters, the page and the open event, so a view can be shared or linked to
 * (/audit?orgId=… from an organization, /audit?userId=… from a user).
 */
export const AuditLog = () => {
  const [params, setParams] = useSearchParams();
  const range = (RANGES.find((r) => r.value === params.get('range'))?.value ?? '7d') as AuditRange;
  const category = (CATEGORY_ORDER.find((c) => c === params.get('category')) ?? '') as '' | AuditCategory;
  const actor = (ACTORS.find((a) => a.value === params.get('actor'))?.value ?? '') as '' | AuditActor;
  const action = params.get('action') ?? '';
  const orgId = params.get('orgId') ?? '';
  const userId = params.get('userId') ?? '';
  const order = params.get('order') === 'asc' ? 'asc' : 'desc';
  const pageSize = PAGE_SIZES.find((n) => n === Number(params.get('size'))) ?? 25;
  const page = Math.max(1, Number(params.get('page')) || 1);
  const openId = params.get('e');
  const [q, setQ] = useState(params.get('q') ?? '');
  const [exporting, setExporting] = useState(false);
  const toast = useToast();

  const set = (patch: Record<string, string | null>, keepPage = false) =>
    setParams(
      (cur) => {
        const next = new URLSearchParams(cur);
        for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
        if (!keepPage && !('page' in patch)) next.delete('page');
        return next;
      },
      {replace: true},
    );

  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') ?? '') !== q.trim()) set({q: q.trim() || null});
    }, 350);
    return () => clearTimeout(t);
  }, [q]);

  const filterQuery = useMemo(() => {
    const p = new URLSearchParams({range});
    for (const [k, v] of Object.entries({category, actor, action, orgId, userId, q: params.get('q') ?? ''})) if (v) p.set(k, v);
    return p.toString();
  }, [range, category, actor, action, orgId, userId, params]);

  const {data, error, loading} = useApiGet<AuditList>(`/admin/audit?${filterQuery}&page=${page}&pageSize=${pageSize}&order=${order}`, 'Could not load the audit log.');

  const scoped = data?.events.find((e) => e.orgId === orgId)?.organization?.name;
  const scopedUser = data?.events.find((e) => e.actorId === userId)?.actor.name;
  const filtered = !!(category || actor || action || orgId || userId || params.get('q'));
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));

  // A page past the end (filters narrowed the list): go to the last one.
  useEffect(() => {
    if (data && page > pages) set({page: pages === 1 ? null : String(pages)}, true);
  }, [data, page, pages]);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const r = await apiFetch<{rows: Record<string, unknown>[]; truncated: boolean}>(`/admin/audit/export?${filterQuery}`);
      if (!r.rows.length) toast('Nothing to export for these filters.', 'bad');
      else {
        downloadCsv(`realtyva-audit-${new Date().toISOString().slice(0, 10)}.csv`, r.rows);
        toast(r.truncated ? `Exported the newest ${r.rows.length.toLocaleString()} events. Narrow the filters for the rest.` : `Exported ${r.rows.length.toLocaleString()} events.`);
      }
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'Export failed.', 'bad');
    } finally {
      setExporting(false);
    }
  };

  const th = 'px-4 py-2.5 text-xs font-medium tracking-wide whitespace-nowrap text-fg-subtle uppercase';

  return (
    <>
      <PageHeader
        title="Audit log"
        sub="Every change made in RealtyVA, by customers, RealtyVA staff and the system. Click a row for the full record."
        actions={
          <Button icon={<Download size={15} />} loading={exporting} onClick={() => void exportCsv()}>
            Export CSV
          </Button>
        }
      />

      {error && (
        <div className="mb-4">
          <Notice tone="bad">{error.message}</Notice>
        </div>
      )}

      <Card pad={false}>
        <FilterBar>
          <Input icon={<Search size={15} />} placeholder="Search person, organization, action or ID…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-80" />
          <Select
            label="Time range"
            value={range}
            onChange={(v) => set({range: v === '7d' ? null : v})}
            options={RANGES.map((r) => ({value: r.value, label: r.value === 'all' ? 'All time' : `Last ${r.label}`}))}
          />
          <Select
            label="Type"
            value={category}
            onChange={(v) => set({category: v || null, action: null})}
            options={[
              {value: '', label: `All types${data ? ` (${data.facets.total.toLocaleString()})` : ''}`},
              ...CATEGORY_ORDER.filter((c) => c !== 'other' || (data?.facets.byCategory.other ?? 0) > 0).map((c) => ({
                value: c,
                label: `${CATEGORY[c].label}${data ? ` (${data.facets.byCategory[c].toLocaleString()})` : ''}`,
              })),
            ]}
          />
          <Select label="Actor" value={actor} onChange={(v) => set({actor: v || null})} options={ACTORS} />
          <Select
            label="Action"
            value={action}
            onChange={(v) => set({action: v || null})}
            options={[
              {value: '', label: 'Every action'},
              ...(data?.facets.actions ?? []).map((a) => ({value: a.action, label: `${actionLabel(a.action)} (${a.count})`})),
              ...(action && !data?.facets.actions.some((a) => a.action === action) ? [{value: action, label: actionLabel(action)}] : []),
            ]}
            className="w-64"
          />
          {orgId && <Chip icon={<Building2 size={12} />} label={scoped ?? 'One organization'} onClear={() => set({orgId: null})} />}
          {userId && <Chip icon={<User size={12} />} label={scopedUser ?? 'One person'} onClear={() => set({userId: null})} />}
          {filtered && (
            <button
              className="ml-auto text-[13px] font-medium text-fg-muted hover:text-fg"
              onClick={() => {
                setQ('');
                set({category: null, actor: null, action: null, orgId: null, userId: null, q: null});
              }}
            >
              Clear filters
            </button>
          )}
        </FilterBar>

        <div className={cx('overflow-x-auto transition-opacity', loading && data && 'opacity-60')}>
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-line text-left">
                <th scope="col" className={th} aria-sort={order === 'asc' ? 'ascending' : 'descending'}>
                  <button
                    onClick={() => set({order: order === 'desc' ? 'asc' : null})}
                    className="inline-flex items-center gap-1 uppercase hover:text-fg"
                    title={order === 'desc' ? 'Newest first' : 'Oldest first'}
                  >
                    Time {order === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />}
                  </button>
                </th>
                <th scope="col" className={th}>
                  Actor
                </th>
                <th scope="col" className={th}>
                  Action
                </th>
                <th scope="col" className={cx(th, 'hidden md:table-cell')}>
                  Organization
                </th>
                <th scope="col" className={th}>
                  Type
                </th>
                <th scope="col" className="w-8" />
              </tr>
            </thead>
            <tbody>
              {!data &&
                !error &&
                Array.from({length: 8}, (_, i) => (
                  <tr key={i} className="border-b border-line/70">
                    <td colSpan={6} className="px-4 py-3">
                      <div className="h-8 animate-pulse rounded-md bg-surface-2" />
                    </td>
                  </tr>
                ))}
              {data?.events.map((e) => (
                <EventRow key={e.id} e={e} active={openId === e.id} onOpen={() => set({e: e.id}, true)} />
              ))}
            </tbody>
          </table>
        </div>

        {data && data.events.length === 0 && (
          <Empty
            icon={<ScrollText size={20} />}
            title="No events"
            body={filtered ? 'Nothing matches these filters. Try a longer time range or clear the filters.' : 'Nothing was recorded in this time range.'}
          />
        )}

        {/* Pagination: always shown, so you know where you are. */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-fg-subtle">
          <span className="tnum">
            {total === 0 ? (
              'No events'
            ) : (
              <>
                Showing <span className="font-medium text-fg">{((page - 1) * pageSize + 1).toLocaleString()}</span>–
                <span className="font-medium text-fg">{Math.min(page * pageSize, total).toLocaleString()}</span> of <span className="font-medium text-fg">{total.toLocaleString()}</span> events
              </>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2">
              Rows per page
              <Select
                label="Rows per page"
                value={String(pageSize)}
                onChange={(v) => set({size: v === '25' ? null : v})}
                options={PAGE_SIZES.map((n) => ({value: String(n), label: String(n)}))}
                className="w-20"
              />
            </label>
            <span className="tnum">
              Page {Math.min(page, pages)} of {pages}
            </span>
            <Pager page={Math.min(page, pages)} pages={pages} go={(p) => set({page: p === 1 ? null : String(p)}, true)} />
          </div>
        </div>
      </Card>

      <EventDrawer id={openId} onClose={() => set({e: null}, true)} onOpen={(id) => set({e: id}, true)} onFilter={(patch) => set({...patch, e: null})} />
    </>
  );
};

const Chip = ({icon, label, onClear}: {icon: React.ReactNode; label: string; onClear: () => void}) => (
  <span className="inline-flex items-center gap-1.5 rounded-full border border-brand-500/40 bg-brand-soft py-1 pr-1 pl-2.5 text-xs font-medium text-brand-ink">
    {icon}
    {label}
    <button onClick={onClear} className="rounded-full p-0.5 hover:bg-brand-500/20" aria-label={`Remove ${label} filter`}>
      <X size={12} />
    </button>
  </span>
);

const ActorAvatar = ({e, size = 28}: {e: AuditEvent; size?: number}) =>
  e.actor.kind === 'staff' || e.actor.kind === 'customer' ? (
    <Avatar name={e.actor.name} size={size} />
  ) : (
    <span className="flex shrink-0 items-center justify-center rounded-full bg-surface-3 text-fg-subtle" style={{width: size, height: size}}>
      <AUTOMATED_ICON size={Math.round(size / 2)} />
    </span>
  );

/** "Connected **Cal.com**": the action with its subject in bold. */
const Sentence = ({e}: {e: AuditEvent}) => {
  const s = sentence(e);
  const cap = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
  return (
    <div className="text-fg-body">
      {s.before ? cap(s.before) : null}
      {s.subject && <span className="font-semibold text-fg">{s.before ? s.subject : cap(s.subject)}</span>}
      {s.after}
    </div>
  );
};

const subjectHref = (l: NonNullable<AuditEvent['subject']>['link']) => (!l ? null : l.kind === 'organization' ? `/organizations/${l.id}` : l.kind === 'user' ? `/users/${l.id}` : `/support?t=${l.id}`);

const EventRow = ({e, active, onOpen}: {e: AuditEvent; active: boolean; onOpen: () => void}) => {
  const changes = changesOf(e.payload);
  const kind = e.actor.kind;
  return (
    <tr onClick={onOpen} className={cx('group cursor-pointer border-b border-line/70 transition-colors last:border-0 hover:bg-surface-2', active && 'bg-brand-soft/60 hover:bg-brand-soft/60')}>
      <td className="px-4 py-3 align-middle whitespace-nowrap">
        <div className="text-fg-muted tnum">{dateTime(e.createdAt)}</div>
        <div className="text-[11px] text-fg-subtle">{timeAgo(e.createdAt)}</div>
      </td>
      <td className="px-4 py-3 align-middle">
        <div className="flex items-center gap-2.5">
          <ActorAvatar e={e} />
          <div className="min-w-0">
            <div className="truncate font-medium text-fg">{e.actor.name}</div>
            <div className="flex items-center gap-1 text-[11px] text-fg-subtle">
              {kind === 'staff' ? <Shield size={10} /> : kind === 'customer' ? <User size={10} /> : null}
              {ACTOR[kind].label}
            </div>
          </div>
        </div>
      </td>
      <td className="px-4 py-3 align-middle">
        <Sentence e={e} />
        {e.subject?.detail && <div className="mt-0.5 truncate text-xs text-fg-subtle">{e.subject.detail}</div>}
        {changes.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-1">
            {changes.slice(0, 2).map((c) => (
              <span key={c.field} className="inline-flex items-center gap-1 rounded bg-surface-3 px-1.5 py-0.5 font-mono text-[11px] text-fg-muted">
                {fieldLabel(c.field)}: {show(c.from)} <ArrowRight size={10} /> {show(c.to)}
              </span>
            ))}
          </div>
        )}
      </td>
      <td className="hidden px-4 py-3 align-middle md:table-cell">
        {e.organization ? (
          <Link to={`/organizations/${e.organization.id}`} onClick={(ev) => ev.stopPropagation()} className="text-fg-body hover:text-brand-ink hover:underline">
            {e.organization.name}
          </Link>
        ) : (
          <span className="text-fg-subtle">—</span>
        )}
      </td>
      <td className="px-4 py-3 align-middle">
        <Badge tone={CATEGORY_TONE[e.category]}>{CATEGORY[e.category].label}</Badge>
      </td>
      <td className="py-3 pr-3 align-middle">
        <ChevronRight size={16} className="text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100" />
      </td>
    </tr>
  );
};

const EventDrawer = ({id, onClose, onOpen, onFilter}: {id: string | null; onClose: () => void; onOpen: (id: string) => void; onFilter: (patch: Record<string, string | null>) => void}) => {
  const {data, error} = useApiGet<AuditDetail>(id ? `/admin/audit/${id}` : null, 'Could not load the event.');
  const toast = useToast();
  const e = data?.event.id === id ? data.event : null;
  const copy = (v: string) => void navigator.clipboard.writeText(v).then(() => toast('Copied.'));
  const changes = e ? changesOf(e.payload) : [];
  const rest = e && e.payload && typeof e.payload === 'object' ? Object.fromEntries(Object.entries(e.payload as Record<string, unknown>).filter(([k]) => k !== 'changes' && k !== 'ipAddress')) : null;
  const facts = e ? factsOf(e.payload, providerName) : [];

  return (
    <Drawer open={!!id} onClose={onClose} title={e ? describe(e) : 'Event'} sub={e ? full(e.createdAt) : undefined} width={600}>
      {error && !e && <Notice tone="bad">{error.message}</Notice>}
      {!e && !error && <div className="h-64 animate-pulse rounded-lg bg-surface-2" />}
      {e && (
        <div className="space-y-6">
          <div className="flex items-center gap-3 rounded-xl border border-line bg-surface-2 p-4">
            <ActorAvatar e={e} size={40} />
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-fg">{e.actor.name}</div>
              <div className="truncate text-xs text-fg-muted">{e.actor.email ?? ACTOR[e.actor.kind].label}</div>
            </div>
            <Badge tone={ACTOR[e.actor.kind].tone}>{ACTOR[e.actor.kind].label}</Badge>
          </div>

          <dl className="space-y-1 text-sm">
            {e.subject && (
              <KV k="About">
                {subjectHref(e.subject.link) ? (
                  <Link className="text-brand-ink hover:underline" to={subjectHref(e.subject.link)!}>
                    {e.subject.name}
                  </Link>
                ) : (
                  <span className="font-medium text-fg">{e.subject.name}</span>
                )}
                {e.subject.detail && <span className="text-fg-subtle"> · {e.subject.detail}</span>}
              </KV>
            )}
            <KV k="When">
              {full(e.createdAt)} <span className="text-fg-subtle">· {timeAgo(e.createdAt)}</span>
            </KV>
            <KV k="Category">{CATEGORY[e.category].label}</KV>
            {e.organization && (
              <KV k="Organization">
                <Link className="text-brand-ink hover:underline" to={`/organizations/${e.organization.id}`}>
                  {e.organization.name}
                </Link>
              </KV>
            )}
            {e.durationMs !== null && <KV k="Took">{e.durationMs.toLocaleString()} ms</KV>}
          </dl>

          {changes.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">Changes</h3>
              <div className="overflow-hidden rounded-xl border border-line">
                <table className="w-full text-sm">
                  <thead className="bg-surface-2 text-xs text-fg-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Field</th>
                      <th className="px-3 py-2 text-left font-medium">Before</th>
                      <th className="px-3 py-2 text-left font-medium">After</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {changes.map((c) => (
                      <tr key={c.field}>
                        <td className="px-3 py-2 text-fg-muted">{fieldLabel(c.field)}</td>
                        <td className="px-3 py-2 font-mono text-xs text-bad-ink line-through decoration-bad/40">{show(c.from)}</td>
                        <td className="px-3 py-2 font-mono text-xs text-good-ink">{show(c.to)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {facts.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">Details</h3>
              <div className="divide-y divide-line rounded-xl border border-line px-3">
                {facts.map((f) => (
                  <KV key={f.label} k={f.label}>
                    {f.value}
                  </KV>
                ))}
              </div>
            </section>
          )}

          {rest && Object.keys(rest).length > 0 && (
            <details className="group">
              <summary className="cursor-pointer text-xs font-semibold tracking-wide text-fg-muted uppercase select-none hover:text-fg">Raw record</summary>
              <pre className="mt-2 max-h-72 overflow-auto rounded-xl border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-all text-fg-body">
                {JSON.stringify(rest, null, 2)}
              </pre>
            </details>
          )}

          <section>
            <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">Identifiers</h3>
            <div className="space-y-1.5">
              {[['Event ID', e.id], ['Action', e.action], ...(e.entityId ? [[`${e.entityType} ID`, e.entityId]] : []), ...(e.actorId ? [['Actor ID', e.actorId]] : [])].map(([k, v]) => (
                <div key={k} className="flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-1.5">
                  <span className="w-28 shrink-0 text-xs text-fg-muted">{k}</span>
                  <code className="min-w-0 flex-1 truncate text-xs text-fg-body">{v}</code>
                  <IconButton label={`Copy ${k}`} onClick={() => copy(v)}>
                    <Copy size={13} />
                  </IconButton>
                </div>
              ))}
            </div>
          </section>

          <section className="flex flex-wrap gap-2">
            {e.actorId && (
              <Button size="sm" variant="secondary" icon={<User size={13} />} onClick={() => onFilter({userId: e.actorId, orgId: null, category: null, action: null, actor: null})}>
                Everything by {e.actor.name.split(' ')[0]}
              </Button>
            )}
            {e.organization && (
              <Button size="sm" variant="secondary" icon={<Building2 size={13} />} onClick={() => onFilter({orgId: e.organization!.id, userId: null, category: null, action: null, actor: null})}>
                Everything in {e.organization.name}
              </Button>
            )}
          </section>

          {data && data.related.length > 0 && (
            <section>
              <h3 className="mb-2 text-xs font-semibold tracking-wide text-fg-muted uppercase">Other events on this {e.entityType.replace(/_/g, ' ')}</h3>
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                {data.related.map((r) => (
                  <li key={r.id}>
                    <button className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2" onClick={() => onOpen(r.id)}>
                      <ActorAvatar e={r} size={24} />
                      <span className="min-w-0 flex-1 truncate text-sm text-fg-body">
                        <span className="font-medium text-fg">{r.actor.name}</span> {describe(r).replace(/^./, (c) => c.toLowerCase())}
                      </span>
                      <span className="shrink-0 text-xs text-fg-subtle">{timeAgo(r.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
};
