import {AlertTriangle, ArrowDownLeft, ArrowRightLeft, ArrowUpRight, Ban, Bot, MessageSquare, Mic, Phone, Search, User, X} from 'lucide-react';
import {useEffect, useState} from 'react';
import {Link} from 'react-router-dom';
import {Badge, Card, Empty, IconButton, Input, Segmented, Select, StatusPill, Tabs} from '@/components/ui';
import {TIME_ZONE, type DashboardRange} from '@/lib/dashboard';
import {cx, dateTime, duration, num, timeAgo} from '@/lib/format';
import {CALL_OUTCOME, callOutcomeOf, pick, TEXT_STATUS, TRANSFER_STATUS, type CallLogRow, type MessagingLog, type TextLogRow, type Update} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {Pager} from './DemoCalls';

const KINDS = ['texts', 'calls'] as const;
const TEXT_TABS = [
  {value: 'all', label: 'All'},
  {value: 'delivered', label: 'Delivered'},
  {value: 'failed', label: 'Failed'},
  {value: 'pending', label: 'No receipt yet'},
  {value: 'inbound', label: 'From leads'},
] as const;
const CALL_TABS = [
  {value: 'all', label: 'All'},
  {value: 'connected', label: 'Talked'},
  {value: 'no_answer', label: 'No answer'},
  {value: 'voicemail', label: 'Voicemail'},
  {value: 'failed', label: 'Failed'},
  {value: 'transfer', label: 'Transfers'},
] as const;
const SIZES = ['25', '50', '100'] as const;

const When = ({at}: {at: string}) => (
  <td className="py-3 pl-5 whitespace-nowrap text-fg-muted" title={dateTime(at)}>
    <div className="text-fg-body">{timeAgo(at)}</div>
    <div className="text-[11px] text-fg-subtle">{dateTime(at)}</div>
  </td>
);

const Who = ({row}: {row: TextLogRow | CallLogRow}) => (
  <td className="px-3 py-3">
    <Link to={`/leads/${row.lead.id}`} className="font-medium text-fg hover:underline">
      {row.lead.name ?? 'Unnamed lead'}
    </Link>
    <div className="text-[11px] text-fg-subtle">
      {row.lead.phone && <span className="font-mono">{row.lead.phone}</span>}
      {row.lead.phone && ' · '}
      <Link to={`/organizations/${row.organization.id}`} className="hover:text-fg hover:underline">
        {row.organization.name}
      </Link>
    </div>
  </td>
);

const TextRow = ({r}: {r: TextLogRow}) => {
  const st = TEXT_STATUS[r.status];
  const from =
    r.sender === 'lead' ? (
      <span className="inline-flex items-center gap-1">
        <ArrowDownLeft size={12} /> From lead
      </span>
    ) : r.sender === 'ai' ? (
      <span className="inline-flex items-center gap-1">
        <Bot size={12} /> AI
      </span>
    ) : (
      <span className="inline-flex items-center gap-1">
        <User size={12} /> {r.agentName ?? 'Agent'}
      </span>
    );
  return (
    <tr className="border-t border-line/70 align-top">
      <When at={r.at} />
      <Who row={r} />
      <td className="px-3 py-3 text-xs whitespace-nowrap text-fg-muted">{from}</td>
      <td className="max-w-md px-3 py-3">
        <p className={cx('line-clamp-2 text-[13px]', r.sender === 'lead' ? 'text-fg' : 'text-fg-body')}>{r.preview || <span className="text-fg-subtle italic">(empty)</span>}</p>
      </td>
      <td className="py-3 pr-5">
        <StatusPill tone={st.tone}>{st.label}</StatusPill>
        {r.status === 'failed' && (r.failureReason || r.failureCode) && (
          <div className="mt-1 max-w-[220px] text-[11px] text-bad-ink">
            {r.failureReason}
            {r.failureCode && r.failureCode !== 'send_error' && <span className="ml-1 font-mono text-fg-subtle">({r.failureCode})</span>}
          </div>
        )}
        {r.carrier && <div className="mt-1 text-[11px] text-fg-subtle">{r.carrier}</div>}
      </td>
    </tr>
  );
};

const CallRow = ({r}: {r: CallLogRow}) => {
  const outcome = CALL_OUTCOME[callOutcomeOf(r)] ?? CALL_OUTCOME.unknown;
  return (
    <tr className="border-t border-line/70 align-top">
      <When at={r.at} />
      <Who row={r} />
      <td className="px-3 py-3 text-xs whitespace-nowrap text-fg-muted">
        <span className="inline-flex items-center gap-1">
          {r.direction === 'inbound' ? <ArrowDownLeft size={12} /> : <ArrowUpRight size={12} />}
          {r.direction === 'inbound' ? 'Lead called' : 'AI called'}
        </span>
        <div className="mt-0.5 tnum">{r.durationSeconds ? duration(r.durationSeconds) : '—'}</div>
      </td>
      <td className="max-w-md px-3 py-3">
        {r.summary ? <p className="line-clamp-2 text-[13px] text-fg-body">{r.summary}</p> : <span className="text-xs text-fg-subtle">No summary</span>}
        <div className="mt-1 flex flex-wrap gap-1">
          {r.transferStatus && (
            <Badge tone={r.transferStatus === 'connected' ? 'good' : 'warn'}>
              <ArrowRightLeft size={11} /> {TRANSFER_STATUS[r.transferStatus] ?? r.transferStatus}
            </Badge>
          )}
          {!r.transferStatus && r.handoffRequested && (
            <Badge tone="info">
              <ArrowRightLeft size={11} /> Wanted an agent
            </Badge>
          )}
          {r.dncDetected && (
            <Badge tone="bad">
              <Ban size={11} /> Asked not to be called
            </Badge>
          )}
          {r.hasRecording && (
            <Badge>
              <Mic size={11} /> Recorded
            </Badge>
          )}
        </div>
      </td>
      <td className="py-3 pr-5">
        <StatusPill tone={outcome.tone}>{outcome.label}</StatusPill>
      </td>
    </tr>
  );
};

/** Every text or call in the period, newest first, across organizations (or one, with ?org=). */
export const MessagingLogTab = ({params, update, period, org, refreshKey}: {params: URLSearchParams; update: Update; period: `${DashboardRange}`; org: string | null; refreshKey: number}) => {
  const kind = pick(params.get('kind'), KINDS, 'texts');
  const tabs = kind === 'texts' ? TEXT_TABS : CALL_TABS;
  const status = pick(
    params.get('lstatus'),
    tabs.map((t) => t.value),
    'all',
  );
  const size = pick(params.get('lsize'), SIZES, '25');
  const page = Math.max(1, Math.floor(Number(params.get('lpage')) || 1));
  const q = params.get('lq') ?? '';
  const [text, setText] = useState(q);

  useEffect(() => {
    if (text.trim() === q) return;
    const t = setTimeout(() => update({lq: text.trim() || null, lpage: null}), 300);
    return () => clearTimeout(t);
  }, [text, q, update]);

  const qs = new URLSearchParams({kind, status, days: period, tz: TIME_ZONE, page: String(page), pageSize: size, ...(org ? {org} : {}), ...(q ? {q} : {})});
  const {data, error, loading, reload} = useApiGet<MessagingLog>(`/admin/messaging/log?${qs}`, 'Could not load the log.');
  useEffect(() => {
    if (refreshKey) void reload();
  }, [refreshKey, reload]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  useEffect(() => {
    if (data && page > pages) update({lpage: String(pages)});
  }, [data, page, pages, update]);

  return (
    <Card pad={false}>
      <div className="flex flex-wrap items-center gap-3 px-4 pt-4">
        <Segmented
          value={kind}
          onChange={(v) => update({kind: v, lstatus: null, lpage: null})}
          options={[
            {value: 'texts', label: 'Texts'},
            {value: 'calls', label: 'Calls'},
          ]}
        />
        <Input
          icon={<Search size={15} />}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Lead name, last digits of phone, or organization"
          className="w-full sm:w-80"
          aria-label="Search the log"
        />
        {text && (
          <IconButton label="Clear search" onClick={() => setText('')}>
            <X size={16} />
          </IconButton>
        )}
        <Select value={size} onChange={(v) => update({lsize: v, lpage: null})} options={SIZES.map((s) => ({value: s, label: `${s} per page`}))} label="Rows per page" className="ml-auto w-36" />
      </div>
      <div className="mt-2 px-3">
        <Tabs value={status} onChange={(v) => update({lstatus: v, lpage: null})} tabs={tabs.map((t) => ({value: t.value, label: t.label}))} />
      </div>

      {error && !data ? (
        <Empty icon={<AlertTriangle size={18} />} title="Could not load the log" body={error.message} />
      ) : !data || data.kind !== kind ? (
        <div className="space-y-2 p-4">
          {Array.from({length: 8}, (_, i) => (
            <div key={i} className="h-12 animate-pulse rounded-lg bg-surface-2" />
          ))}
        </div>
      ) : data.rows.length === 0 ? (
        <Empty
          icon={kind === 'texts' ? <MessageSquare size={18} /> : <Phone size={18} />}
          title={q ? 'Nothing matches' : `No ${kind} here in this period`}
          body={q ? 'Search looks at lead names, the last digits of their phone, and organization names.' : undefined}
        />
      ) : (
        <div className={cx('overflow-x-auto', loading && 'opacity-60')}>
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2/60 text-left text-xs text-fg-subtle">
                <th className="py-2.5 pl-5 font-medium">When</th>
                <th className="px-3 font-medium">Lead</th>
                <th className="px-3 font-medium">{kind === 'texts' ? 'From' : 'Call'}</th>
                <th className="px-3 font-medium">{kind === 'texts' ? 'Message' : 'What happened'}</th>
                <th className="pr-5 font-medium">{kind === 'texts' ? 'Status' : 'Outcome'}</th>
              </tr>
            </thead>
            <tbody>{data.kind === 'texts' ? data.rows.map((r) => <TextRow key={r.id} r={r} />) : data.rows.map((r) => <CallRow key={r.id} r={r} />)}</tbody>
          </table>
        </div>
      )}

      {data && data.total > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-5 py-3 text-xs text-fg-subtle">
          <span>
            {num((data.page - 1) * data.pageSize + 1)}–{num(Math.min(data.page * data.pageSize, data.total))} of {num(data.total)} {kind}
          </span>
          {pages > 1 && <Pager page={Math.min(page, pages)} pages={pages} go={(p) => update({lpage: String(p)})} />}
        </div>
      )}
    </Card>
  );
};
