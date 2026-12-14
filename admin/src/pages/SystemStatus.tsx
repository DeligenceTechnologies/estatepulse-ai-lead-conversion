import {
  Activity,
  AlertOctagon,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Cloud,
  Cpu,
  Database,
  Gauge as GaugeIcon,
  HardDrive,
  Layers,
  MemoryStick,
  Network,
  RefreshCw,
  Server,
  Timer,
  TrendingUp,
  Workflow,
  Zap,
} from 'lucide-react';
import {useEffect, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router-dom';
import {BarList, Legend, LineChart, type Series} from '@/components/charts';
import {Badge, Card, CardHeader, Empty, IconButton, KV, PageHeader, Progress, Segmented, Tabs, Toggle} from '@/components/ui';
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
  ok: {icon: CheckCircle2, title: 'All systems working', ring: 'var(--s6)', box: 'border-good/40', ink: 'text-good-ink'},
  warn: {icon: AlertTriangle, title: 'Working, with things to look at', ring: 'var(--s4)', box: 'border-warn/40', ink: 'text-warn-ink'},
  bad: {icon: AlertOctagon, title: 'Something is broken', ring: 'var(--s8)', box: 'border-bad/40', ink: 'text-bad-ink'},
  down: {icon: AlertOctagon, title: 'Core outage', ring: 'var(--s8)', box: 'border-bad/40', ink: 'text-bad-ink'},
} as const;

/** "14:05" for an hour or six; the hour alone for 24 hours. */
const clock = (t: number, range: number) =>
  range <= 6 ? new Date(t).toLocaleTimeString('en-US', {hour: '2-digit', minute: '2-digit', hour12: false}) : new Date(t).toLocaleTimeString('en-US', {hour: 'numeric'});

/** Chart rows from samples: a time label plus the chosen keys, gaps drawn as 0. */
const rows = <T extends {t: number}>(list: T[], keys: (keyof T & string)[], range: number) =>
  list.map((s) => Object.fromEntries([['t', clock(s.t, range)], ...keys.map((k) => [k, typeof s[k] === 'number' ? (s[k] as number) : 0])]) as Record<string, number | string>);

const tone = (v: number | null | undefined, warn: number, bad: number) => (v === null || v === undefined ? 'neutral' : v >= bad ? 'bad' : v >= warn ? 'warn' : 'good');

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
        title="System status"
        sub={data ? `Checked ${timeAgo(data.checkedAt)} · ${data.api.env} · Node ${data.api.node}` : 'Servers, API, database, queues, jobs and third parties, checked live.'}
        actions={
          <>
            <Segmented value={range as Range} onChange={(v) => set('range', v, '6')} options={RANGES.map((r) => ({value: r.value, label: r.label}))} />
            <Toggle checked={auto} onChange={setAuto} label="Refresh every 30 s" />
            <IconButton label="Check now" onClick={() => void reload()}>
              <RefreshCw size={16} className={cx(loading && 'animate-spin')} />
            </IconButton>
          </>
        }
      />

      {error && !data && <Notice tone="bad">{error.status === null || error.status >= 500 ? 'The API is not answering: the server may be down.' : error.message}</Notice>}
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
                {value: 'jobs', label: 'Background jobs', count: count('job')},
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
            <div className="mt-1 text-sm text-fg-body">
              {s.problems.length === 0
                ? 'Servers, API, database, queues and services all look healthy, and no trend points to trouble.'
                : 'Health score from what is wrong now and what the trends point to.'}
            </div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              <Badge tone={bad ? 'bad' : 'neutral'} dot>
                {bad} broken
              </Badge>
              <Badge tone={now.length - bad ? 'warn' : 'neutral'} dot>
                {now.length - bad} to look at
              </Badge>
              <Badge tone={early.length ? 'info' : 'neutral'} dot>
                {early.length} early warning{early.length === 1 ? '' : 's'}
              </Badge>
            </div>
          </div>
        </div>
      </Card>
      <Card className="xl:col-span-2">
        {s.problems.length === 0 ? (
          <div className="flex h-full items-center gap-3 text-sm text-fg-body">
            <CheckCircle2 size={20} className="shrink-0 text-good-ink" />
            Nothing needs attention. Early warnings show up here before they turn into errors: a disk filling up, memory that only grows, a queue backing up, an API getting slower.
          </div>
        ) : (
          <>
            <CardHeader title="Needs attention" sub="Most serious first · early warnings are forecasts from the trends, not errors yet" />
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
                        {p.early && <Badge tone="info">Early warning</Badge>}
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

const Gauge = ({
  label,
  value,
  unit = '%',
  max = 100,
  sub,
  warn,
  bad,
  icon,
}: {
  label: string;
  value: number | null | undefined;
  unit?: string;
  max?: number;
  sub?: ReactNode;
  warn: number;
  bad: number;
  icon: ReactNode;
}) => {
  const t = tone(value, warn, bad);
  const color = t === 'bad' ? 'var(--s8)' : t === 'warn' ? 'var(--s4)' : t === 'good' ? 'var(--s6)' : 'var(--s1)';
  const share = value === null || value === undefined ? 0 : Math.min(1, value / max);
  const arc = Math.PI * 30;
  return (
    <div className="flex flex-col items-center rounded-xl border border-line bg-surface px-3 pb-3 pt-2">
      <div className="flex items-center gap-1.5 self-start text-xs font-medium text-fg-muted">
        {icon}
        {label}
      </div>
      <svg viewBox="0 0 80 46" className="mt-1 w-28" aria-hidden>
        <path d="M10 40 A30 30 0 0 1 70 40" fill="none" stroke="var(--surface-3, #e5e7eb)" strokeWidth="7" strokeLinecap="round" />
        <path
          d="M10 40 A30 30 0 0 1 70 40"
          fill="none"
          stroke={color}
          strokeWidth="7"
          strokeLinecap="round"
          strokeDasharray={arc}
          strokeDashoffset={arc * (1 - share)}
          className="transition-all duration-700"
        />
      </svg>
      <div className="-mt-4 text-xl font-bold text-fg tnum">
        {value === null || value === undefined ? '—' : Math.round(value * 10) / 10}
        <span className="ml-0.5 text-xs font-medium text-fg-subtle">{unit}</span>
      </div>
      {sub && <div className="mt-0.5 text-center text-[11px] text-fg-subtle">{sub}</div>}
    </div>
  );
};

// ------------------------------------------------------------------ overview

const worstState = (xs: string[]): 'ok' | 'warn' | 'bad' => (xs.includes('bad') ? 'bad' : xs.includes('warn') ? 'warn' : 'ok');
const rangeLabel = (h: number) => (h === 1 ? 'hour' : `${h} hours`);
const name = (i: LiveInstance) => i.machine?.ec2?.instanceId ?? `${i.host}:${i.pid}`;
const Collecting = () => <Empty icon={<TrendingUp size={20} />} title="Collecting data" body="A point is recorded every minute; the chart fills in over the next few minutes." />;

/** One chart row per minute with each server's value side by side (c0, c1…). */
function mergeByTime(live: LiveInstance[], key: keyof HostSample, range: number) {
  const byMinute = new Map<number, Record<string, number | string>>();
  live.forEach((i, k) =>
    i.history.forEach((p) => {
      const m = Math.round(p.t / 60_000) * 60_000;
      const row = byMinute.get(m) ?? {t: clock(m, range)};
      row[`c${k}`] = typeof p[key] === 'number' ? (p[key] as number) : 0;
      byMinute.set(m, row);
    }),
  );
  return [...byMinute.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => ({...Object.fromEntries(live.map((_, k) => [`c${k}`, 0])), ...r}) as Record<string, number | string>);
}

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
  const serverSeries: Series[] = live.map((i, k) => ({key: `c${k}`, label: name(i), color: Object.values(C)[k % 8]}));
  const cpuRows = mergeByTime(live, 'cpu', s.range);
  const memRows = mergeByTime(live, 'memPct', s.range);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="CPU (busiest server)" value={worst('cpu') === null ? '—' : `${worst('cpu')}%`} hint={`load ${worst('load5') ?? '—'}`} icon={<Cpu size={15} />} />
        <Stat
          label="Memory used"
          value={worst('memPct') === null ? '—' : `${worst('memPct')}%`}
          hint={least('memAvailMb') === null ? undefined : `${num(least('memAvailMb')!)} MB available`}
          icon={<MemoryStick size={15} />}
        />
        <Stat
          label="Disk used"
          value={worst('diskPct') === null ? '—' : `${worst('diskPct')}%`}
          hint={least('diskFreeGb') === null ? undefined : `${least('diskFreeGb')} GB free`}
          icon={<HardDrive size={15} />}
        />
        <Stat label="Event-loop delay p99" value={ms(worst('lagP99'))} hint="how long work waits for the app" icon={<Timer size={15} />} />
        <Stat
          label="API requests (24h)"
          value={h.available ? num(h.requests) : '—'}
          hint={h.available ? `${num(h.lastHour.requests)} in the last hour` : 'No data yet'}
          icon={<Activity size={15} />}
        />
        <Stat
          label="Server errors (24h)"
          value={h.available ? `${(h.errorRate * 100).toFixed(h.errorRate < 0.001 ? 2 : 1)}%` : '—'}
          hint={h.available ? `${num(h.errors)} 5xx · ${num(h.clientErrors)} 4xx` : undefined}
          icon={<AlertTriangle size={15} />}
        />
        <Stat label="Response time p95" value={h.available ? ms(h.p95, true) : '—'} hint={h.available ? `median ${ms(h.p50, true)}` : undefined} icon={<Zap size={15} />} />
        <Stat label="Queued jobs" value={num(waiting)} hint={`${num(failed)} failed kept · ${s.queues.length} queues`} icon={<Layers size={15} />} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="CPU" sub={`Whole machine, % busy · last ${rangeLabel(s.range)}`} right={<Legend series={serverSeries} />} />
          {cpuRows.length > 1 ? <LineChart data={cpuRows} x="t" series={serverSeries} height={200} fmt={(v) => `${v}%`} /> : <Collecting />}
        </Card>
        <Card>
          <CardHeader title="Memory" sub={`Whole machine, % used · last ${rangeLabel(s.range)}`} right={<Legend series={serverSeries} />} />
          {memRows.length > 1 ? <LineChart data={memRows} x="t" series={serverSeries} height={200} fmt={(v) => `${v}%`} /> : <Collecting />}
        </Card>
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Component
          icon={<Server size={16} />}
          title="Servers"
          state={worstState(live.map((i) => i.state))}
          line={`${live.length} running · ${s.api.instances.stoppedToday} restarts today`}
          onClick={() => onOpen('servers')}
        />
        <Component
          icon={<Database size={16} />}
          title="Database & Redis"
          state={s.database.error || s.redis.error ? 'bad' : s.database.state !== 'ok' || s.redis.state !== 'ok' ? 'warn' : 'ok'}
          line={`Postgres ${ms(s.database.latencyMs)} · Redis ${ms(s.redis.latencyMs)}`}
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
          title="Background jobs"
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
      {s.api.instances.stoppedToday > 0 && <p className="text-xs text-fg-subtle">{s.api.instances.stoppedToday} process(es) stopped or restarted in the last 24 hours (deploys and restarts).</p>}
    </div>
  ) : (
    <Card>
      <Empty icon={<Server size={20} />} title="No server has reported" body="Servers report every 30 seconds once they run this version." />
    </Card>
  );

const SERVER_SERIES = {
  cpu: [
    {key: 'cpu', label: 'Machine', color: C.blue},
    {key: 'procCpu', label: 'RealtyVA app', color: C.orange},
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
            <span className="text-base font-semibold text-fg">{ec2 ? ec2.instanceId : i.host}</span>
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
            {ec2 ? `${i.host} · ` : ''}pid {i.pid} · app up {duration((Date.now() - i.startedAt) / 1000)}
            {m ? ` · machine up ${duration((Date.now() - m.bootedAt) / 1000)}` : ''} · Node {i.node.replace(/^v/, '')}
          </div>
        </div>
        <div className="flex flex-wrap gap-1">
          {Object.entries(i.roles).map(([role, on]) => (
            <Badge key={role} tone={on ? 'good' : 'neutral'} title={on ? 'This worker runs here' : 'Switched off on this server'}>
              {role}
              {on ? '' : ' off'}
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
        <Gauge label="CPU" icon={<Cpu size={13} />} value={n?.cpu} warn={75} bad={90} sub={`${cores} vCPU · app ${n?.procCpu ?? '—'}%`} />
        <Gauge
          label="Memory"
          icon={<MemoryStick size={13} />}
          value={n?.memPct}
          warn={85}
          bad={95}
          sub={memUsedMb !== null && m ? `${bytes(memUsedMb * 1048576)} of ${bytes(m.memTotalMb * 1048576)}` : undefined}
        />
        <Gauge label="Disk" icon={<HardDrive size={13} />} value={n?.diskPct} warn={85} bad={95} sub={n && n.diskFreeGb !== null ? `${n.diskFreeGb} GB free of ${m?.diskTotalGb ?? '?'}` : undefined} />
        <Gauge
          label="Swap"
          icon={<Layers size={13} />}
          value={n?.swapTotalMb ? Math.round((100 * (n.swapUsedMb ?? 0)) / n.swapTotalMb) : n?.swapTotalMb === 0 ? 0 : null}
          warn={25}
          bad={50}
          sub={n?.swapTotalMb ? `${n.swapUsedMb} of ${n.swapTotalMb} MB` : 'no swap'}
        />
        <Gauge label="Load (5 min)" icon={<GaugeIcon size={13} />} value={n?.load5} unit="" max={cores * 2} warn={cores * 1.2} bad={cores * 2} sub={`${cores} = all CPUs busy`} />
        <Gauge label="Event loop p99" icon={<Timer size={13} />} value={n?.lagP99} unit="ms" max={1000} warn={200} bad={1000} sub={`app ${n?.rssMb ?? '—'} MB · ${n?.handles ?? '—'} handles`} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        <MiniChart title="CPU %" series={SERVER_SERIES.cpu} data={rows(h, ['cpu', 'procCpu'], range)} fmt={(v) => `${v}%`} />
        <MiniChart title="Machine memory %" series={SERVER_SERIES.mem} data={rows(h, ['memPct'], range)} fmt={(v) => `${v}%`} />
        <MiniChart title="App memory (MB)" series={SERVER_SERIES.app} data={rows(h, ['rssMb', 'heapMb'], range)} fmt={(v) => `${v} MB`} />
        <MiniChart title="Network (KB/s)" series={SERVER_SERIES.net} data={rows(h, ['netInKbs', 'netOutKbs'], range)} fmt={(v) => `${v} KB/s`} />
        <MiniChart title="Event-loop delay (ms)" series={SERVER_SERIES.lag} data={rows(h, ['lagP99', 'lagP50'], range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Load" series={SERVER_SERIES.load} data={h.map((p) => ({t: clock(p.t, range), load1: p.load1, cores}))} fmt={(v) => String(v)} />
      </div>

      {m && (
        <dl className="mt-4 grid gap-x-8 gap-y-0.5 border-t border-line pt-3 md:grid-cols-2 xl:grid-cols-3">
          <KV k="Processor">{m.cpuModel}</KV>
          <KV k="Operating system">{m.os}</KV>
          <KV k="Region">{ec2?.region ?? (ec2 ? '—' : 'Not on EC2')}</KV>
          <KV k="Memory">{bytes(m.memTotalMb * 1048576)}</KV>
          <KV k="Disk">{m.diskTotalGb ? `${m.diskTotalGb} GB` : '—'}</KV>
          <KV k="Last report">{timeAgo(new Date(i.at).toISOString())}</KV>
        </dl>
      )}
    </Card>
  );
};

const MiniChart = ({title, series, data, fmt}: {title: string; series: Series[]; data: Record<string, number | string>[]; fmt: (v: number) => string}) => (
  <div className="rounded-xl border border-line p-3">
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-sm font-medium text-fg">{title}</span>
      <Legend series={series} className="!text-[11px]" />
    </div>
    {data.length > 1 ? <LineChart data={data} x="t" series={series} height={150} fmt={fmt} area={series.length === 1} /> : <p className="py-10 text-center text-xs text-fg-subtle">Collecting data…</p>}
  </div>
);

// ------------------------------------------------------------------ API

const Api = ({s}: {s: Status}) => {
  const h = s.http;
  if (!h.available || h.requests === 0)
    return (
      <Card>
        <Empty icon={<Activity size={20} />} title="No traffic recorded yet" body="Counts start when the server runs this version and are kept for 25 hours." />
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
  const ok = h.requests - h.errors - h.clientErrors;
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Requests (24h)" value={num(h.requests)} hint={`${num(h.lastHour.requests)} in the last hour`} icon={<Activity size={15} />} />
        <Stat label="Successful" value={`${((ok / h.requests) * 100).toFixed(1)}%`} hint={`${num(h.clientErrors)} rejected (4xx)`} icon={<CheckCircle2 size={15} />} />
        <Stat label="Server errors (5xx)" value={num(h.errors)} hint={`${(h.errorRate * 100).toFixed(2)}% · ${num(h.lastHour.errors)} in the last hour`} icon={<AlertTriangle size={15} />} />
        <Stat label="Response time p95" value={ms(h.p95, true)} hint={`median ${ms(h.p50, true)} · p99 ${ms(h.p99, true)}`} icon={<Zap size={15} />} />
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader title="Traffic" sub="Requests per hour, last 24 hours" />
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
          <CardHeader title="Response time" sub="Per hour: 95% of requests answer within (bucket upper bound), and the average" />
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
        <CardHeader title="Failing routes" sub="Server errors (5xx) by route, last 24 hours" />
        {h.failing.length ? (
          <BarList items={h.failing.map((f) => ({label: <span className="font-mono text-xs">{f.route}</span>, value: f.count}))} color={C.red} />
        ) : (
          <Empty icon={<CheckCircle2 size={20} />} title="No server errors" body="No request ended in a 5xx in the last 24 hours." />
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
              <KV k="Answers in">{ms(db.latencyMs)}</KV>
              <KV k="Version">{db.version ?? '—'}</KV>
              <KV k="Size">{bytes(db.sizeBytes)}</KV>
              <KV k="Connections">
                <span className="flex items-center gap-2">
                  <span className="w-24">
                    <Progress value={db.connections ?? 0} max={db.maxConnections ?? 1} />
                  </span>
                  <span className="tnum">
                    {db.connections} / {db.maxConnections}
                  </span>
                </span>
              </KV>
              <KV k="Migrations">
                {!db.migrations?.tracked ? (
                  <span className="text-fg-subtle">Not tracked (no _prisma_migrations table)</span>
                ) : db.migrations.failed.length ? (
                  <span className="text-bad-ink">{db.migrations.failed.length} failed</span>
                ) : db.migrations.pending.length ? (
                  <span className="text-bad-ink">{db.migrations.pending.length} not applied</span>
                ) : (
                  <span>
                    All {num(db.migrations.applied)} applied{db.migrations.last && <span className="text-fg-subtle"> · last {timeAgo(db.migrations.last.at)}</span>}
                  </span>
                )}
              </KV>
            </dl>
          )}
          {db.migrations?.pending.length ? <p className="mt-3 break-all font-mono text-xs text-fg-muted">{db.migrations.pending.join(', ')}</p> : null}
        </Card>
        <Card>
          <CardHeader title="Redis" sub="Job queues, sessions and rate limits" right={<Pill state={r.state} />} />
          {r.error ? (
            <Notice tone="bad">{r.error}</Notice>
          ) : (
            <dl className="space-y-0.5">
              <KV k="Answers in">{ms(r.latencyMs)}</KV>
              <KV k="Version">{r.version ?? '—'}</KV>
              <KV k="Memory">
                {r.maxBytes ? (
                  <span className="flex items-center gap-2">
                    <span className="w-24">
                      <Progress value={r.usedBytes ?? 0} max={r.maxBytes} />
                    </span>
                    <span className="tnum">
                      {bytes(r.usedBytes)} / {bytes(r.maxBytes)}
                    </span>
                  </span>
                ) : (
                  `${bytes(r.usedBytes)} (no limit set)`
                )}
              </KV>
              <KV k="Clients connected">{num(r.clients ?? 0)}</KV>
              <KV k="Eviction policy">
                <span className={cx(!r.policyOk && 'text-warn-ink')}>
                  {r.evictionPolicy ?? '—'}
                  {!r.policyOk && ' (should be noeviction)'}
                </span>
              </KV>
              <KV k="Up for">{r.uptimeSec ? duration(r.uptimeSec) : '—'}</KV>
            </dl>
          )}
        </Card>
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-2 2xl:grid-cols-4">
        <MiniChart title="Database response (ms)" series={[{key: 'dbMs', label: 'ms', color: C.blue}]} data={rows(t, ['dbMs'], s.range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Database connections" series={[{key: 'dbConnections', label: 'open', color: C.violet}]} data={rows(t, ['dbConnections'], s.range)} fmt={(v) => String(v)} />
        <MiniChart title="Redis response (ms)" series={[{key: 'redisMs', label: 'ms', color: C.orange}]} data={rows(t, ['redisMs'], s.range)} fmt={(v) => `${v} ms`} />
        <MiniChart title="Redis memory (MB)" series={[{key: 'redisMb', label: 'MB', color: C.teal}]} data={rows(t, ['redisMb'], s.range)} fmt={(v) => `${v} MB`} />
      </div>
      <Card className="mt-4">
        <CardHeader title="Job backlog" sub={`Jobs waiting, running and failed across all queues · last ${rangeLabel(s.range)}`} />
        {t.length > 1 ? (
          <LineChart
            data={rows(t, ['waiting', 'active', 'failed'], s.range)}
            x="t"
            series={[
              {key: 'waiting', label: 'Waiting', color: C.amber},
              {key: 'active', label: 'Running', color: C.blue},
              {key: 'failed', label: 'Failed (kept)', color: C.red},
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
    <Card>
      <CardHeader title="Network" right={<Network size={16} className="text-fg-subtle" />} />
      <p className="text-sm text-fg-body">Each server's traffic in and out is on the Servers tab.</p>
    </Card>
  </div>
);
