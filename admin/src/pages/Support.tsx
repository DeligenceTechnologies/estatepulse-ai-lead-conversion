import {ArrowLeft, Inbox, Plus, RefreshCw, Search, X} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Button, Card, Empty, IconButton, Input, PageHeader, Select, Tabs} from '@/components/ui';
import {cx, timeAgo} from '@/lib/format';
import {useApiGet} from '@/lib/organizations';
import {PRIORITY, slaText, STATUS, TOPIC, VIEWS, type Counts, type SupportView, type TicketList, type TicketPriority, type TicketTopic} from '@/lib/support';
import {Pager} from './DemoCalls';
import {Notice} from './NangoForms';
import {Enquiries, Macros} from './SupportExtras';
import {NewTicketDrawer, NoTicket, TicketPane, type NewTicketPreset} from './SupportTicket';

type Section = 'inbox' | 'enquiries' | 'macros';

export const Support = () => {
  const [params, setParams] = useSearchParams();
  const section = (['inbox', 'enquiries', 'macros'].includes(params.get('tab') ?? '') ? params.get('tab') : 'inbox') as Section;
  const selected = params.get('t');
  const [view, setView] = useState<SupportView>('open');
  const [topic, setTopic] = useState<'' | TicketTopic>('');
  const [priority, setPriority] = useState<'' | TicketPriority>('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [drawer, setDrawer] = useState<{open: boolean; preset: NewTicketPreset | null}>({open: false, preset: null});

  useEffect(() => {
    const t = setTimeout(() => {
      setQuery(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const list = useApiGet<TicketList>(
    `/admin/support/tickets?view=${view}&page=${page}&pageSize=25${topic ? `&topic=${topic}` : ''}${priority ? `&priority=${priority}` : ''}${query ? `&q=${encodeURIComponent(query)}` : ''}`,
    'Could not load tickets.',
  );
  const counts = useApiGet<Counts>('/admin/support/counts', '');
  const c = list.data?.counts ?? counts.data;

  // Keep the inbox fresh while it is open.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void list.reload();
        void counts.reload();
      }
    }, 60_000);
    return () => clearInterval(t);
  }, [list, counts]);

  const go = (patch: Record<string, string | null>) =>
    setParams(
      (cur) => {
        const next = new URLSearchParams(cur);
        for (const [k, v] of Object.entries(patch)) v === null ? next.delete(k) : next.set(k, v);
        return next;
      },
      {replace: true},
    );
  const select = (id: string | null) => go({t: id, tab: null});

  const changed = useCallback(() => {
    void list.reload();
    void counts.reload();
  }, [list, counts]);

  const filtered = !!(topic || priority || query);
  const clearFilters = () => {
    setTopic('');
    setPriority('');
    setQ('');
    setQuery('');
    setPage(1);
  };
  return (
    <>
      <PageHeader
        title="Support"
        sub="Answer requests from offices. Your replies reach the customer in RealtyVA and by email."
        actions={
          <div className="flex gap-2">
            <IconButton label="Refresh" onClick={changed}>
              <RefreshCw size={15} />
            </IconButton>
            <Button variant="primary" icon={<Plus size={15} />} onClick={() => setDrawer({open: true, preset: null})}>
              New ticket
            </Button>
          </div>
        }
      />

      <div className="mb-4">
        <Tabs
          value={section}
          onChange={(v) => go({tab: v === 'inbox' ? null : v, t: null})}
          tabs={[
            {value: 'inbox', label: 'Tickets', count: c?.open},
            {value: 'enquiries', label: 'Website enquiries', count: c?.enquiries},
            {value: 'macros', label: 'Saved replies'},
          ]}
        />
      </div>

      {section === 'enquiries' && <Enquiries onOpenTicket={(preset) => setDrawer({open: true, preset})} onChanged={changed} />}
      {section === 'macros' && <Macros />}
      {section === 'inbox' && (
        <div className="grid gap-4 lg:grid-cols-[minmax(320px,400px)_1fr]">
          <div className={cx('min-w-0', selected && 'hidden lg:block')}>
            <Card pad={false}>
              <div className="space-y-3 border-b border-line p-3">
                <div className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Ticket views">
                  {VIEWS.map((v) => {
                    const n = c?.[v.value];
                    const active = view === v.value;
                    const alert = (v.value === 'overdue' || v.value === 'unassigned') && !!n;
                    return (
                      <button
                        key={v.value}
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          setView(v.value);
                          setPage(1);
                        }}
                        className={cx(
                          'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                          active ? 'border-brand-500 bg-brand-soft text-brand-ink' : 'border-line text-fg-muted hover:border-line-strong hover:text-fg',
                        )}
                      >
                        {v.label}
                        {n !== undefined && <span className={cx('rounded-full px-1.5 text-[10px] tnum', alert ? 'bg-bad text-white' : active ? 'bg-brand-500/15' : 'bg-surface-3')}>{n}</span>}
                      </button>
                    );
                  })}
                </div>
                <Input icon={<Search size={14} />} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search #number, subject, person or office" />
                <div className="flex items-center gap-2">
                  <Select
                    label="Topic"
                    value={topic}
                    onChange={(v) => {
                      setTopic(v);
                      setPage(1);
                    }}
                    options={[{value: '', label: 'All topics'}, ...(Object.keys(TOPIC) as TicketTopic[]).map((t) => ({value: t, label: TOPIC[t]}))]}
                    className="min-w-0 flex-1"
                  />
                  <Select
                    label="Priority"
                    value={priority}
                    onChange={(v) => {
                      setPriority(v);
                      setPage(1);
                    }}
                    options={[{value: '', label: 'All priorities'}, ...(['urgent', 'high', 'normal', 'low'] as TicketPriority[]).map((p) => ({value: p, label: PRIORITY[p].label}))]}
                    className="min-w-0 flex-1"
                  />
                  {filtered && (
                    <IconButton label="Clear filters" onClick={clearFilters}>
                      <X size={15} />
                    </IconButton>
                  )}
                </div>
                {list.data && (
                  <div className="text-xs text-fg-subtle">
                    {list.data.total} ticket{list.data.total === 1 ? '' : 's'}
                    {filtered ? ' match' : ''} · {VIEWS.find((v) => v.value === view)?.label}
                  </div>
                )}
              </div>
              {list.error && (
                <div className="p-3">
                  <Notice tone="bad">{list.error.message}</Notice>
                </div>
              )}
              {!list.data && !list.error && (
                <div className="space-y-2 p-3">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-16 animate-pulse rounded-lg bg-surface-2" />
                  ))}
                </div>
              )}
              {list.data && list.data.tickets.length === 0 && (
                <div className="p-6">
                  <Empty
                    icon={<Inbox size={22} />}
                    title={view === 'open' && !filtered ? 'All caught up' : 'No tickets'}
                    body={view === 'open' && !filtered ? 'Nobody is waiting on RealtyVA support right now.' : filtered ? 'Nothing matches these filters.' : 'Nothing in this view.'}
                  />
                </div>
              )}
              <ul className="max-h-[calc(100vh-22rem)] min-h-[300px] divide-y divide-line overflow-y-auto">
                {list.data?.tickets.map((t) => (
                  <li key={t.id}>
                    <button
                      onClick={() => select(t.id)}
                      className={cx('relative w-full px-4 py-3 text-left transition-colors hover:bg-surface-2', selected === t.id && 'bg-brand-soft hover:bg-brand-soft')}
                    >
                      {selected === t.id && <span className="absolute top-2 bottom-2 left-0 w-[3px] rounded-r bg-brand-500" />}
                      <div className="flex items-start gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            {(t.priority === 'urgent' || t.priority === 'high') && (
                              <span className={cx('size-2 shrink-0 rounded-full', t.priority === 'urgent' ? 'bg-bad' : 'bg-warn')} title={`${PRIORITY[t.priority].label} priority`} />
                            )}
                            <span className={cx('min-w-0 flex-1 truncate text-sm text-fg', t.awaitingUs ? 'font-semibold' : 'font-medium')}>{t.subject}</span>
                          </div>
                          <div className="mt-0.5 truncate text-xs text-fg-muted">
                            {t.organization.name} · {t.requesterName}
                          </div>
                        </div>
                        <span className="shrink-0 text-[11px] text-fg-subtle" title={t.updatedAt}>
                          {timeAgo(t.updatedAt)}
                        </span>
                      </div>
                      <div className="mt-2 flex items-center gap-2">
                        <Badge tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Badge>
                        {t.sla === 'overdue' || t.sla === 'due_soon' ? (
                          <span className={cx('truncate text-[11px] font-medium', t.sla === 'overdue' ? 'text-bad-ink' : 'text-warn-ink')}>{slaText(t)}</span>
                        ) : (
                          <span className="truncate text-[11px] text-fg-subtle">
                            #{t.number} · {TOPIC[t.topic]}
                          </span>
                        )}
                        <span className="ml-auto shrink-0" title={t.assigneeName ? `Assigned to ${t.assigneeName}` : 'Unassigned'}>
                          {t.assigneeName ? <Avatar name={t.assigneeName} size={20} /> : <span className="text-[11px] text-fg-subtle">Unassigned</span>}
                        </span>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              {list.data && list.data.total > list.data.pageSize && (
                <div className="flex justify-center border-t border-line p-2">
                  <Pager page={page} pages={Math.ceil(list.data.total / list.data.pageSize)} go={setPage} />
                </div>
              )}
            </Card>
          </div>
          <div className={cx('min-w-0', !selected && 'hidden lg:block')}>
            {selected ? (
              <>
                <button className="mb-3 flex items-center gap-1 text-sm text-fg-muted hover:text-fg lg:hidden" onClick={() => select(null)}>
                  <ArrowLeft size={14} /> All tickets
                </button>
                <TicketPane key={selected} id={selected} onChanged={changed} onSelect={select} />
              </>
            ) : (
              <NoTicket />
            )}
          </div>
        </div>
      )}

      <NewTicketDrawer
        open={drawer.open}
        preset={drawer.preset}
        onClose={() => setDrawer({open: false, preset: null})}
        onCreated={(id) => {
          setDrawer({open: false, preset: null});
          setView('all');
          changed();
          select(id);
        }}
      />
    </>
  );
};
