import {Activity, AlertOctagon, AlertTriangle, ArrowRight, CheckCircle2, Cloud, Cpu, Database, HardDrive, Layers, MemoryStick, Server, Timer, TrendingUp, Workflow, Zap} from 'lucide-react';
import {useEffect, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router-dom';
import {Legend, LineChart, type Series} from '@/components/charts';
import {Badge, Button, Card, CardHeader, Empty, KV, PageHeader, Segmented, Tabs, Toggle} from '@/components/ui';
import {Stat} from '@/components/ui/Stat';
import {cx, duration, num, timeAgo} from '@/lib/format';
import {pick} from '@/lib/messaging';
import {useApiGet} from '@/lib/organizations';
import {bytes, ms, RANGES, type HostSample, type LiveInstance, type Problem, type Range, type SystemStatus as Status} from '@/lib/system';
import {Notice} from './NangoForms';
import {Jobs, Pill, Queues} from './SystemTables';

const TABS = ['overview', 'servers', 'api', 'data', 'queues', 'jobs', 'services'] as const;
type Tab = (typeof TABS)[number];
const REFRESH_MS = 30_000;

const C = {blue: 'var(--s1)', orange: 'var(--s2)', teal: 'var(--s3)', amber: 'var(--s4)', pink: 'var(--s5)', green: 'var(--s6)', violet: 'var(--s7)', red: 'var(--s8)'};

const OVERALL = {
  ok: {icon: CheckCircle2, title: 'All Systems Working', ring: 'var(--s6)', box: 'border-good/40', ink: 'text-good-ink'},
  warn: {icon: AlertTriangle, title: 'Working · Needs a Look', ring: 'var(--s4)', box: 'border-warn/40', ink: 'text-warn-ink'},
  bad: {icon: AlertOctagon, title: 'Something Is Broken', ring: 'var(--s8)', box: 'border-bad/40', ink: 'text-bad-ink'},
  down: {icon: AlertOctagon, title: 'Core Outage', ring: 'var(--s8)', box: 'border-bad/40', ink: 'text-bad-ink'},
} as const;

/** "14:05" for an hour or six; the hour alone for 24 hours. */
const clock = (t: number, range: number) =>
  range <= 6 ? new Date(t).toLocaleTimeString('en-US', {hour: '2-digit', minute: '2-digit', hour12: false}) : new Date(t).toLocaleTimeString('en-US', {hour: 'numeric'});

/** Chart rows from samples: a time label plus the chosen keys, gaps drawn as 0. */
const rows = <T extends {t: number}>(list: T[], keys: (keyof T & string)[], range: number) =>
  list.map((s) => Object.fromEntries([['t', clock(s.t, range)], ...keys.map((k) => [k, typeof s[k] === 'number' ? (s[k] as number) : null])]) as Record<string, number | string | null>);

const tone = (v: number | null | undefined, warn: number, bad: number) => (v === null || v === undefined ? 'neutral' : v >= bad ? 'bad' : v >= warn ? 'warn' : 'good');
const pctOf = (a: number | null | undefined, b: number | null | undefined) => (a === null || a === undefined || !b ? null : Math.round((a / b) * 100));

/**
 * Whether RealtyVA is working, and whether it is about to stop: the servers (EC2 CPU, memory, disk,
 * network, event loop), the API's traffic and speed, the database and Redis, the job queues and
 * background jobs, and each third party. Problems come first, then early warnings drawn from the
 * last day's trends. Refreshes every 30 seconds.
 */
export const SystemStatus = () => {
  const [params, setParams] = useSearchParams();
  const tab = pick(params.get('tab'), TABS, 'overview');
  const range = pick(params.get('range'), ['1', '6', '24'] as const, '6');
  const set = (k: string, v: string, fallback: string) =>
    setParams(
      (p) => {
        if (v === fallback) p.delete(k);
        else p.set(k, v);
        return p;
      },
      {replace: true},
    );
  const [auto, setAuto] = useState(true);
  const {data, error, loading, reload} = useApiGet<Status>(`/admin/system?hours=${range}`, 'Could not check the system.');

  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => document.visibilityState === 'visible' && void reload(), REFRESH_MS);
    return () => clearInterval(id);
  }, [auto, reload]);

  const count = (...areas: Problem['area'][]) => data?.problems.filter((p) => areas.includes(p.area)).length || undefined;

  return (
    <>
      <PageHeader
        title="System Status"
        sub={data ? `Checked ${timeAgo(data.checkedAt)} · ${data.api.env}` : 'Checked live'}
        actions={
          <>
            <Segmented value={range as Range} onChange={(v) => set('range', v, '6')} options={RANGES.map((r) => ({value: r.value, label: r.label}))} />
            <span className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Toggle checked={auto} onChange={setAuto} label="Auto Refresh" />
              Auto
            </span>
            <Button loading={loading} onClick={() => void reload()}>
              Check Now
            </Button>
          </>
        }
      />

      {error && !data && <Notice tone="bad">{error.status === null || error.status >= 500 ? 'The API is not answering. The server may be down.' : error.message}</Notice>}
      {error && data && (
        <div className="mb-4">
          <Notice tone="warn">Last check failed · showing results from {timeAgo(data.checkedAt)}.</Notice>
        </div>
      )}
      {!data && !error && (
        <div className="grid gap-4 xl:grid-cols-3">
          <Card className="h-48 animate-pulse xl:col-span-2" children={null} />
          <Card className="h-48 animate-pulse" children={null} />
        </div>
      )}

      {data && (
        <>
          <Hero s={data} onOpen={(t) => set('tab', t, 'overview')} />
          <div className="mt-5">
            <Tabs
              value={tab}
              onChange={(t) => set('tab', t, 'overview')}
              tabs={[
                {value: 'overview', label: 'Overview'},
                {value: 'servers', label: `Servers (${data.api.instances.live.length})`, count: count('server')},
                {value: 'api', label: 'API', count: count('api')},
                {value: 'data', label: 'Database & Redis', count: count('core')},
                {value: 'queues', label: 'Queues', count: count('queue')},
                {value: 'jobs', label: 'Background Jobs', count: count('job')},
                {value: 'services', label: 'Services', count: count('service')},
              ]}
            />
          </div>
          <div className="mt-4">
            {tab === 'overview' && <Overview s={data} onOpen={(t) => set('tab', t, 'overview')} />}
            {tab === 'servers' && <Servers s={data} />}
            {tab === 'api' && <Api s={data} />}
            {tab === 'data' && <DataStores s={data} />}
            {tab === 'queues' && <Queues queues={data.queues} reload={reload} />}
            {tab === 'jobs' && <Jobs jobs={data.jobs} />}
            {tab === 'services' && <Services s={data} />}
          </div>
        </>
      )}
    </>
  );
};

// ------------------------------------------------------------------ hero

const AREA_TAB: Record<Problem['area'], Tab> = {core: 'data', queue: 'queues', job: 'jobs', service: 'services', api: 'api', server: 'servers'};

const Hero = ({s, onOpen}: {s: Status; onOpen: (t: Tab) => void}) => {
  const o = OVERALL[s.overall];
  const now = s.problems.filter((p) => !p.early);
  const early = s.problems.filter((p) => p.early);
  const bad = now.filter((p) => p.severity === 'bad').length;
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Card className={cx('border-2', o.box)}>
        <div className="flex items-center gap-5">
          <ScoreRing score={s.score} color={o.ring} />
          <div className="min-w-0">
            <div className={cx('flex items-center gap-2 text-lg font-semibold', o.ink)}>
              <o.icon size={20} />
              {o.title}
            </div>
            <div className="mt-1 text-sm text-fg-muted">Health score out of 100</div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone={bad ? 'bad' : 'neutral'} dot>
                {bad} broken
              </Badge>
              <Badge tone={now.length - bad ? 'warn' : 'neutral'} dot>
                {now.length - bad} to look at
              </Badge>
              <Badge tone={early.length ? 'info' : 'neutral'} dot>
                {early.length} early
              </Badge>
            </div>
          </div>
        </div>
      </Card>
      <Card className="xl:col-span-2">
        {s.problems.length === 0 ? (
          <div className="flex h-full items-center gap-3 text-sm text-fg-body">
            <CheckCircle2 size={20} className="shrink-0 text-good-ink" />
            Nothing needs attention.
          </div>
        ) : (
          <>
            <CardHeader title="Needs Attention" sub="Most serious first" />
            <ul className="max-h-64 space-y-1.5 overflow-y-auto pr-1">
              {s.problems.map((p, i) => (
                <li key={i}>
                  <button className="group flex w-full items-start gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-surface-2" onClick={() => onOpen(AREA_TAB[p.area])}>
                    {p.early ? (
                      <TrendingUp size={16} className="mt-0.5 shrink-0 text-info-ink" />
                    ) : p.severity === 'bad' ? (
                      <AlertOctagon size={16} className="mt-0.5 shrink-0 text-bad-ink" />
                    ) : (
                      <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warn-ink" />
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium text-fg">
                        {p.title}
                        {p.early && <Badge tone="info">Early</Badge>}
                      </span>
                      {p.detail && <span className="block break-words text-xs text-fg-muted">{p.detail}</span>}
                    </span>
                    <ArrowRight size={14} className="mt-1 shrink-0 text-fg-subtle opacity-0 group-hover:opacity-100" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </Card>
    </div>
  );
};

const ScoreRing = ({score, color}: {score: number; color: string}) => {
  const r = 34;
  const c = 2 * Math.PI * r;
  return (
    <div className="relative h-[88px] w-[88px] shrink-0" role="img" aria-label={`Health score ${score} out of 100`}>
      <svg viewBox="0 0 88 88" className="h-full w-full -rotate-90">
        <circle cx="44" cy="44" r={r} fill="none" stroke="var(--surface-3, #e5e7eb)" strokeWidth="8" />
        <circle
          cx="44"
          cy="44"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - score / 100)}
          className="transition-all duration-700"
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold text-fg tnum">{score}</span>
        <span className="text-[10px] uppercase tracking-wide text-fg-subtle">health</span>
      </div>
    </div>
  );
};

// ------------------------------------------------------------------ gauges

const TONE_INK = {bad: 'text-bad-ink', warn: 'text-warn-ink', good: 'text-fg', neutral: 'text-fg'} as const;

/** One number, coloured when it crosses its warn or bad line. */
const Tile = ({label, value, unit = '%', sub, warn, bad}: {label: string; value: number | null | undefined; unit?: string; sub?: ReactNode; warn: number; bad: number}) => {
  const t = tone(value, warn, bad);
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 py-3">
      <div className="flex items-center justify-between gap-2 text-xs font-medium text-fg-muted">
        {label}
        {t !== 'neutral' && <span className={cx('size-2 rounded-full', t === 'bad' ? 'bg-bad' : t === 'warn' ? 'bg-warn' : 'bg-good')} />}
      </div>
      <div className={cx('mt-1 text-xl font-bold tnum', TONE_INK[t])}>
        {value === null || value === undefined ? '—' : Math.round(value * 10) / 10}
        {value !== null && value !== undefined && unit && <span className="ml-0.5 text-xs font-medium text-fg-subtle">{unit}</span>}
      </div>
      {sub && <div className="mt-0.5 truncate text-[11px] text-fg-subtle">{sub}</div>}
    </div>
  );
};

// ------------------------------------------------------------------ overview

const worstState = (xs: string[]): 'ok' | 'warn' | 'bad' => (xs.includes('bad') ? 'bad' : xs.includes('warn') ? 'warn' : 'ok');
const rangeLabel = (h: number) => (h === 1 ? 'hour' : `${h} hours`);
/** "DELIGENCEs-MacBook-Air.local" → "DELIGENCEs-MacBook-Air"; the EC2 id when there is one. */
const host = (i: LiveInstance) => i.machine?.ec2?.instanceId ?? i.host.replace(/\.(local|localdomain|internal|lan)$/i, '').replace(/\.ec2\.internal$/i, '');
/** Each server's short name; the process id is added only when two run on one machine. */
const names = (live: LiveInstance[]) => live.map((i) => (live.filter((o) => host(o) === host(i)).length > 1 ? `${host(i)} · ${i.pid}` : host(i)));
const Collecting = () => <Empty icon={<TrendingUp size={20} />} title="Collecting Data" body="Fills in over the next few minutes." />;

/** One chart row per minute with each server's value side by side (c0, c1…); a server with no sample that minute is a gap. */
function mergeByTime(live: LiveInstance[], key: keyof HostSample, range: number) {
  const byMinute = new Map<number, Record<string, number | string | null>>();
  live.forEach((i, k) =>
    i.history.forEach((p) => {
      const m = Math.round(p.t / 60_000) * 60_000;
      const row = byMinute.get(m) ?? {t: clock(m, range)};
      row[`c${k}`] = typeof p[key] === 'number' ? (p[key] as number) : null;
      byMinute.set(m, row);
    }),
  );
  return [...byMinute.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => ({...Object.fromEntries(live.map((_, k) => [`c${k}`, null])), ...r}));
}

/** A server chart: title, then one chip per server with its value now, then the lines. */
const ServerChart = ({title, sub, live, metric, range}: {title: string; sub: string; live: LiveInstance[]; metric: 'cpu' | 'memPct'; range: number}) => {
  const label = names(live);
  const series: Series[] = live.map((_, k) => ({key: `c${k}`, label: label[k], color: Object.values(C)[k % 8]}));
  const data = mergeByTime(live, metric, range);
  return (
    <Card>
      <div className="mb-3">
        <h2 className="text-[15px] font-semibold text-fg">{title}</h2>
        <p className="mt-0.5 text-[13px] text-fg-subtle">{sub}</p>
      </div>
      <ul className="mb-3 flex flex-wrap gap-2">
        {live.map((i, k) => {
          const v = i.now?.[metric];
          const t = tone(typeof v === 'number' ? v : null, metric === 'cpu' ? 75 : 85, metric === 'cpu' ? 90 : 95);
          return (
            <li key={i.id} className="flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-[13px]">
              <span className="size-2.5 shrink-0 rounded-[3px]" style={{background: series[k].color}} />
              <span className="min-w-0 truncate text-fg-muted" title={label[k]}>
                {label[k]}
              </span>
              <span className={cx('shrink-0 font-semibold tnum', TONE_INK[t])}>{typeof v === 'number' ? `${Math.round(v)}%` : '—'}</span>
            </li>
          );
        })}
      </ul>
      {data.length > 1 ? <LineChart data={data} x="t" series={series} height={200} yMax={100} fmt={(v) => `${v}%`} /> : <Collecting />}
    </Card>
  );
};

const Overview = ({s, onOpen}: {s: Status; onOpen: (t: Tab) => void}) => {
  const live = s.api.instances.live;
  const worst = (k: keyof HostSample) => {
    const v = live.map((i) => i.now?.[k]).filter((x): x is number => typeof x === 'number');
    return v.length ? Math.max(...v) : null;
  };
  const least = (k: keyof HostSample) => {
    const v = live.map((i) => i.now?.[k]).filter((x): x is number => typeof x === 'number');
    return v.length ? Math.min(...v) : null;
  };
  const h = s.http;
  const failed = s.queues.reduce((a, q) => a + (q.counts?.failed ?? 0), 0);
  const waiting = s.queues.reduce((a, q) => a + (q.counts?.waiting ?? 0), 0);
  const jobsLate = s.jobs.filter((j) => j.state === 'warn' || j.state === 'bad').length;
  const svcBad = s.services.filter((x) => x.state === 'bad' || x.state === 'warn').length;

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="CPU" value={worst('cpu') === null ? '—' : `${worst('cpu')}%`} hint={`Busiest server · load ${worst('load5') ?? '—'}`} icon={<Cpu size={15} />} />
        <Stat
          label="Memory"
          value={worst('memPct') === null ? '—' : `${worst('memPct')}%`}
          hint={least('memAvailMb') === null ? undefined : `${num(least('memAvailMb')!)} MB available`}
          icon={<MemoryStick size={15} />}
        />
        <Stat
          label="Disk"
          value={worst('diskPct') === null ? '—' : `${worst('diskPct')}%`}
          hint={least('diskFreeGb') === null ? undefined : `${least('diskFreeGb')} GB free`}
          icon={<HardDrive size={15} />}
        />
        <Stat label="App Delay" value={ms(worst('lagP99'))} hint="Event loop p99" icon={<Timer size={15} />} />
        <Stat label="API Requests (24h)" value={h.available ? num(h.requests) : '—'} hint={h.available ? `${num(h.lastHour.requests)} last hour` : 'No data yet'} icon={<Activity size={15} />} />
        <Stat
          label="Server Errors (24h)"
          value={h.available ? `${(h.errorRate * 100).toFixed(h.errorRate < 0.001 ? 2 : 1)}%` : '—'}
          hint={h.available ? `${num(h.errors)} 5xx · ${num(h.clientErrors)} 4xx` : undefined}
          icon={<AlertTriangle size={15} />}
        />
        <Stat label="Response Time p95" value={h.available ? ms(h.p95, true) : '—'} hint={h.available ? `Median ${ms(h.p50, true)}` : undefined} icon={<Zap size={15} />} />
        <Stat label="Queued Jobs" value={num(waiting)} hint={`${num(failed)} failed`} icon={<Layers size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <ServerChart title="CPU" sub={`% busy · last ${rangeLabel(s.range)}`} live={live} metric="cpu" range={s.range} />
        <ServerChart title="Memory" sub={`% used · last ${rangeLabel(s.range)}`} live={live} metric="memPct" range={s.range} />
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Component
          icon={<Server size={16} />}
          title="Servers"
          state={live.length ? worstState(live.map((i) => i.state)) : 'warn'}
          line={`${live.length} running · ${s.api.instances.stoppedToday} restarts today`}
          onClick={() => onOpen('servers')}
        />
        <Component
          icon={<Database size={16} />}
          title="Database & Redis"
          state={s.database.error || s.redis.error ? 'bad' : s.database.state !== 'ok' || s.redis.state !== 'ok' ? 'warn' : 'ok'}
          line={`Database ${ms(s.database.latencyMs)} · Redis ${ms(s.redis.latencyMs)}`}
          onClick={() => onOpen('data')}
        />
        <Component
          icon={<Layers size={16} />}
          title="Queues"
          state={worstState(s.queues.map((q) => q.state))}
          line={`${num(waiting)} waiting · ${num(failed)} failed`}
          onClick={() => onOpen('queues')}
        />
        <Component
          icon={<Workflow size={16} />}
          title="Background Jobs"
          state={s.jobs.some((j) => j.state === 'bad') ? 'bad' : jobsLate ? 'warn' : 'ok'}
          line={`${s.jobs.filter((j) => j.state === 'ok').length} on time · ${jobsLate} late`}
          onClick={() => onOpen('jobs')}
        />
        <Component
          icon={<Cloud size={16} />}
          title="Services"
          state={s.services.some((x) => x.state === 'bad') ? 'bad' : svcBad ? 'warn' : 'ok'}
          line={`${s.services.filter((x) => x.state === 'ok').length} working · ${s.services.filter((x) => x.state === 'off').length} off`}
          onClick={() => onOpen('services')}
        />
      </div>
    </>
  );
};

const Component = ({icon, title, state, line, onClick}: {icon: ReactNode; title: string; state: 'ok' | 'warn' | 'bad'; line: string; onClick: () => void}) => (
  <button onClick={onClick} className="rounded-xl border border-line bg-surface p-4 text-left transition-colors hover:border-brand-500/50 hover:bg-surface-2">
    <div className="flex items-center justify-between">
      <span className="flex items-center gap-2 font-medium text-fg">
        <span className="text-fg-subtle">{icon}</span>
        {title}
      </span>
      <span className={cx('h-2.5 w-2.5 rounded-full', state === 'ok' ? 'bg-good' : state === 'warn' ? 'bg-warn' : 'bg-bad')} aria-label={state} />
    </div>
    <div className="mt-2 text-xs text-fg-muted">{line}</div>
  </button>
);

// ------------------------------------------------------------------ servers

const Servers = ({s}: {s: Status}) =>
  s.api.instances.live.length ? (
    <div className="space-y-4">
      {s.api.instances.live.map((i) => (
        <ServerCard key={i.id} i={i} range={s.range} />
      ))}
      {s.api.instances.stoppedToday > 0 && <p className="text-xs text-fg-subtle">{s.api.instances.stoppedToday} restarts or deploys in 24 hours.</p>}
    </div>
  ) : (
    <Card>
      <Empty icon={<Server size={20} />} title="No Server Reporting" body="Servers report every 30 seconds." />
    </Card>
  );

const SERVER_SERIES = {
  cpu: [
    {key: 'cpu', label: 'Machine', color: C.blue},
    {key: 'procCpu', label: 'App', color: C.orange},
  ],
  mem: [{key: 'memPct', label: 'Used', color: C.violet}],
  app: [
    {key: 'rssMb', label: 'RSS', color: C.teal},
    {key: 'heapMb', label: 'JS heap', color: C.amber},
  ],
  net: [
    {key: 'netInKbs', label: 'In', color: C.blue},
    {key: 'netOutKbs', label: 'Out', color: C.pink},
  ],
  lag: [
    {key: 'lagP99', label: 'p99', color: C.red},
    {key: 'lagP50', label: 'median', color: C.green},
  ],
  load: [
    {key: 'load1', label: 'Load (1 min)', color: C.amber},
    {key: 'cores', label: 'CPUs', color: C.green},
  ],
} satisfies Record<string, Series[]>;

const ServerCard = ({i, range}: {i: LiveInstance; range: number}) => {
  const n = i.now;
  const m = i.machine;
  const ec2 = m?.ec2;
  const h = i.history;
  const cores = m?.cpuCount ?? 1;
  const memUsedMb = m && n ? m.memTotalMb - n.memAvailMb : null;
  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Server size={18} className="text-fg-subtle" />
            <span className="min-w-0 truncate text-base font-semibold text-fg" title={i.host}>
              {host(i)}
            </span>
            <Pill state={i.state} />
            {ec2 && (
              <Badge tone="brand" title={ec2.burstable ? 'Burstable: CPU above the baseline spends credits' : undefined}>
                EC2 · {ec2.instanceType ?? '?'}
                {ec2.burstable ? ' (burstable)' : ''}
              </Badge>
            )}
            {ec2?.availabilityZone && <Badge>{ec2.availabilityZone}</Badge>}
          </div>
          <div className="mt-1 text-xs text-fg-subtle">
            App up {duration((Date.now() - i.startedAt) / 1000)}
            {m ? ` · machine up ${duration((Date.now() - m.bootedAt) / 1000)}` : ''} · Node {(i.node ?? '').replace(/^v/, '')}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {Object.entries(i.roles ?? {})
            .filter(([, on]) => on)
            .map(([role]) => (
              <Badge key={role} tone="good" title="Runs on this server">
                {role}
              </Badge>
            ))}
        </div>
      </div>

      {i.findings.length > 0 && (
        <div className="mb-4 space-y-1.5">
          {i.findings.map((f, k) => (
            <Notice key={k} tone={f.early ? 'info' : f.severity}>
              <span className="font-semibold">{f.title}</span>
              <span className="block opacity-90">{f.detail}</span>
            </Notice>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
        <Tile label="CPU" value={n?.cpu} warn={75} bad={90} sub={`${cores} vCPU · app ${n?.procCpu ?? '—'}%`} />
        <Tile label="Memory" value={n?.memPct} warn={85} bad={95} sub={memUsedMb !== null && m ? `${bytes(memUsedMb * 1048576)} of ${bytes(m.memTotalMb * 1048576)}` : undefined} />
        <Tile label="Disk" value={n?.diskPct} warn={85} bad={95} sub={n && n.diskFreeGb !== null ? `${n.diskFreeGb} GB free` : undefined} />
        <Tile
          label="Swap"
          value={n?.swapTotalMb ? Math.round((100 * (n.swapUsedMb ?? 0)) / n.swapTotalMb) : n?.swapTotalMb === 0 ? 0 : null}
          warn={25}
          bad={50}
          sub={n?.swapTotalMb ? `${n.swapUsedMb} of ${n.swapTotalMb} MB` : 'No swap'}
        />
        <Tile label="Load (5 min)" value={n?.load5} unit="" warn={cores * 1.2} bad={cores * 2} sub={`${cores} = all CPUs busy`} />
        <Tile label="App Delay" value={n?.lagP99} unit="ms" warn={200} bad={1000} sub={`App ${n?.rssMb ?? '—'} MB`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        <MiniChart title="CPU %" series={SERVER_SERIES.cpu} data={rows(h, ['cpu', 'procCpu'], range)} fmt={(v) => `${v}%`} yMax={100} />
        <MiniChart title="Memory %" series={SERVER_SERIES.mem} data={rows(h, ['memPct'], range)} fmt={(v) => `${v}%`} yMax={100} />
        <MiniChart title="App Memory (MB)" series={SERVER_SERIES.app} data={rows(h, ['rssMb', 'heapMb'], range)} fmt={(v) => `${v} MB`} />
        <MiniChart title="Network (KB/s)" series={SERVER_SERIES.net} data={rows(h, ['netInKbs', 'netOutKbs'], range)} fmt={(v) => `${v} KB/s`} />
        <MiniChart title="App Delay (ms)" series={SERVER_SERIES.lag} data={rows(h, ['lagP99', 'lagP50'], range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Load" series={SERVER_SERIES.load} data={h.map((p) => ({t: clock(p.t, range), load1: p.load1, cores}))} fmt={(v) => String(v)} />
      </div>

      {m && (
        <dl className="mt-4 grid gap-x-8 gap-y-0.5 border-t border-line pt-3 md:grid-cols-2 xl:grid-cols-3">
          <KV k="Processor">{m.cpuModel}</KV>
          <KV k="OS">{m.os}</KV>
          <KV k="Region">{ec2?.region ?? (ec2 ? '—' : 'Not on EC2')}</KV>
          <KV k="Memory">{bytes(m.memTotalMb * 1048576)}</KV>
          <KV k="Disk">{m.diskTotalGb ? `${m.diskTotalGb} GB` : '—'}</KV>
          <KV k="Last Report">{timeAgo(new Date(i.at).toISOString())}</KV>
        </dl>
      )}
    </Card>
  );
};

const MiniChart = ({title, series, data, fmt, yMax}: {title: string; series: Series[]; data: Record<string, number | string | null>[]; fmt: (v: number) => string; yMax?: number}) => (
  <div className="rounded-xl border border-line p-3">
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-sm font-medium text-fg">{title}</span>
      <Legend series={series} className="!text-[11px]" />
    </div>
    {data.length > 1 ? (
      <LineChart data={data} x="t" series={series} height={150} fmt={fmt} area={series.length === 1} yMax={yMax} />
    ) : (
      <p className="py-10 text-center text-xs text-fg-subtle">Collecting data…</p>
    )}
  </div>
);

// ------------------------------------------------------------------ API

const Api = ({s}: {s: Status}) => {
  const h = s.http;
  if (!h.available || h.requests === 0)
    return (
      <Card>
        <Empty icon={<Activity size={20} />} title="No Traffic Yet" body="Requests show here as they come in." />
      </Card>
    );
  const hourly = h.series.map((p) => ({
    t: new Date(p.at).toLocaleTimeString('en-US', {hour: 'numeric'}),
    requests: p.requests,
    errors: p.errors,
    clientErrors: p.clientErrors,
    p95: p.p95 ?? 0,
    avgMs: p.avgMs ?? 0,
  }));
  const ok = Math.max(0, h.requests - h.errors - h.clientErrors);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Requests (24h)" value={num(h.requests)} hint={`${num(h.lastHour.requests)} last hour`} icon={<Activity size={15} />} />
        <Stat label="Successful" value={`${((ok / h.requests) * 100).toFixed(1)}%`} hint={`${num(h.clientErrors)} rejected (4xx)`} icon={<CheckCircle2 size={15} />} />
        <Stat label="Server Errors (5xx)" value={num(h.errors)} hint={`${(h.errorRate * 100).toFixed(2)}% · ${num(h.lastHour.errors)} last hour`} icon={<AlertTriangle size={15} />} />
        <Stat label="Response Time p95" value={ms(h.p95, true)} hint={`Median ${ms(h.p50, true)} · p99 ${ms(h.p99, true)}`} icon={<Zap size={15} />} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Traffic" sub="Per hour · last 24 hours" />
          <LineChart
            data={hourly}
            x="t"
            series={[
              {key: 'requests', label: 'Requests', color: C.blue},
              {key: 'clientErrors', label: '4xx', color: C.amber},
              {key: 'errors', label: '5xx', color: C.red},
            ]}
            height={230}
          />
        </Card>
        <Card>
          <CardHeader title="Response Time" sub="Per hour · p95 and average" />
          <LineChart
            data={hourly}
            x="t"
            series={[
              {key: 'p95', label: 'p95', color: C.violet},
              {key: 'avgMs', label: 'Average', color: C.teal},
            ]}
            height={230}
            fmt={(v) => `${v} ms`}
          />
        </Card>
      </div>
      <Card className="mt-4">
        <CardHeader title="Failing Routes" sub="Server errors (5xx) · last 24 hours" />
        {h.failing.length ? (
          <table className="w-full text-sm">
            <thead className="border-b border-line text-left text-xs text-fg-subtle">
              <tr>
                <th className="py-2 font-medium">Route</th>
                <th className="py-2 text-right font-medium">Errors</th>
                <th className="py-2 text-right font-medium">Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {h.failing.map((f) => (
                <tr key={f.route}>
                  <td className="py-2 pr-3 font-mono text-xs break-all text-fg">{f.route}</td>
                  <td className="py-2 text-right tnum font-semibold text-bad-ink">{num(f.count)}</td>
                  <td className="py-2 text-right tnum text-fg-muted">{h.errors ? `${pctOf(f.count, h.errors)}%` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty icon={<CheckCircle2 size={20} />} title="No Server Errors" body="Nothing failed in 24 hours." />
        )}
      </Card>
    </>
  );
};

// ------------------------------------------------------------------ database & redis

const DataStores = ({s}: {s: Status}) => {
  const db = s.database;
  const r = s.redis;
  const t = s.trends;
  return (
    <>
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Database" sub="PostgreSQL" right={<Pill state={db.state} />} />
          {db.error ? (
            <Notice tone="bad">{db.error}</Notice>
          ) : (
            <dl className="space-y-0.5">
              <KV k="Response">{ms(db.latencyMs)}</KV>
              <KV k="Version">{db.version ?? '—'}</KV>
              <KV k="Size">{bytes(db.sizeBytes)}</KV>
              <KV k="Connections">
                <span
                  className={cx(
                    'tnum',
                    tone(pctOf(db.connections, db.maxConnections), 80, 95) === 'bad' ? 'text-bad-ink' : tone(pctOf(db.connections, db.maxConnections), 80, 95) === 'warn' && 'text-warn-ink',
                  )}
                >
                  {db.connections ?? '—'} of {db.maxConnections ?? '—'}
                  {pctOf(db.connections, db.maxConnections) !== null && <span className="text-fg-subtle"> · {pctOf(db.connections, db.maxConnections)}%</span>}
                </span>
              </KV>
              <KV k="Migrations">
                {!db.migrations?.tracked ? (
                  <span className="text-fg-subtle">Not tracked</span>
                ) : db.migrations.failed.length ? (
                  <span className="text-bad-ink">{db.migrations.failed.length} failed</span>
                ) : db.migrations.pending.length ? (
                  <span className="text-bad-ink">{db.migrations.pending.length} not applied</span>
                ) : (
                  <span>
                    All {num(db.migrations.applied)} applied{db.migrations.last && <span className="text-fg-subtle"> · {timeAgo(db.migrations.last.at)}</span>}
                  </span>
                )}
              </KV>
            </dl>
          )}
          {db.migrations?.pending.length ? <p className="mt-3 break-all font-mono text-xs text-fg-muted">{db.migrations.pending.join(', ')}</p> : null}
        </Card>
        <Card>
          <CardHeader title="Redis" sub="Queues and sessions" right={<Pill state={r.state} />} />
          {r.error ? (
            <Notice tone="bad">{r.error}</Notice>
          ) : (
            <dl className="space-y-0.5">
              <KV k="Response">{ms(r.latencyMs)}</KV>
              <KV k="Version">{r.version ?? '—'}</KV>
              <KV k="Memory">
                {r.maxBytes ? (
                  <span className="tnum">
                    {bytes(r.usedBytes)} of {bytes(r.maxBytes)}
                    <span className="text-fg-subtle"> · {pctOf(r.usedBytes, r.maxBytes)}%</span>
                  </span>
                ) : (
                  `${bytes(r.usedBytes)} · no limit`
                )}
              </KV>
              <KV k="Clients">{num(r.clients ?? 0)}</KV>
              <KV k="Eviction Policy">
                <span className={cx(!r.policyOk && 'text-warn-ink')}>
                  {r.evictionPolicy ?? '—'}
                  {!r.policyOk && ' · use noeviction'}
                </span>
              </KV>
              <KV k="Up For">{r.uptimeSec ? duration(r.uptimeSec) : '—'}</KV>
            </dl>
          )}
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
        <MiniChart title="Database (ms)" series={[{key: 'dbMs', label: 'ms', color: C.blue}]} data={rows(t, ['dbMs'], s.range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Connections" series={[{key: 'dbConnections', label: 'open', color: C.violet}]} data={rows(t, ['dbConnections'], s.range)} fmt={(v) => String(v)} />
        <MiniChart title="Redis (ms)" series={[{key: 'redisMs', label: 'ms', color: C.orange}]} data={rows(t, ['redisMs'], s.range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Redis Memory (MB)" series={[{key: 'redisMb', label: 'MB', color: C.teal}]} data={rows(t, ['redisMb'], s.range)} fmt={(v) => `${v} MB`} />
      </div>
      <Card className="mt-4">
        <CardHeader title="Job Backlog" sub={`All queues · last ${rangeLabel(s.range)}`} />
        {t.length > 1 ? (
          <LineChart
            data={rows(t, ['waiting', 'active', 'failed'], s.range)}
            x="t"
            series={[
              {key: 'waiting', label: 'Waiting', color: C.amber},
              {key: 'active', label: 'Running', color: C.blue},
              {key: 'failed', label: 'Failed', color: C.red},
            ]}
            height={200}
          />
        ) : (
          <Collecting />
        )}
      </Card>
    </>
  );
};

// ------------------------------------------------------------------ services

const Services = ({s}: {s: Status}) => (
  <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
    {s.services.map((svc) => (
      <Card key={svc.key}>
        <CardHeader title={svc.label} right={<Pill state={svc.state} />} />
        <p className="text-sm text-fg-body">{svc.summary}</p>
        {svc.facts.length > 0 && (
          <dl className="mt-3 space-y-0.5">
            {svc.facts.map((f) => (
              <KV key={f.label} k={f.label}>
                {f.value}
              </KV>
            ))}
          </dl>
        )}
      </Card>
    ))}
  </div>
);
