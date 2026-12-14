import { hostname } from 'node:os';
import { hostInfo, sampleHost, type HostInfo, type HostSample } from './host-metrics';
import type { NextFunction, Request, Response } from 'express';
import type Redis from 'ioredis';

/**
 * What the admin console's System status reads about the running servers, kept in Redis so every
 * instance (API and workers) reports to one place:
 *
 * - heartbeats: each background runner says "I ran" on every pass (heartbeat('followup', pollMs)).
 * - instances: each process says it is alive every 30 s, with its role switches and memory.
 * - http: requests, 4xx/5xx and a latency histogram per 5 minutes, for the last 25 hours.
 * - metrics:<instance>: the machine and process every minute (CPU, memory, disk, network, event loop), 24 hours.
 * - history: one shared sample a minute from whichever instance takes the lock (database, Redis, queues), 24 hours.
 *
 * Nothing here may slow a request or fail one: counters are kept in memory and written in one
 * pipeline every 30 s, and every Redis error is swallowed. Without a Redis client attached (tests,
 * scripts) every call is a no-op.
 */

export interface Heartbeat {
  at: number;
  everyMs: number;
  host: string;
  pid: number;
}

export interface InstanceInfo {
  id: string;
  host: string;
  pid: number;
  startedAt: number;
  at: number;
  node: string;
  env: string;
  rssMb: number;
  heapMb: number;
  /** The worker switches of this process (from its environment). */
  roles: Record<string, boolean>;
  machine?: HostInfo;
  now?: HostSample;
}

/** One minute of the shared probe: numbers keyed by name (dbMs, dbConnections, redisMb, waiting, failed…). */
export type GlobalSample = { t: number } & Record<string, number | null>;
type GlobalProbe = () => Promise<Record<string, number | null>>;

/** Upper bounds of the latency buckets, in ms; the last bucket is everything slower. */
export const LATENCY_BUCKETS_MS = [50, 100, 250, 500, 1000, 2500, 5000];
export const HTTP_BUCKET_MS = 5 * 60_000;
const HTTP_KEEP_SECONDS = 25 * 3600;
const FLUSH_MS = 30_000;
const INSTANCE_TTL_SECONDS = 24 * 3600;
const HISTORY_POINTS = 24 * 60;
const HISTORY_TTL_SECONDS = 25 * 3600;

const HOST = hostname();
const STARTED_AT = Date.now();
const INSTANCE_ID = `${HOST}:${process.pid}`;

let redis: Redis | null = null;
let prefix = 'realtyva';
let flusher: NodeJS.Timeout | null = null;
let lastMinute = 0;
let probe: GlobalProbe | null = null;

/** Sets what the once-a-minute shared sample measures (the admin module registers it). */
export function registerGlobalProbe(fn: GlobalProbe): void {
  probe = fn;
}

export const systemKey = (name: string) => `${prefix}:system:${name}`;

/** Called once with the API's Redis client; starts the 30-second flush. */
export function attachTelemetry(client: Redis, keyPrefix?: string): void {
  redis = client;
  if (keyPrefix) prefix = keyPrefix;
  if (!flusher) {
    flusher = setInterval(() => void flush(), FLUSH_MS);
    flusher.unref?.();
    void flush();
    // A clean stop takes this process off the list at once (a crash drops off after two minutes of silence).
    for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => void forget());
  }
}

async function forget(): Promise<void> {
  if (flusher) clearInterval(flusher);
  await flush();
  await redis?.hdel(systemKey('instances'), INSTANCE_ID).catch(() => undefined);
}

export function telemetryClient(): Redis | null {
  return redis;
}

/** A background runner's "I ran", with how often it means to run (so a late one can be told apart). */
export function heartbeat(name: string, everyMs: number): void {
  if (!redis) return;
  const beat: Heartbeat = { at: Date.now(), everyMs, host: HOST, pid: process.pid };
  redis.hset(systemKey('heartbeats'), name, JSON.stringify(beat)).catch(() => undefined);
}

export async function readHeartbeats(): Promise<Record<string, Heartbeat>> {
  if (!redis) return {};
  const raw = await redis.hgetall(systemKey('heartbeats'));
  return Object.fromEntries(Object.entries(raw).flatMap(([k, v]) => (parse<Heartbeat>(v) ? [[k, parse<Heartbeat>(v)!]] : [])));
}

export async function readInstances(): Promise<InstanceInfo[]> {
  if (!redis) return [];
  const raw = await redis.hgetall(systemKey('instances'));
  const now = Date.now();
  const stale: string[] = [];
  const out: InstanceInfo[] = [];
  for (const [k, v] of Object.entries(raw)) {
    const info = parse<InstanceInfo>(v);
    if (!info || now - info.at > INSTANCE_TTL_SECONDS * 1000) stale.push(k);
    else out.push(info);
  }
  if (stale.length) redis.hdel(systemKey('instances'), ...stale).catch(() => undefined);
  return out.sort((a, b) => b.at - a.at);
}

// ------------------------------------------------------------------ HTTP

interface Bucket {
  n: number;
  e4: number;
  e5: number;
  ms: number;
  h: number[];
  /** "GET /api/leads/:id" -> 5xx count. */
  failing: Map<string, number>;
}

const pending = new Map<number, Bucket>();

/** Express middleware: counts every request by status and time. Health checks and preflights are left out. */
export function requestStats() {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS' || req.path.endsWith('/health')) return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      const slot = Math.floor(Date.now() / HTTP_BUCKET_MS);
      let b = pending.get(slot);
      if (!b) pending.set(slot, (b = { n: 0, e4: 0, e5: 0, ms: 0, h: LATENCY_BUCKETS_MS.map(() => 0).concat(0), failing: new Map() }));
      b.n++;
      b.ms += ms;
      const i = LATENCY_BUCKETS_MS.findIndex((limit) => ms < limit);
      b.h[i === -1 ? LATENCY_BUCKETS_MS.length : i]++;
      if (res.statusCode >= 500) {
        b.e5++;
        // The route's pattern (never the URL itself, which can hold ids and tokens).
        const route = (req as Request & { route?: { path?: string } }).route?.path;
        const name = `${req.method} ${route ? `${req.baseUrl ?? ''}${route}` : '(no route)'}`.slice(0, 120);
        b.failing.set(name, (b.failing.get(name) ?? 0) + 1);
      } else if (res.statusCode >= 400) b.e4++;
    });
    next();
  };
}

async function flush(): Promise<void> {
  if (!redis) return;
  const client = redis;
  const batch = client.pipeline();
  for (const [slot, b] of pending) {
    const key = systemKey(`http:${slot}`);
    batch.hincrby(key, 'n', b.n);
    batch.hincrby(key, 'e4', b.e4);
    batch.hincrby(key, 'e5', b.e5);
    batch.hincrbyfloat(key, 'ms', Math.round(b.ms));
    b.h.forEach((count, i) => count && batch.hincrby(key, `h${i}`, count));
    for (const [route, count] of b.failing) batch.hincrby(key, `r:${route}`, count);
    batch.expire(key, HTTP_KEEP_SECONDS);
  }
  pending.clear();
  const mem = process.memoryUsage();
  const [machine, now] = await Promise.all([hostInfo().catch(() => undefined), sampleHost().catch(() => undefined)]);
  const minute = Math.floor(Date.now() / 60_000);
  const newMinute = minute !== lastMinute;
  if (now && newMinute) {
    const key = systemKey(`metrics:${INSTANCE_ID}`);
    batch.lpush(key, JSON.stringify(now));
    batch.ltrim(key, 0, HISTORY_POINTS - 1);
    batch.expire(key, HISTORY_TTL_SECONDS);
  }
  if (newMinute) lastMinute = minute;
  const info: InstanceInfo = {
    id: INSTANCE_ID,
    host: HOST,
    pid: process.pid,
    startedAt: STARTED_AT,
    at: Date.now(),
    node: process.version,
    env: process.env.NODE_ENV ?? 'development',
    rssMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    roles: {
      email: flag(process.env.EMAIL_WORKER_ENABLED, true),
      calls: flag(process.env.CALL_WORKER_ENABLED, true),
      integrations: flag(process.env.INTEGRATION_WORKER_ENABLED, true),
      slack: flag(process.env.SLACK_WORKER_ENABLED, true),
      followups: flag(process.env.STRATEGY_ENGINE, false),
    },
    machine,
    now,
  };
  batch.hset(systemKey('instances'), INSTANCE_ID, JSON.stringify(info));
  await batch.exec().catch(() => undefined);
  if (newMinute) await sampleGlobal(client, minute).catch(() => undefined);
}

/** The shared minute sample, taken by one instance only (whichever sets the minute's lock first). */
async function sampleGlobal(client: Redis, minute: number): Promise<void> {
  if (!probe) return;
  const won = await client.set(systemKey(`history-lock:${minute}`), INSTANCE_ID, 'EX', 120, 'NX');
  if (won !== 'OK') return;
  const sample: GlobalSample = { t: minute * 60_000, ...(await probe()) };
  await client.multi().lpush(systemKey('history'), JSON.stringify(sample)).ltrim(systemKey('history'), 0, HISTORY_POINTS - 1).expire(systemKey('history'), HISTORY_TTL_SECONDS).exec();
}

/** An instance's minute samples for the last `hours`, oldest first. */
export async function readInstanceHistory(id: string, hours: number): Promise<HostSample[]> {
  if (!redis) return [];
  const raw = await redis.lrange(systemKey(`metrics:${id}`), 0, Math.min(HISTORY_POINTS, hours * 60) - 1);
  return raw.map((v) => parse<HostSample>(v)).filter((v): v is HostSample => !!v).reverse();
}

/** The shared minute samples for the last `hours`, oldest first. */
export async function readGlobalHistory(hours: number): Promise<GlobalSample[]> {
  if (!redis) return [];
  const raw = await redis.lrange(systemKey('history'), 0, Math.min(HISTORY_POINTS, hours * 60) - 1);
  return raw.map((v) => parse<GlobalSample>(v)).filter((v): v is GlobalSample => !!v).reverse();
}

export interface HttpSlot {
  slot: number;
  n: number;
  e4: number;
  e5: number;
  ms: number;
  h: number[];
  failing: Record<string, number>;
}

/** The last `hours` of request counters, one entry per 5 minutes that had traffic. */
export async function readHttp(hours: number): Promise<HttpSlot[]> {
  if (!redis) return [];
  const last = Math.floor(Date.now() / HTTP_BUCKET_MS);
  const slots = Array.from({ length: Math.ceil((hours * 3600_000) / HTTP_BUCKET_MS) }, (_, i) => last - i);
  const batch = redis.pipeline();
  for (const s of slots) batch.hgetall(systemKey(`http:${s}`));
  const results = (await batch.exec()) ?? [];
  return slots.flatMap((slot, i) => {
    const raw = (results[i]?.[1] ?? {}) as Record<string, string>;
    if (!raw.n) return [];
    const failing: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) if (k.startsWith('r:')) failing[k.slice(2)] = Number(v);
    return [
      {
        slot,
        n: Number(raw.n),
        e4: Number(raw.e4 ?? 0),
        e5: Number(raw.e5 ?? 0),
        ms: Number(raw.ms ?? 0),
        h: LATENCY_BUCKETS_MS.map((_, j) => Number(raw[`h${j}`] ?? 0)).concat(Number(raw[`h${LATENCY_BUCKETS_MS.length}`] ?? 0)),
        failing,
      },
    ];
  });
}

/** The upper bound of the bucket the p-th percentile falls in (an estimate, as histograms give). */
export function percentileMs(h: number[], p: number): number | null {
  const total = h.reduce((a, b) => a + b, 0);
  if (!total) return null;
  let seen = 0;
  for (let i = 0; i < h.length; i++) {
    seen += h[i];
    if (seen >= total * p) return LATENCY_BUCKETS_MS[i] ?? LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1] * 2;
  }
  return null;
}

const flag = (v: string | undefined, fallback: boolean) => (v === undefined || v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()));

function parse<T>(v: string): T | null {
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}
