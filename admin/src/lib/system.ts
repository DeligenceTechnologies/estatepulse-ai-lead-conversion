import {apiFetch} from './api';

/** ok: working. warn: working, needs a look. bad: broken for someone. off: switched off on purpose. */
export type Health = 'ok' | 'warn' | 'bad' | 'off';

export interface Problem {
  severity: 'bad' | 'warn';
  area: 'core' | 'queue' | 'job' | 'service' | 'api' | 'server';
  /** A forecast from a trend: not a problem yet. */
  early?: boolean;
  title: string;
  detail: string;
}

export interface Instance {
  id: string;
  host: string;
  pid: number;
  startedAt: number;
  at: number;
  node: string;
  env: string;
  rssMb: number;
  heapMb: number;
  roles: Record<string, boolean>;
  machine?: Machine;
  now?: HostSample;
}

export interface Machine {
  cpuCount: number;
  cpuModel: string;
  memTotalMb: number;
  diskTotalGb: number | null;
  os: string;
  bootedAt: number;
  ec2: {instanceId: string; instanceType: string | null; availabilityZone: string | null; region: string | null; burstable: boolean} | null;
}

export interface HostSample {
  t: number;
  cpu: number | null;
  procCpu: number | null;
  load1: number;
  load5: number;
  memPct: number;
  memAvailMb: number;
  swapUsedMb: number | null;
  swapTotalMb: number | null;
  diskPct: number | null;
  diskFreeGb: number | null;
  netInKbs: number | null;
  netOutKbs: number | null;
  rssMb: number;
  heapMb: number;
  heapTotalMb: number;
  lagP50: number;
  lagP99: number;
  lagMax: number;
  handles: number;
}

export interface LiveInstance extends Instance {
  state: 'ok' | 'warn' | 'bad';
  findings: Problem[];
  history: HostSample[];
}

export interface TrendPoint {
  t: number;
  dbMs: number | null;
  dbConnections: number | null;
  redisMs: number | null;
  redisMb: number | null;
  waiting: number | null;
  active: number | null;
  delayed: number | null;
  failed: number | null;
}

export const RANGES = [
  {value: '1', label: '1 hour'},
  {value: '6', label: '6 hours'},
  {value: '24', label: '24 hours'},
] as const;
export type Range = (typeof RANGES)[number]['value'];

export interface QueueState {
  name: string;
  label: string;
  purpose: string;
  workerFlag: string;
  state: Health;
  paused: boolean;
  /** Null when Redis does not allow listing clients. */
  workers: number | null;
  workerOnHere: boolean;
  counts: {waiting: number; active: number; delayed: number; failed: number; completed: number} | null;
  oldestWaitingAt: string | null;
  recentFailures: {id: string; name: string; reason: string; at: string | null; attempts: number}[];
  error: string | null;
}

export interface JobState {
  key: string;
  label: string;
  purpose: string;
  everyMs: number;
  enabledHere: boolean;
  lastAt: string | null;
  host: string | null;
  state: Health | 'waiting' | 'unknown';
}

export interface ServiceState {
  key: string;
  label: string;
  state: Health;
  summary: string;
  facts: {label: string; value: string}[];
}

export interface HttpStats {
  available: true;
  requests: number;
  clientErrors: number;
  errors: number;
  errorRate: number;
  avgMs: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  lastHour: {requests: number; errors: number; errorRate: number; p95: number | null};
  series: {at: string; requests: number; errors: number; clientErrors: number; p95: number | null; avgMs: number | null}[];
  failing: {route: string; count: number}[];
}

export interface SystemStatus {
  checkedAt: string;
  overall: 'ok' | 'warn' | 'bad' | 'down';
  /** 0-100: 25 off per broken thing, 8 per thing to look at, 4 per early warning. */
  score: number;
  range: number;
  problems: Problem[];
  trends: TrendPoint[];
  api: {env: string; node: string; uptimeSec: number; instances: {live: LiveInstance[]; stoppedToday: number; restartsLastHour: number}};
  database: {
    state: Health;
    latencyMs: number | null;
    version: string | null;
    sizeBytes: number | null;
    connections: number | null;
    maxConnections: number | null;
    migrations: {tracked: boolean; applied: number; pending: string[]; failed: string[]; checked: boolean; last: {name: string; at: string} | null} | null;
    error: string | null;
  };
  redis: {
    state: Health;
    latencyMs: number | null;
    version: string | null;
    usedBytes: number | null;
    maxBytes: number | null;
    clients: number | null;
    uptimeSec: number | null;
    evictionPolicy: string | null;
    policyOk: boolean;
    error: string | null;
  };
  http: HttpStats | {available: false};
  queues: QueueState[];
  jobs: JobState[];
  services: ServiceState[];
}

const post = <T>(path: string) => apiFetch<T>(path, {method: 'POST'});
const q = (name: string) => `/admin/system/queues/${encodeURIComponent(name)}`;

export const systemApi = {
  retryFailed: (queue: string) => post<{retried: number}>(`${q(queue)}/retry`),
  retryJob: (queue: string, jobId: string) => post<{retried: number}>(`${q(queue)}/jobs/${encodeURIComponent(jobId)}/retry`),
  clearFailed: (queue: string) => post<{removed: number}>(`${q(queue)}/clear-failed`),
  pause: (queue: string) => post<{paused: boolean}>(`${q(queue)}/pause`),
  resume: (queue: string) => post<{paused: boolean}>(`${q(queue)}/resume`),
};

export const HEALTH: Record<Health | 'waiting' | 'unknown', {label: string; tone: 'good' | 'warn' | 'bad' | 'neutral' | 'info'}> = {
  ok: {label: 'Working', tone: 'good'},
  warn: {label: 'Needs a Look', tone: 'warn'},
  bad: {label: 'Broken', tone: 'bad'},
  off: {label: 'Off', tone: 'neutral'},
  waiting: {label: 'No Run Yet', tone: 'info'},
  unknown: {label: 'Unknown', tone: 'neutral'},
};

export const bytes = (n: number | null | undefined) => {
  if (n === null || n === undefined) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 10 || i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
};

/** 15000 → "15 s", 300000 → "5 min", 86400000 → "day". */
export const every = (ms: number) => {
  if (ms < 60_000) return `${Math.round(ms / 1000)} s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)} min`;
  if (ms < 86_400_000) return `${Math.round(ms / 3_600_000)} h`;
  return ms === 86_400_000 ? 'day' : `${Math.round(ms / 86_400_000)} days`;
};

export const ms = (v: number | null | undefined, upperBound = false) =>
  v === null || v === undefined ? '—' : `${upperBound ? '≤ ' : ''}${v >= 1000 ? `${(v / 1000).toFixed(v % 1000 ? 1 : 0)} s` : `${v} ms`}`;
