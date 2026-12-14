import {AlertTriangle, CalendarCheck, Clock, Flame, Hand, PauseCircle, PhoneCall, PhoneOff, Search, ShieldAlert, UserSquare2, X} from 'lucide-react';
import {useCallback, useEffect, useState} from 'react';
import {Link, useNavigate, useSearchParams} from 'react-router-dom';
import {Avatar, Badge, Card, Empty, IconButton, Input, PageHeader, Segmented, Select, Tabs} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, date, duration, num, pct, timeAgo} from '@/lib/format';
import {leadStatusLabel, SOURCE_LABEL} from '@/lib/labels';
import type {LeadFlag, LeadListPage, LeadSort, LeadStage, LeadSummary, LeadTemp} from '@/lib/leads';
import {useApiGet} from '@/lib/organizations';
import {Pager} from './DemoCalls';

const STAGES: LeadStage[] = ['all', 'new', 'working', 'booked', 'lost', 'review'];
const TEMPS: {value: LeadTemp; label: string}[] = [
  {value: 'all', label: 'Any temperature'},
  {value: 'hot', label: 'Hot'},
  {value: 'warm', label: 'Warm'},
  {value: 'cold', label: 'Cold'},
];
const FLAGS: {value: LeadFlag; label: string}[] = [
  {value: 'all', label: 'Any state'},
  {value: 'not_contacted', label: 'Not contacted yet'},
  {value: 'callback', label: 'Callback booked'},
  {value: 'taken_over', label: 'Agent took over'},
  {value: 'paused', label: 'Automation paused'},
  {value: 'opted_out', label: 'Opted out'},
];
const SOURCES: {value: string; label: string}[] = [{value: 'all', label: 'Any source'}, ...Object.entries(SOURCE_LABEL).map(([value, label]) => ({value, label}))];
const ADDED: {value: string; label: string}[] = [
  {value: 'all', label: 'Added any time'},
  {value: '7', label: 'Added in 7 days'},
  {value: '30', label: 'Added in 30 days'},
  {value: '90', label: 'Added in 90 days'},
];
const SORTS: {value: LeadSort; label: string}[] = [
  {value: 'newest', label: 'Newest'},
  {value: 'last_contact', label: 'Last contacted'},
  {value: 'score', label: 'Highest score'},
  {value: 'oldest', label: 'Oldest'},
];
const PERIODS: {value: '7' | '30' | '90'; label: string}[] = [
  {value: '7', label: '7 days'},
  {value: '30', label: '30 days'},
  {value: '90', label: '90 days'},
];
const SIZES = ['10', '25', '50', '100'] as const;
const DEFAULTS: Record<string, string> = {stage: 'all', temp: 'all', flag: 'all', source: 'all', added: 'all', sort: 'newest', size: '25', page: '1', period: '30'};

const pick = <T extends string>(v: string | null, allowed: readonly T[], fallback: T): T => (v && (allowed as readonly string[]).includes(v) ? (v as T) : fallback);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STATUS_TONE: Record<string, 'good' | 'warn' | 'bad' | 'info' | 'brand' | 'neutral'> = {
  new: 'info',
  contacting: 'brand',
  engaged: 'brand',
  follow_up: 'warn',
  interested: 'good',
  appointment_requested: 'good',
  appointment_booked: 'good',
  not_interested: 'neutral',
  unresponsive: 'neutral',
  closed: 'neutral',
  invalid: 'bad',
};
export const LeadStatusBadge = ({status}: {status: string}) => <Badge tone={STATUS_TONE[status] ?? 'neutral'}>{leadStatusLabel(status)}</Badge>;

const TEMP_TONE: Record<string, string> = {hot: 'text-bad-ink', warm: 'text-warn-ink', cold: 'text-info-ink'};
export const LeadTemperature = ({t}: {t: string | null}) =>
  t ? (
    <span className={cx('inline-flex items-center gap-1 text-xs font-medium capitalize', TEMP_TONE[t] ?? 'text-fg-muted')}>
      {t === 'hot' && <Flame size={12} />}
      {t}
    </span>
  ) : (
    <span className="text-fg-subtle">—</span>
  );

/** Leads across every customer organization, a page at a time. Filters live in the URL. */
export const Leads = () => {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const stage = pick(params.get('stage'), STAGES, 'all');
  const temp = pick(
    params.get('temp'),
    TEMPS.map((t) => t.value),
    'all',
  );
  const flag = pick(
    params.get('flag'),
    FLAGS.map((f) => f.value),
    'all',
  );
  const source = pick(
    params.get('source'),
    SOURCES.map((s) => s.value),
    'all',
  );
  const added = pick(
    params.get('added'),
    ADDED.map((a) => a.value),
    'all',
  );
  const sort = pick(
    params.get('sort'),
    SORTS.map((s) => s.value),
    'newest',
  );
  const size = pick(params.get('size'), SIZES, '25');
  const period = pick(
    params.get('period'),
    PERIODS.map((p) => p.value),
    '30',
  );
  const org = UUID.test(params.get('org') ?? '') ? params.get('org') : null;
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

  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({q: text.trim() || null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({page: String(page), pageSize: size, stage, temperature: temp, flag, sort});
  if (source !== 'all') qs.set('source', source);
  if (added !== 'all') qs.set('days', added);
  if (org) qs.set('org', org);
  if (q) qs.set('q', q);
  const {data, error, loading, reload} = useApiGet<LeadListPage>(`/admin/leads?${qs}`, 'Could not load leads.');
  const sq = new URLSearchParams({days: period});
  if (org) sq.set('org', org);
  const {data: s} = useApiGet<LeadSummary>(`/admin/leads/summary?${sq}`, 'Could not load the lead numbers.');

  useEffect(() => {
    if (data && data.total > 0 && page > data.pages) update({page: String(data.pages)});
  }, [data, page, update]);

  const from = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const to = data ? Math.min(data.total, data.page * data.pageSize) : 0;
  const filtered = !!q || stage !== 'all' || temp !== 'all' || flag !== 'all' || source !== 'all' || added !== 'all';

  return (
    <>
      <PageHeader
        title="Leads"
        sub={data?.organization ? `Leads of ${data.organization.name}` : 'Every lead across customer organizations. Phone numbers stay masked.'}
        actions={<Segmented value={period} onChange={(v) => update({period: v})} options={PERIODS} />}
      />

      {org && (
        <div className="mb-4 flex items-center gap-2 text-sm">
          <span className="text-fg-muted">Organization:</span>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2 py-1 pr-1.5 pl-3">
            <Link to={`/organizations/${org}`} className="font-medium text-fg hover:underline">
              {data?.organization?.name ?? '…'}
            </Link>
            <IconButton label="Show all organizations" onClick={() => update({org: null})} className="size-6">
              <X size={13} />
            </IconButton>
          </span>
        </div>
      )}

      <div className="mb-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat
          label={`New leads · ${period}d`}
          value={s ? num(s.leads) : '—'}
          delta={s?.changePct ?? undefined}
          hint={s?.changePct === null ? 'No leads the period before' : 'vs the period before'}
          icon={<UserSquare2 size={15} />}
        />
        <Stat label="Reached" value={s?.contactedPct != null ? pct(s.contactedPct, 0) : '—'} hint={s ? `${num(s.contacted)} of ${num(s.leads)} contacted` : undefined} icon={<PhoneCall size={15} />} />
        <Stat
          label="Speed to lead"
          value={s?.medianSecondsToContact != null ? duration(s.medianSecondsToContact) : '—'}
          hint={s?.within60Pct != null ? `${pct(s.within60Pct, 0)} reached within 1 min` : 'Median time to first contact'}
          icon={<Clock size={15} />}
        />
        <Stat
          label="Booked"
          value={s ? num(s.booked) : '—'}
          hint={s ? `${s.bookedPct != null ? pct(s.bookedPct, 0) : '—'} of new leads · ${num(s.hotOpen)} hot open` : undefined}
          icon={<CalendarCheck size={15} />}
        />
      </div>

      <Card pad={false}>
        <div className="px-3">
          <Tabs
            value={stage}
            onChange={(v) => update({stage: v})}
            tabs={[
              {value: 'all', label: 'All', count: data?.counts.all},
              {value: 'new', label: 'New', count: data?.counts.new},
              {value: 'working', label: 'In progress', count: data?.counts.working},
              {value: 'booked', label: 'Booked', count: data?.counts.booked},
              {value: 'lost', label: 'Closed', count: data?.counts.lost},
              {value: 'review', label: 'Needs review', count: data?.counts.review},
            ]}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
          <Input
            icon={<Search size={15} />}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Name, email, phone digits or organization"
            maxLength={100}
            className="w-full sm:w-80"
            aria-label="Search leads"
          />
          {text && (
            <IconButton label="Clear search" onClick={() => setText('')}>
              <X size={16} />
            </IconButton>
          )}
          <div className="flex flex-wrap gap-2 xl:ml-auto">
            <Select label="Temperature" value={temp} onChange={(v) => update({temp: v})} options={TEMPS} className="w-40" />
            <Select label="Source" value={source} onChange={(v) => update({source: v})} options={SOURCES} className="w-40" />
            <Select label="State" value={flag} onChange={(v) => update({flag: v})} options={FLAGS} className="w-44" />
            <Select label="Added" value={added} onChange={(v) => update({added: v})} options={ADDED} className="w-40" />
            <Select label="Sort" value={sort} onChange={(v) => update({sort: v})} options={SORTS} className="w-40" />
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
            <Empty icon={<UserSquare2 size={18} />} title={filtered ? 'Nothing matches' : 'No leads yet'} body={q ? 'Try a name, an email or the last digits of a phone number.' : undefined} />
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                  <th className="py-2.5 pl-4 font-medium">Lead</th>
                  <th className="hidden px-3 font-medium md:table-cell">Organization</th>
                  <th className="px-3 font-medium">Status</th>
                  <th className="hidden px-3 font-medium sm:table-cell">Temp.</th>
                  <th className="hidden px-3 text-right font-medium lg:table-cell">Score</th>
                  <th className="hidden px-3 font-medium xl:table-cell">Source</th>
                  <th className="hidden px-3 font-medium xl:table-cell">Agent</th>
                  <th className="hidden px-3 font-medium lg:table-cell">Last contact</th>
                  <th className="pr-4 text-right font-medium">Added</th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((l) => (
                  <tr key={l.id} onClick={() => nav(`/leads/${l.id}`)} className="cursor-pointer border-t border-line/70 transition-colors hover:bg-surface-2">
                    <td className="max-w-72 py-2.5 pl-4">
                      <div className="flex items-center gap-3">
                        <Avatar name={l.name ?? l.email ?? '?'} size={30} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-fg">{l.name ?? 'No name'}</span>
                            <Flags f={l.flags} />
                          </div>
                          <div className="truncate text-xs text-fg-subtle">{[l.email, l.phone].filter(Boolean).join(' · ') || 'No contact details'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="hidden max-w-52 px-3 md:table-cell">
                      <Link to={`/organizations/${l.organization.id}`} onClick={(e) => e.stopPropagation()} className="block truncate text-fg-body hover:text-brand-ink hover:underline">
                        {l.organization.name}
                      </Link>
                    </td>
                    <td className="px-3">
                      <LeadStatusBadge status={l.status} />
                    </td>
                    <td className="hidden px-3 sm:table-cell">
                      <LeadTemperature t={l.temperature} />
                    </td>
                    <td className="hidden px-3 text-right text-fg tnum lg:table-cell">{l.score != null ? Math.round(l.score) : <span className="text-fg-subtle">—</span>}</td>
                    <td className="hidden max-w-40 truncate px-3 text-fg-muted xl:table-cell">
                      {l.source ? (l.source.name ?? SOURCE_LABEL[l.source.provider] ?? l.source.provider) : 'Added manually'}
                    </td>
                    <td className="hidden max-w-40 truncate px-3 text-fg-body xl:table-cell">{l.agent ?? <span className="text-fg-subtle">Unassigned</span>}</td>
                    <td className="hidden px-3 whitespace-nowrap text-fg-muted lg:table-cell">{l.lastContactAt ? timeAgo(l.lastContactAt) : 'Not yet'}</td>
                    <td className="pr-4 text-right text-xs whitespace-nowrap text-fg-subtle" title={date(l.createdAt)}>
                      {timeAgo(l.createdAt)}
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
              <Select label="Rows per page" value={size} onChange={(v) => update({size: v})} options={SIZES.map((x) => ({value: x, label: `${x} / page`}))} className="h-8 w-28" />
            </div>
            <Pager page={data.page} pages={data.pages} go={(p) => update({page: String(p)})} />
          </div>
        )}
      </Card>
    </>
  );
};

/** Small icons for what is unusual about a lead; the title says what each means. */
const Flags = ({f}: {f: LeadListPage['items'][number]['flags']}) => (
  <span className="flex shrink-0 items-center gap-1 text-fg-subtle">
    {f.optedOut && (
      <span title="Opted out: no calls or texts">
        <PhoneOff size={13} className="text-bad-ink" />
      </span>
    )}
    {f.needsReview && (
      <span title="Needs review">
        <ShieldAlert size={13} className="text-warn-ink" />
      </span>
    )}
    {f.takenOver && (
      <span title="An agent took over the conversation">
        <Hand size={13} />
      </span>
    )}
    {f.callbackAt && (
      <span title={`Callback booked for ${date(f.callbackAt)}`}>
        <Clock size={13} className="text-info-ink" />
      </span>
    )}
    {f.paused && (
      <span title="Automation paused">
        <PauseCircle size={13} />
      </span>
    )}
  </span>
);
