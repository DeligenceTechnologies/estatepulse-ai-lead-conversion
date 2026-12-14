import {AlertTriangle, ArrowRight, PhoneIncoming} from 'lucide-react';
import {Link} from 'react-router-dom';
import type {ReactNode} from 'react';
import {BarList} from '@/components/charts';
import {Badge, Card, Empty} from '@/components/ui';
import {useDemoCalls, type DashboardRange, type DemoCallsData} from '@/lib/dashboard';
import {cx, dateTime, duration, money, num, pct, timeAgo} from '@/lib/format';
import {DemoResult, REASON} from './demoCallResult';

/** The homepage "Call me now" demo, which dials on RealtyVA's own Telnyx account. */
export const DemoCallsCard = ({days}: {days: DashboardRange}) => {
  const {data, error} = useDemoCalls(days);

  return (
    <Card pad={false} className="mt-4">
      <div className="flex flex-wrap items-start justify-between gap-3 px-5 pt-4">
        <div>
          <h2 className="flex items-center gap-2 text-[15px] font-semibold text-fg">
            <PhoneIncoming size={16} className="text-fg-muted" /> Homepage demo
          </h2>
          <p className="mt-0.5 text-[13px] text-fg-subtle">Calls on our Telnyx account</p>
        </div>
        {data && (
          <div className="flex items-center gap-2">
            <Link to="/demo-calls" className="text-[13px] font-medium text-fg-muted hover:text-fg">
              View all
            </Link>
            {data.inProgress > 0 && (
              <Badge tone="good" dot>
                {data.inProgress} live
              </Badge>
            )}
            <Badge tone={data.today.placed >= data.today.limit ? 'bad' : data.today.placed >= data.today.limit * 0.8 ? 'warn' : 'neutral'}>
              Today {num(data.today.placed)}/{num(data.today.limit)}
            </Badge>
          </div>
        )}
      </div>

      {error && !data ? (
        <p className="m-5 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2 text-[13px] text-bad-ink">
          <AlertTriangle size={14} /> {error}
        </p>
      ) : !data ? (
        <div className="m-5 h-40 animate-pulse rounded-lg bg-surface-2" />
      ) : (
        <Body d={data} />
      )}
    </Card>
  );
};

const Kpi = ({label, value, sub, title}: {label: string; value: ReactNode; sub?: ReactNode; title?: string}) => (
  <div className="min-w-0 px-5 py-3.5" title={title}>
    <div className="truncate text-xs text-fg-subtle">{label}</div>
    <div className="mt-1 truncate text-xl font-bold tracking-tight text-fg tnum">{value}</div>
    {sub !== undefined && <div className="mt-0.5 truncate text-xs text-fg-subtle">{sub}</div>}
  </div>
);

const Change = ({v}: {v: number | null}) =>
  v === null ? null : (
    <span className={cx('font-semibold tnum', v >= 0 ? 'text-good-ink' : 'text-bad-ink')}>
      {v >= 0 ? '+' : '−'}
      {Math.abs(v).toFixed(0)}%
    </span>
  );

const Body = ({d}: {d: DemoCallsData}) => (
  <>
    {!d.configured && (
      <p className="mx-5 mt-3 flex items-center gap-2 rounded-lg bg-warn-soft px-3 py-2 text-[13px] text-warn-ink">
        <AlertTriangle size={14} /> Demo is off on this server: DEMO_TELNYX_API_KEY is not set.
      </p>
    )}

    <div className="mt-3 grid grid-cols-2 divide-line border-y border-line sm:grid-cols-3 xl:grid-cols-6 xl:divide-x">
      <Kpi label="Requests" value={num(d.requests)} sub={<>{num(d.visitors)} visitors <Change v={d.requestsChangePct} /></>} />
      <Kpi label="Calls placed" value={num(d.placed)} sub={<Change v={d.placedChangePct} />} />
      <Kpi label="Answered" value={num(d.answered)} sub={d.answerRatePct === null ? '—' : pct(d.answerRatePct, 0)} />
      <Kpi label="Avg talk" value={d.avgTalkSeconds === null ? '—' : duration(d.avgTalkSeconds)} />
      <Kpi label="Talk time" value={`${num(d.talkMinutes)} min`} />
      <Kpi
        label="Telnyx balance"
        title={d.balanceError ?? undefined}
        value={d.balance ? money(d.balance.balance, 2) : '—'}
        sub={d.balance ? (d.balance.availableCredit !== null ? `${money(d.balance.availableCredit, 2)} available` : d.balance.currency) : 'Unavailable'}
      />
    </div>

    <div className="grid xl:grid-cols-3">
      <div className="min-w-0 xl:col-span-2 xl:border-r xl:border-line">
        {d.recent.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-fg-subtle">
                  <th className="py-2.5 pl-5 font-medium">Visitor</th>
                  <th className="hidden px-3 font-medium md:table-cell">Contact</th>
                  <th className="px-3 font-medium">Result</th>
                  <th className="pr-5 text-right font-medium">When</th>
                </tr>
              </thead>
              <tbody>
                {d.recent.slice(0, 5).map((r) => (
                  <tr key={r.id} className="border-t border-line/70">
                    <td className="max-w-48 py-2.5 pl-5">
                      <div className="truncate font-medium text-fg">{r.name ?? '—'}</div>
                      <div className="truncate text-xs text-fg-subtle">{r.company ?? 'No company'}</div>
                    </td>
                    <td className="hidden max-w-56 px-3 md:table-cell">
                      <div className="truncate text-fg-body">{r.email ?? '—'}</div>
                      <div className="truncate text-xs text-fg-subtle tnum">{r.phone ?? ''}</div>
                    </td>
                    <td className="px-3">
                      <DemoResult r={r} />
                    </td>
                    <td className="pr-5 text-right text-xs whitespace-nowrap text-fg-subtle" title={dateTime(r.createdAt)}>
                      {timeAgo(r.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Link
              to="/demo-calls"
              className="flex items-center justify-center gap-1.5 border-t border-line/70 py-2.5 text-[13px] font-medium text-brand-ink transition-colors hover:bg-surface-2"
            >
              View all requests <ArrowRight size={14} />
            </Link>
          </div>
        ) : (
          <Empty icon={<PhoneIncoming size={18} />} title="No requests" />
        )}
      </div>
      <div className="border-t border-line p-5 xl:border-t-0">
        <div className="mb-3 text-[13px] font-medium text-fg-muted">Not dialed</div>
        {d.refusedBy.length || d.failed ? (
          <BarList
            color="var(--s4)"
            items={[
              ...d.refusedBy.map((r) => ({label: REASON[r.reason] ?? r.reason, value: r.count})),
              ...(d.failed ? [{label: REASON.dial_failed, value: d.failed, color: 'var(--bad)'}] : []),
            ].sort((a, b) => b.value - a.value)}
          />
        ) : (
          <p className="text-[13px] text-fg-subtle">Every request was dialed.</p>
        )}
      </div>
    </div>
  </>
);
