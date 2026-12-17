import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ArrowDownToLine, ArrowRight, ArrowUpFromLine, BarChart3, ChevronDown, Gauge, Inbox, Info, Layers, Loader2, ShieldCheck } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { pathForView } from '../../context/appViews';
import { messageFor } from '../../lib/api';
import { addDays, dayFromIsoDate, displayTimeZone, formatDate, formatDateTime, isoDateOf, startOfDay } from '../../lib/datetime';
import { dayEndIso, dayStartIso } from '../../lib/dayBounds';
import {
  ERROR_NAME,
  FEATURE_NAME,
  MODE_NAME,
  PROVIDER_NAME,
  getAiSettings,
  getAiUsageHistory,
  getAiUsageSummary,
  tokens,
  type AiKeyMode,
  type AiSettingsView,
  type TokenTotals,
  type UsageFilter,
  type UsageHistoryPage,
  type UsageScope,
  type UsageSummary,
} from '../../utils/aiKeysApi';
import { ProviderAvatar, SHORT_PROVIDER, Segmented, StatusPill, inputClass, selectClass } from '../ai/aiUi';
import { Button } from '../common/Button';

/* ─────────────────────────────── Building blocks ─────────────────────────────── */

const Card: React.FC<{ title: string; icon: React.ElementType; aside?: React.ReactNode; className?: string; children: React.ReactNode }> = ({
  title,
  icon: Icon,
  aside,
  className = '',
  children,
}) => (
  <section className={`flex flex-col bg-slate-900/80 border border-slate-800 rounded-2xl ${className}`}>
    <header className="flex flex-wrap items-center justify-between gap-2 px-4 sm:px-5 py-3 border-b border-slate-800/80">
      <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
        <Icon className="w-4 h-4 text-slate-400" aria-hidden />
        {title}
      </h3>
      {aside}
    </header>
    <div className="flex-1 p-4 sm:p-5">{children}</div>
  </section>
);

const Empty: React.FC<{ text: string; icon?: React.ElementType }> = ({ text, icon: Icon = Inbox }) => (
  <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
    <span className="w-10 h-10 rounded-full bg-slate-800/60 flex items-center justify-center">
      <Icon className="w-5 h-5 text-slate-500" aria-hidden />
    </span>
    <p className="text-xs text-slate-500">{text}</p>
  </div>
);

const Spinner: React.FC = () => (
  <div className="flex justify-center py-10">
    <Loader2 className="w-5 h-5 animate-spin text-slate-500" aria-label="Loading" />
  </div>
);

/* ─────────────────────────────────── Page ─────────────────────────────────── */

type RangePreset = '7' | '30' | '90' | 'custom';
type BreakdownTab = 'mode' | 'provider' | 'model' | 'people';

const PAGE_SIZE = 15;

/**
 * AI Usage: the tokens Ask RealtyVA used, as the providers reported them, with which AI the organization runs on
 * (set by an owner in Settings › AI Connection). Everyone sees their own; owners can also see the whole organization.
 */
export const AiUsageView: React.FC = () => {
  const { can } = useAuth();
  const canOrganization = can('organization.read');

  const [scope, setScope] = useState<UsageScope>('me');
  const [preset, setPreset] = useState<RangePreset>('30');
  const today = isoDateOf(Date.now());
  const [fromDate, setFromDate] = useState(isoDateOf(addDays(startOfDay(Date.now()), -29)));
  const [toDate, setToDate] = useState(today);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [history, setHistory] = useState<UsageHistoryPage | null>(null);
  const [page, setPage] = useState(1);
  const [modeFilter, setModeFilter] = useState<AiKeyMode | ''>('');
  const [statusFilter, setStatusFilter] = useState<'SUCCESS' | 'FAILED' | ''>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const filter = useCallback((): UsageFilter | null => {
    const from = dayStartIso(fromDate);
    const end = dayEndIso(toDate);
    if (!from || !end || from > end) return null;
    // The server's "to" is exclusive.
    return { scope, from, to: new Date(new Date(end).getTime() + 1).toISOString(), tz: displayTimeZone() };
  }, [scope, fromDate, toDate]);

  const applyPreset = (p: RangePreset): void => {
    setPreset(p);
    setPage(1);
    if (p === 'custom') return;
    setFromDate(isoDateOf(addDays(startOfDay(Date.now()), -(Number(p) - 1))));
    setToDate(isoDateOf(Date.now()));
  };

  useEffect(() => {
    const f = filter();
    if (!f) {
      setError('Pick a start date on or before the end date.');
      return;
    }
    let live = true;
    setLoading(true);
    setError(null);
    Promise.all([
      getAiUsageSummary(f),
      getAiUsageHistory({ ...f, page, pageSize: PAGE_SIZE, mode: modeFilter || undefined, status: statusFilter || undefined }),
    ])
      .then(([s, h]) => {
        if (!live) return;
        setSummary(s);
        setHistory(h);
      })
      .catch((e) => live && setError(messageFor(e)))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [filter, page, modeFilter, statusFilter]);

  const t = summary?.totals;
  const successRate = t && t.requests > 0 ? Math.round((t.successful / t.requests) * 100) : null;

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto text-slate-100 space-y-5">
      {/* Header */}
      <div className="flex items-center gap-3">
        <span className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500/20 to-emerald-500/5 border border-emerald-500/20 flex items-center justify-center">
          <Gauge className="w-5 h-5 text-emerald-400" aria-hidden />
        </span>
        <div>
          <h2 className="text-lg font-semibold text-white leading-tight">AI Usage</h2>
          <p className="text-xs text-slate-400">Requests and tokens used by Ask RealtyVA.</p>
        </div>
      </div>

      {/* Which AI the organization runs on */}
      <ConnectionStrip />

      {/* Usage */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-white">
          <BarChart3 className="w-4 h-4 text-slate-400" aria-hidden />
          Overview
          {loading && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-500" aria-label="Loading" />}
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          {canOrganization && (
            <Segmented
              label="Whose usage"
              value={scope}
              options={[
                { value: 'me', label: 'Mine' },
                { value: 'organization', label: 'Organization' },
              ]}
              onChange={(v) => {
                setScope(v);
                setPage(1);
              }}
            />
          )}
          <Segmented
            label="Period"
            value={preset}
            options={[
              { value: '7', label: '7 days' },
              { value: '30', label: '30 days' },
              { value: '90', label: '90 days' },
              { value: 'custom', label: 'Custom' },
            ]}
            onChange={applyPreset}
          />
          {preset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="date"
                aria-label="From"
                value={fromDate}
                max={toDate}
                onChange={(e) => {
                  setFromDate(e.target.value);
                  setPage(1);
                }}
                className={`${inputClass} w-auto! h-8! text-xs!`}
              />
              <span className="text-xs text-slate-600">to</span>
              <input
                type="date"
                aria-label="To"
                value={toDate}
                min={fromDate}
                max={today}
                onChange={(e) => {
                  setToDate(e.target.value);
                  setPage(1);
                }}
                className={`${inputClass} w-auto! h-8! text-xs!`}
              />
            </div>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden />
          {error}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Stat icon={Activity} label="AI requests" value={t ? t.requests.toLocaleString('en-US') : '—'} sub={successRate === null ? 'No requests yet' : `${successRate}% succeeded`} />
        <Stat
          icon={ArrowDownToLine}
          label="Input tokens"
          value={t ? tokens(t.inputTokens) : '—'}
          sub={t && t.inputTokens > 0 ? `${Math.round((t.cacheReadTokens / t.inputTokens) * 100)}% served from cache` : 'What the AI read'}
        />
        <Stat icon={ArrowUpFromLine} label="Output tokens" value={t ? tokens(t.outputTokens) : '—'} sub="What the AI wrote" />
        <Stat icon={Layers} label="Total tokens" value={t ? tokens(t.totalTokens) : '—'} sub="Input + output" accent />
      </div>

      {/* Where the tokens went */}
      <TokenBreakdown totals={t ?? null} />

      {/* Trend and breakdown */}
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Daily tokens" icon={BarChart3} className="lg:col-span-2">
          {!summary ? <Spinner /> : <DailyChart summary={summary} fromDate={fromDate} toDate={toDate} />}
        </Card>
        <BreakdownCard summary={summary} organization={scope === 'organization'} />
      </div>

      {/* History, full width */}
      <Card
        title="Recent requests"
        icon={Activity}
        aside={
          <div className="flex gap-2">
            <span className="relative">
              <select
                aria-label="Filter by key"
                value={modeFilter}
                onChange={(e) => {
                  setModeFilter(e.target.value as AiKeyMode | '');
                  setPage(1);
                }}
                className={`${selectClass} w-auto! h-8! text-xs!`}
              >
                <option value="">All keys</option>
                <option value="APP_KEY">{MODE_NAME.APP_KEY}</option>
                <option value="PERSONAL_KEY">{MODE_NAME.PERSONAL_KEY}</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" aria-hidden />
            </span>
            <span className="relative">
              <select
                aria-label="Filter by result"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value as 'SUCCESS' | 'FAILED' | '');
                  setPage(1);
                }}
                className={`${selectClass} w-auto! h-8! text-xs!`}
              >
                <option value="">All results</option>
                <option value="SUCCESS">Succeeded</option>
                <option value="FAILED">Failed</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-500" aria-hidden />
            </span>
          </div>
        }
      >
        {!history ? (
          <Spinner />
        ) : history.items.length === 0 ? (
          <Empty text="No requests in this period." />
        ) : (
          <HistoryTable page={history} organization={scope === 'organization'} />
        )}
        {history && history.totalPages > 1 && (
          <div className="mt-4 flex items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              <span className="text-slate-200 font-medium">{history.total.toLocaleString('en-US')}</span> requests · page {history.page} of {history.totalPages}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="outline" disabled={page <= 1 || loading} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </Button>
              <Button size="sm" variant="outline" disabled={page >= history.totalPages || loading} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>

      <p className="text-2xs text-slate-500 text-center">Token counts are reported by the AI provider and are not charges. Requests with your own key are billed by your provider.</p>
    </div>
  );
};

/** One line on which AI answers the organization, with a link to change it for those who may open Settings. */
const ConnectionStrip: React.FC = () => {
  const { can } = useAuth();
  const [view, setView] = useState<AiSettingsView | null>(null);
  useEffect(() => {
    getAiSettings()
      .then(setView)
      .catch(() => undefined);
  }, []);
  if (!view) return <div className="h-[58px] rounded-2xl border border-slate-800 bg-slate-900/60 animate-pulse" aria-hidden />;

  const own = view.mode === 'PERSONAL_KEY' && view.organizationKey;
  const status = own ? view.organizationKey!.status : view.appKey.available ? 'CONNECTED' : 'ERROR';
  const problem = own && view.organizationKey!.status !== 'CONNECTED' ? view.organizationKey!.statusMessage : null;

  return (
    <div className={`flex flex-wrap items-center gap-3 rounded-2xl border px-4 py-3 ${problem ? 'border-rose-500/30 bg-rose-500/5' : 'border-slate-800 bg-slate-900/80'}`}>
      {own ? (
        <ProviderAvatar provider={view.organizationKey!.provider} size="sm" />
      ) : (
        <span className="w-7 h-7 rounded-lg bg-emerald-500/10 flex items-center justify-center shrink-0">
          <ShieldCheck className="w-4 h-4 text-emerald-400" aria-hidden />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-2 text-sm text-slate-300">
          Powered by <span className="font-semibold text-white">{own ? `${SHORT_PROVIDER[view.organizationKey!.provider]} · your organization's key` : "RealtyVA's AI"}</span>
          <StatusPill status={status} />
          {own && <span className="text-xs text-slate-500 font-mono">{view.organizationKey!.model}</span>}
        </p>
        {problem && <p className="mt-0.5 text-xs text-rose-300">{problem}</p>}
      </div>
      {can('organization.read') ? (
        <Link to={`${pathForView('settings')}?tab=ai-connection`} className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400 hover:text-emerald-300">
          Manage <ArrowRight className="w-3.5 h-3.5" aria-hidden />
        </Link>
      ) : (
        <span className="text-2xs text-slate-500">Set by your organization</span>
      )}
    </div>
  );
};

const Stat: React.FC<{ icon: React.ElementType; label: string; value: string; sub: string; accent?: boolean }> = ({ icon: Icon, label, value, sub, accent }) => (
  <div className={`rounded-2xl border p-4 ${accent ? 'border-emerald-500/25 bg-gradient-to-br from-emerald-500/10 to-transparent' : 'border-slate-800 bg-slate-900/80'}`}>
    <div className="flex items-center justify-between">
      <p className="text-xs font-medium text-slate-400">{label}</p>
      <span className={`w-7 h-7 rounded-lg flex items-center justify-center ${accent ? 'bg-emerald-500/15 text-emerald-300' : 'bg-slate-800/80 text-slate-400'}`}>
        <Icon className="w-3.5 h-3.5" aria-hidden />
      </span>
    </div>
    <p className={`mt-2 text-2xl font-semibold tabular-nums tracking-tight ${accent ? 'text-emerald-300' : 'text-white'}`}>{value}</p>
    <p className="mt-0.5 text-2xs text-slate-500 truncate">{sub}</p>
  </div>
);

/* ─────────────────────────────── Token breakdown ─────────────────────────────── */

type TokenPartKey = 'newInputTokens' | 'cacheWriteTokens' | 'cacheReadTokens' | 'outputTokens';

/** The four parts every token falls in, in the order the bar shows them. Colors checked for color-blind separation on the dark card. */
const TOKEN_PARTS: { key: TokenPartKey; label: string; color: string; what: string; price: string }[] = [
  { key: 'newInputTokens', label: 'New input', color: '#0ea5e9', what: 'Your message, the chat so far and lookup results, read fresh.', price: 'Full input price' },
  { key: 'cacheWriteTokens', label: 'Saved to cache', color: '#8b5cf6', what: 'Instructions and tools stored so the next requests can reuse them.', price: 'Small one-time extra (Anthropic only)' },
  { key: 'cacheReadTokens', label: 'From cache', color: '#10b981', what: "Ask RealtyVA's instructions and tools, reused from earlier requests.", price: 'Up to 90% cheaper than new input' },
  { key: 'outputTokens', label: 'Output', color: '#d97706', what: 'What the AI wrote back.', price: 'Highest price per token' },
];

/**
 * Where the tokens went: one bar split into new input, cache and output, each named with what it is and how
 * it is priced, and why input is far bigger than what was typed. "Saved to cache" shows only when there is any.
 */
const TokenBreakdown: React.FC<{ totals: TokenTotals | null }> = ({ totals }) => {
  const [why, setWhy] = useState(false);
  const total = totals?.totalTokens ?? 0;
  const parts = TOKEN_PARTS.filter((p) => p.key !== 'cacheWriteTokens' || (totals?.cacheWriteTokens ?? 0) > 0);
  const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);
  const label = (n: number) => {
    const v = pct(n);
    return v === 0 ? '0%' : v < 1 ? '<1%' : `${Math.round(v)}%`;
  };

  return (
    <Card
      title="Where the tokens went"
      icon={Layers}
      aside={
        <button
          type="button"
          onClick={() => setWhy((w) => !w)}
          aria-expanded={why}
          className="inline-flex items-center gap-1 text-xs font-medium text-emerald-400 hover:text-emerald-300 cursor-pointer"
        >
          <Info className="w-3.5 h-3.5" aria-hidden />
          Why is input so large?
        </button>
      }
    >
      {why && (
        <div className="mb-4 rounded-xl border border-emerald-500/20 bg-emerald-500/5 px-4 py-3 text-xs leading-relaxed text-slate-300 space-y-1.5">
          <p>
            <span className="font-semibold text-white">The AI doesn't remember anything between requests.</span> So with every request Ask RealtyVA also sends its
            instructions, the tools it can use (leads, follow-ups, calendar…) and the chat so far. Your one line is only a few dozen tokens of that.
          </p>
          <p>
            <span className="font-semibold text-white">One question can take 2–3 requests:</span> one to look something up, one more to answer with what it found.
          </p>
          <p>
            <span className="font-semibold text-white">Most of it repeats,</span> so the provider serves it from its cache at a much lower price. That's the green part
            below: a large input number does not mean a large bill.
          </p>
        </div>
      )}

      {!totals ? (
        <Spinner />
      ) : total === 0 ? (
        <Empty text="No tokens used in this period." icon={Layers} />
      ) : (
        <>
          {/* One stacked bar, 2px gaps between parts */}
          <div className="flex h-3 w-full gap-[2px] overflow-hidden rounded-full bg-slate-800/60" role="img" aria-label={parts.map((p) => `${p.label} ${label(totals[p.key])}`).join(', ')}>
            {parts.map((p) =>
              totals[p.key] > 0 ? (
                <span
                  key={p.key}
                  className="h-full first:rounded-l-full last:rounded-r-full"
                  style={{ width: `${pct(totals[p.key])}%`, minWidth: 3, background: p.color }}
                  title={`${p.label}: ${totals[p.key].toLocaleString('en-US')} (${label(totals[p.key])})`}
                />
              ) : null,
            )}
          </div>

          {/* What each part is */}
          <dl className={`mt-4 grid gap-3 sm:grid-cols-2 ${parts.length === 4 ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
            {parts.map((p) => (
              <div key={p.key} className="rounded-xl border border-slate-800 bg-slate-950/40 p-3">
                <dt className="flex items-center gap-2 text-xs font-medium text-slate-300">
                  <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: p.color }} aria-hidden />
                  {p.label}
                  <span className="ml-auto text-2xs text-slate-500 tabular-nums">{label(totals[p.key])}</span>
                </dt>
                <dd>
                  <p className="mt-1.5 text-lg font-semibold text-white tabular-nums">{totals[p.key].toLocaleString('en-US')}</p>
                  <p className="mt-1 text-2xs leading-relaxed text-slate-400">{p.what}</p>
                  <p className="mt-1 text-2xs font-medium text-slate-500">{p.price}</p>
                </dd>
              </div>
            ))}
          </dl>

          <p className="mt-3 text-2xs text-slate-500 tabular-nums">
            Input {totals.inputTokens.toLocaleString('en-US')} = new {totals.newInputTokens.toLocaleString('en-US')} + from cache {totals.cacheReadTokens.toLocaleString('en-US')}
            {totals.cacheWriteTokens > 0 ? ` + saved to cache ${totals.cacheWriteTokens.toLocaleString('en-US')}` : ''}. As reported by the provider.
          </p>
        </>
      )}
    </Card>
  );
};

/* ──────────────────────────────── Daily chart ──────────────────────────────── */

/**
 * Total tokens per day across the period, one bar a day (days without requests at zero), with a
 * tooltip on hover or focus. One series, so one color and no legend; a hidden table carries the values.
 */
const DailyChart: React.FC<{ summary: UsageSummary; fromDate: string; toDate: string }> = ({ summary, fromDate, toDate }) => {
  const [active, setActive] = useState<number | null>(null);

  const days = useMemo(() => {
    const byDay = new Map(summary.byDay.map((d) => [d.day, d]));
    const start = dayFromIsoDate(fromDate);
    const end = dayFromIsoDate(toDate);
    const out: { day: string; at: number; totalTokens: number; newInputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; outputTokens: number; requests: number }[] = [];
    if (start === null || end === null) return out;
    for (let at = start, i = 0; at <= end && i < 400; at = addDays(at, 1), i++) {
      const day = isoDateOf(at);
      const d = byDay.get(day);
      out.push({
        day,
        at,
        totalTokens: d?.totalTokens ?? 0,
        newInputTokens: d?.newInputTokens ?? 0,
        cacheReadTokens: d?.cacheReadTokens ?? 0,
        cacheWriteTokens: d?.cacheWriteTokens ?? 0,
        outputTokens: d?.outputTokens ?? 0,
        requests: d?.requests ?? 0,
      });
    }
    return out;
  }, [summary.byDay, fromDate, toDate]);

  const max = Math.max(0, ...days.map((d) => d.totalTokens));
  if (max === 0) return <Empty text="No usage in this period." icon={BarChart3} />;

  // A round top for the axis, so its labels read cleanly.
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const gap = days.length > 60 ? 'gap-px' : 'gap-[2px]';
  const labelAt = new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]);
  const shown = active === null ? null : days[active];

  return (
    <div>
      <div className="flex gap-3">
        {/* Y axis */}
        <div className="flex flex-col justify-between h-44 text-2xs text-slate-500 tabular-nums text-right w-10 shrink-0 -mt-1.5 pb-0">
          <span>{tokens(top)}</span>
          <span>{tokens(top / 2)}</span>
          <span>0</span>
        </div>

        <div className="relative flex-1 min-w-0">
          {/* Grid */}
          <div className="absolute inset-x-0 top-0 h-44 flex flex-col justify-between pointer-events-none" aria-hidden>
            <span className="border-t border-dashed border-slate-800" />
            <span className="border-t border-dashed border-slate-800" />
            <span className="border-t border-slate-700" />
          </div>

          {/* Bars */}
          <div className={`relative h-44 flex items-end ${gap}`} role="group" aria-label={`Daily total tokens, highest ${tokens(max)}`} onMouseLeave={() => setActive(null)}>
            {days.map((d, i) => {
              const h = (d.totalTokens / top) * 100;
              return (
                <button
                  key={d.day}
                  type="button"
                  tabIndex={0}
                  aria-label={`${formatDate(d.at, { month: 'short', day: 'numeric' })}: ${d.totalTokens.toLocaleString('en-US')} tokens`}
                  onMouseEnter={() => setActive(i)}
                  onFocus={() => setActive(i)}
                  onBlur={() => setActive(null)}
                  className="group relative flex-1 h-full flex items-end cursor-default focus:outline-none"
                >
                  <span
                    className={`w-full rounded-t-[4px] transition-colors ${active === i ? 'bg-emerald-300' : 'bg-emerald-500/80 group-hover:bg-emerald-400'}`}
                    style={{ height: d.totalTokens > 0 ? `max(${h}%, 2px)` : '0' }}
                  />
                </button>
              );
            })}
          </div>

          {/* Tooltip */}
          {shown && active !== null && (
            <div
              className="absolute -top-2 z-10 -translate-x-1/2 -translate-y-full pointer-events-none rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 shadow-xl whitespace-nowrap"
              style={{ left: `${((active + 0.5) / days.length) * 100}%` }}
            >
              <p className="text-2xs text-slate-400">{formatDate(shown.at, { weekday: 'short', month: 'short', day: 'numeric' })}</p>
              <p className="text-sm font-semibold text-white tabular-nums">{shown.totalTokens.toLocaleString('en-US')} tokens</p>
              <p className="text-2xs text-slate-400 tabular-nums">
                {shown.requests.toLocaleString('en-US')} request{shown.requests === 1 ? '' : 's'}
              </p>
              {shown.totalTokens > 0 && (
                <dl className="mt-1.5 pt-1.5 border-t border-slate-800 space-y-0.5 text-2xs tabular-nums">
                  {TOKEN_PARTS.filter((p) => p.key !== 'cacheWriteTokens' || shown.cacheWriteTokens > 0).map((p) => (
                    <div key={p.key} className="flex items-center justify-between gap-4">
                      <dt className="flex items-center gap-1.5 text-slate-400">
                        <span className="w-2 h-2 rounded-sm" style={{ background: p.color }} aria-hidden />
                        {p.label}
                      </dt>
                      <dd className="text-slate-200">{shown[p.key].toLocaleString('en-US')}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}

          {/* X axis */}
          <div className="relative h-5 mt-1.5 text-2xs text-slate-500" aria-hidden>
            {days.map((d, i) =>
              labelAt.has(i) ? (
                <span
                  key={d.day}
                  className={`absolute top-0 whitespace-nowrap ${i === 0 ? 'left-0' : i === days.length - 1 ? 'right-0' : '-translate-x-1/2'}`}
                  style={i !== 0 && i !== days.length - 1 ? { left: `${((i + 0.5) / days.length) * 100}%` } : undefined}
                >
                  {formatDate(d.at, { month: 'short', day: 'numeric' })}
                </span>
              ) : null,
            )}
          </div>
        </div>
      </div>

      <table className="sr-only">
        <caption>Total tokens per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            <th>Tokens</th>
            <th>Requests</th>
          </tr>
        </thead>
        <tbody>
          {days
            .filter((d) => d.requests > 0)
            .map((d) => (
              <tr key={d.day}>
                <td>{d.day}</td>
                <td>{d.totalTokens}</td>
                <td>{d.requests}</td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
};

/* ──────────────────────────────── Breakdown ──────────────────────────────── */

/** One breakdown at a time behind tabs, so the card stays small. */
const BreakdownCard: React.FC<{ summary: UsageSummary | null; organization: boolean }> = ({ summary, organization }) => {
  const [tab, setTab] = useState<BreakdownTab>('mode');

  let rows: (TokenTotals & { key: string; label: string })[] = [];
  if (summary) {
    if (tab === 'mode') rows = summary.byMode.map((r) => ({ key: r.mode, label: MODE_NAME[r.mode], ...r }));
    else if (tab === 'provider') rows = summary.byProvider.map((r) => ({ key: r.provider, label: SHORT_PROVIDER[r.provider] ?? r.provider, ...r }));
    else if (tab === 'model') rows = summary.byModel.map((r) => ({ key: `${r.provider}:${r.model}`, label: r.model, ...r }));
    else if (organization && summary.byUser) rows = summary.byUser.map((r) => ({ key: r.userId ?? 'former', label: r.name, ...r }));
    else rows = summary.byFeature.map((r) => ({ key: r.feature, label: FEATURE_NAME[r.feature] ?? r.feature, ...r }));
  }
  const total = rows.reduce((n, r) => n + r.totalTokens, 0);

  return (
    <Card title="Breakdown" icon={Layers}>
      <Segmented
        full
        label="Break down by"
        value={tab}
        options={[
          { value: 'mode', label: 'Key' },
          { value: 'provider', label: 'Provider' },
          { value: 'model', label: 'Model' },
          { value: 'people', label: organization ? 'People' : 'Feature' },
        ]}
        onChange={setTab}
      />
      <div className="mt-4">
        {!summary ? (
          <Spinner />
        ) : rows.length === 0 ? (
          <Empty text="No usage in this period." icon={Layers} />
        ) : (
          <ul className="space-y-3.5">
            {rows.slice(0, 8).map((r) => {
              const share = total > 0 ? r.totalTokens / total : 0;
              return (
                <li key={r.key}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="truncate text-xs font-medium text-slate-200">{r.label}</span>
                    <span className="shrink-0 text-xs tabular-nums text-slate-400">
                      <span className="font-semibold text-slate-100">{tokens(r.totalTokens)}</span>
                      <span className="ml-1.5 text-slate-500">{Math.round(share * 100)}%</span>
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 rounded-full bg-slate-800/80 overflow-hidden" aria-hidden>
                    <div className="h-full rounded-full bg-emerald-500/80" style={{ width: `${Math.max(share * 100, r.totalTokens > 0 ? 2 : 0)}%` }} />
                  </div>
                  <p className="mt-1 text-2xs text-slate-500">
                    {r.requests.toLocaleString('en-US')} request{r.requests === 1 ? '' : 's'}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
};

/* ───────────────────────────────── History ───────────────────────────────── */

const HistoryTable: React.FC<{ page: UsageHistoryPage; organization: boolean }> = ({ page, organization }) => {
  // The "Saved to cache" column only when this page has any (OpenAI never reports it).
  const writes = page.items.some((r) => r.cacheWriteTokens > 0);
  return (
  <div className="overflow-x-auto -mx-4 sm:-mx-5 -mt-1">
    <table className="w-full text-xs">
      <thead>
        <tr className="text-left text-2xs uppercase tracking-wider text-slate-500">
          <th className="px-4 sm:px-5 py-2 font-medium">Time</th>
          {organization && <th className="px-3 py-2 font-medium">User</th>}
          <th className="px-3 py-2 font-medium">Model</th>
          <th className="px-3 py-2 font-medium">Key</th>
          <th className="px-3 py-2 font-medium text-right" title="Read fresh, full price">
            New input
          </th>
          <th className="px-3 py-2 font-medium text-right" title="Reused from the provider's cache, much cheaper">
            From cache
          </th>
          {writes && (
            <th className="px-3 py-2 font-medium text-right" title="Stored in the cache for the next requests">
              Saved to cache
            </th>
          )}
          <th className="px-3 py-2 font-medium text-right">Output</th>
          <th className="px-3 py-2 font-medium text-right">Total</th>
          <th className="px-4 sm:px-5 py-2 font-medium text-right">Status</th>
        </tr>
      </thead>
      <tbody>
        {page.items.map((r) => (
          <tr key={r.id} className="border-t border-slate-800/70 hover:bg-slate-800/25 transition-colors">
            <td className="px-4 sm:px-5 py-2.5 whitespace-nowrap text-slate-400">{formatDateTime(r.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
            {organization && <td className="px-3 py-2.5 whitespace-nowrap text-slate-300">{r.user ?? 'Former member'}</td>}
            <td className="px-3 py-2.5 whitespace-nowrap" title={`${PROVIDER_NAME[r.provider] ?? r.provider} · ${FEATURE_NAME[r.feature] ?? r.feature}`}>
              <span className="text-slate-200 font-medium">{r.model}</span>
            </td>
            <td className="px-3 py-2.5 whitespace-nowrap">
              <span
                className={`inline-flex rounded-md px-1.5 py-0.5 text-2xs font-medium ${
                  r.mode === 'PERSONAL_KEY' ? 'bg-sky-500/10 text-sky-300 ring-1 ring-inset ring-sky-500/20' : 'bg-slate-800 text-slate-300 ring-1 ring-inset ring-slate-700'
                }`}
              >
                {r.mode === 'PERSONAL_KEY' ? 'Own key' : 'RealtyVA'}
              </span>
            </td>
            <td className="px-3 py-2.5 text-right tabular-nums text-slate-300">{r.newInputTokens.toLocaleString('en-US')}</td>
            <td className="px-3 py-2.5 text-right tabular-nums text-slate-400">{r.cacheReadTokens ? r.cacheReadTokens.toLocaleString('en-US') : '—'}</td>
            {writes && <td className="px-3 py-2.5 text-right tabular-nums text-slate-400">{r.cacheWriteTokens ? r.cacheWriteTokens.toLocaleString('en-US') : '—'}</td>}
            <td className="px-3 py-2.5 text-right tabular-nums text-slate-300">{r.outputTokens.toLocaleString('en-US')}</td>
            <td className="px-3 py-2.5 text-right tabular-nums font-semibold text-slate-100">{r.totalTokens.toLocaleString('en-US')}</td>
            <td className="px-4 sm:px-5 py-2.5 whitespace-nowrap text-right">
              {r.status === 'SUCCESS' ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-300 font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" aria-hidden />
                  Success
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-rose-300 font-medium">
                  <span className="w-1.5 h-1.5 rounded-full bg-rose-400" aria-hidden />
                  {ERROR_NAME[r.errorCategory ?? ''] ?? 'Failed'}
                </span>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
  );
};
