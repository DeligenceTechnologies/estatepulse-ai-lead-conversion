import {AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Copy, MessageSquareText, PhoneIncoming, Search, X} from 'lucide-react';
import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react';
import {Link, useSearchParams} from 'react-router-dom';
import {Card, Drawer, Empty, IconButton, Input, PageHeader, Segmented, Select, Tabs, useToast} from '@/components/ui';
import {ApiError, apiFetch} from '@/lib/api';
import {TIME_ZONE} from '@/lib/dashboard';
import {cx, dateTime, duration, num, timeAgo} from '@/lib/format';
import {DemoResult, HANGUP, REASON} from './demoCallResult';
import {DemoTranscript} from './DemoTranscript';
import {TelnyxAccountCard} from './TelnyxAccountCard';

type Status = 'all' | 'answered' | 'not_answered' | 'in_progress' | 'refused' | 'failed';
type DrawerView = 'details' | 'transcript';
type Range = 'all' | '1' | '7' | '30' | '90';

export interface DemoRequest {
  id: string;
  createdAt: string;
  firstName: string | null;
  lastName: string | null;
  name: string | null;
  company: string | null;
  email: string | null;
  phone: string | null;
  outcome: 'placed' | 'failed' | 'refused' | string;
  reason: string | null;
  answered: boolean;
  ended: boolean;
  answeredAt: string | null;
  endedAt: string | null;
  durationSeconds: number | null;
  hangupCause: string | null;
  callControlId: string | null;
  visitorId: string | null;
}

interface ListPage {
  items: DemoRequest[];
  page: number;
  pageSize: number;
  total: number;
  pages: number;
  counts: Record<Status, number>;
}

const STATUS_TABS: {value: Status; label: string}[] = [
  {value: 'all', label: 'All'},
  {value: 'answered', label: 'Answered'},
  {value: 'not_answered', label: 'Not answered'},
  {value: 'in_progress', label: 'Live'},
  {value: 'refused', label: 'Not dialed'},
  {value: 'failed', label: 'Failed'},
];
const RANGES: {value: Range; label: string}[] = [
  {value: 'all', label: 'All time'},
  {value: '1', label: 'Today'},
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
  {value: '90', label: '90 days'},
];
const SIZES = ['10', '25', '50', '100'] as const;

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);

/** Every homepage "Call me now" request, a page at a time. Filters live in the URL, so a view can be shared. */
export const DemoCalls = () => {
  const [params, setParams] = useSearchParams();
  const status = pick(params.get('status'), STATUS_TABS.map((t) => t.value), 'all');
  const range = pick(params.get('range'), RANGES.map((r) => r.value), 'all');
  const size = pick(params.get('size'), SIZES, '25');
  const page = Math.max(1, Math.floor(Number(params.get('page')) || 1));
  const q = params.get('q') ?? '';

  const [text, setText] = useState(q);
  const [data, setData] = useState<ListPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState<DemoRequest | null>(null);
  const [view, setView] = useState<DrawerView>('details');
  const show = (r: DemoRequest, v: DrawerView) => {
    setView(v);
    setOpen(r);
  };
  const seq = useRef(0);

  /** Changes filters; any change but the page itself goes back to page 1. */
  const update = useCallback(
    (next: Record<string, string | null>) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          for (const [k, v] of Object.entries(next)) {
            if (v === null || v === '' || (k === 'status' && v === 'all') || (k === 'range' && v === 'all') || (k === 'size' && v === '25') || (k === 'page' && v === '1')) p.delete(k);
            else p.set(k, v);
          }
          if (!('page' in next)) p.delete('page');
          return p;
        },
        {replace: true},
      );
    },
    [setParams],
  );

  // Search as you type, without a request per key.
  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({q: text.trim() || null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    const qs = new URLSearchParams({page: String(page), pageSize: size, status, tz: TIME_ZONE});
    if (range !== 'all') qs.set('days', range);
    if (q) qs.set('q', q);
    try {
      const next = await apiFetch<ListPage>(`/admin/demo-calls/requests?${qs}`);
      if (mine !== seq.current) return;
      setData(next);
      setError(null);
      // Past the last page (rows went away, or an old link): go to the last one.
      if (next.total > 0 && page > next.pages) update({page: String(next.pages)});
    } catch (err) {
      if (mine !== seq.current) return;
      setError(err instanceof ApiError ? err.message : 'Could not load demo requests.');
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [page, size, status, range, q, update]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const filtered = !!q || range !== 'all';

  return (
    <div>
      <Link to="/" className="mb-3 inline-flex items-center gap-1.5 text-[13px] text-fg-muted hover:text-fg">
        <ArrowLeft size={14} /> Dashboard
      </Link>
      <PageHeader title="Homepage demo" sub="Every “Call me now” request" />

      <TelnyxAccountCard />

      <Card pad={false}>
        <div className="px-4">
          <Tabs value={status} onChange={(v) => update({status: v})} tabs={STATUS_TABS.map((t) => ({...t, count: data?.counts[t.value]}))} />
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <Input
            icon={<Search size={15} />}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Name, company, email or phone"
            maxLength={100}
            className="min-w-60 flex-1 sm:max-w-sm"
            aria-label="Search requests"
          />
          {text && (
            <IconButton label="Clear search" onClick={() => setText('')}>
              <X size={16} />
            </IconButton>
          )}
          <div className="ml-auto">
            <Select label="Range" value={range} onChange={(v) => update({range: v})} options={RANGES} className="w-32" />
          </div>
        </div>

        {error && (
          <p className="mx-4 mb-3 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
            <AlertTriangle size={14} /> {error}
            <button onClick={() => void load()} className="ml-auto font-medium underline-offset-2 hover:underline">
              Retry
            </button>
          </p>
        )}

        <div className={cx('overflow-x-auto border-t border-line transition-opacity', loading && data && 'opacity-60')}>
          {!data ? (
            <div className="space-y-2 p-4">
              {Array.from({length: 8}, (_, i) => (
                <div key={i} className="h-11 animate-pulse rounded-lg bg-surface-2" />
              ))}
            </div>
          ) : data.items.length === 0 ? (
            <Empty icon={<PhoneIncoming size={18} />} title={filtered || status !== 'all' ? 'Nothing matches' : 'No requests yet'} body={filtered ? 'Try another search or range.' : undefined} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                  <th className="py-2.5 pl-4 font-medium">Visitor</th>
                  <th className="hidden px-3 font-medium md:table-cell">Email</th>
                  <th className="hidden px-3 font-medium lg:table-cell">Phone</th>
                  <th className="px-3 font-medium">Result</th>
                  <th className="pr-4 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((r) => (
                  <tr key={r.id} onClick={() => show(r, 'details')} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                    <td className="max-w-56 py-2.5 pl-4">
                      <div className="truncate font-medium text-fg">{r.name ?? '—'}</div>
                      <div className="truncate text-xs text-fg-subtle">{r.company ?? 'No company'}</div>
                    </td>
                    <td className="hidden max-w-64 truncate px-3 text-fg-body md:table-cell">{r.email ?? '—'}</td>
                    <td className="hidden px-3 whitespace-nowrap text-fg-body tnum lg:table-cell">{r.phone ?? '—'}</td>
                    <td className="px-3">
                      <div className="flex items-center gap-1.5">
                        <DemoResult r={r} />
                        {r.answered && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              show(r, 'transcript');
                            }}
                            className="inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs font-medium text-brand-ink hover:bg-surface-3"
                            aria-label={`Open the transcript of ${r.name ?? 'this call'}`}
                          >
                            <MessageSquareText size={14} /> <span className="hidden sm:inline">Transcript</span>
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="pr-4 text-right text-xs whitespace-nowrap text-fg-subtle" title={dateTime(r.createdAt)}>
                      {timeAgo(r.createdAt)}
                    </td>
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

      <Drawer open={!!open} onClose={() => setOpen(null)} title={open?.name ?? 'Visitor'} sub={open?.company ?? undefined} width={520}>
        {open?.answered && (
          <div className="mb-5">
            <Segmented
              value={view}
              onChange={setView}
              options={[
                {value: 'details', label: 'Details'},
                {value: 'transcript', label: 'Transcript'},
              ]}
            />
          </div>
        )}
        {open && (open.answered && view === 'transcript' ? <DemoTranscript key={open.id} r={open} /> : <Detail r={open} />)}
      </Drawer>
    </div>
  );
};

/** Prev / numbered pages (with gaps) / next. */
export const Pager = ({page, pages, go}: {page: number; pages: number; go: (p: number) => void}) => {
  const list: (number | '…')[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) list.push(p);
    else if (list[list.length - 1] !== '…') list.push('…');
  }
  const btn = 'inline-flex h-8 min-w-8 items-center justify-center rounded-md px-2 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <nav aria-label="Pages" className="flex items-center gap-1">
      <button className={cx(btn, 'hover:bg-surface-3')} disabled={page <= 1} onClick={() => go(page - 1)} aria-label="Previous page">
        <ChevronLeft size={16} />
      </button>
      {list.map((p, i) =>
        p === '…' ? (
          <span key={`gap${i}`} className="px-1 text-fg-subtle">
            …
          </span>
        ) : (
          <button key={p} onClick={() => go(p)} aria-current={p === page ? 'page' : undefined} className={cx(btn, 'tnum', p === page ? 'bg-brand-600 text-white' : 'hover:bg-surface-3')}>
            {p}
          </button>
        ),
      )}
      <button className={cx(btn, 'hover:bg-surface-3')} disabled={page >= pages} onClick={() => go(page + 1)} aria-label="Next page">
        <ChevronRight size={16} />
      </button>
    </nav>
  );
};

const Detail = ({r}: {r: DemoRequest}) => {
  const toast = useToast();
  const copy = (label: string, value: string) => {
    void navigator.clipboard.writeText(value).then(
      () => toast(`${label} copied`),
      () => toast('Could not copy'),
    );
  };
  const row = (label: string, value: ReactNode, copyable?: string | null) => (
    <div className="flex items-start justify-between gap-4 border-b border-line/70 py-2.5 last:border-0">
      <dt className="shrink-0 text-[13px] text-fg-subtle">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5 text-right text-sm text-fg">
        <span className="min-w-0 break-all">{value ?? '—'}</span>
        {copyable && (
          <button onClick={() => copy(label, copyable)} className="shrink-0 rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg" aria-label={`Copy ${label}`}>
            <Copy size={13} />
          </button>
        )}
      </dd>
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <DemoResult r={r} />
        <span className="text-xs text-fg-subtle">{dateTime(r.createdAt)}</span>
      </div>

      <section>
        <h3 className="mb-1 text-xs font-semibold tracking-wide text-fg-subtle uppercase">Contact</h3>
        <dl>
          {row('First name', r.firstName)}
          {row('Last name', r.lastName)}
          {row('Company', r.company)}
          {row('Email', r.email, r.email)}
          {row('Phone', r.phone && <span className="tnum">{r.phone}</span>, r.phone)}
        </dl>
      </section>

      <section>
        <h3 className="mb-1 text-xs font-semibold tracking-wide text-fg-subtle uppercase">Call</h3>
        <dl>
          {row('Requested', dateTime(r.createdAt))}
          {r.outcome !== 'placed' && row('Reason', REASON[r.reason ?? ''] ?? r.reason)}
          {r.outcome === 'placed' && row('Answered', r.answeredAt ? dateTime(r.answeredAt) : r.ended ? 'No' : '—')}
          {r.outcome === 'placed' && row('Ended', r.endedAt ? dateTime(r.endedAt) : 'Not yet')}
          {r.outcome === 'placed' && row('Talk time', r.durationSeconds === null ? '—' : duration(r.durationSeconds))}
          {r.hangupCause && row('Hang-up', HANGUP[r.hangupCause] ?? r.hangupCause)}
          {r.callControlId && row('Telnyx call ID', <span className="font-mono text-xs">{r.callControlId}</span>, r.callControlId)}
          {r.visitorId && row('Visitor ID', <span className="font-mono text-xs">{r.visitorId}</span>)}
        </dl>
      </section>
    </div>
  );
};
