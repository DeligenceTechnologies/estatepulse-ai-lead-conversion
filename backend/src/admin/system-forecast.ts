import type { HostInfo, HostSample } from '@/common/service/host-metrics';
import type { GlobalSample } from '@/common/service/system-telemetry';

/**
 * Turns the minute samples into what System status shows: chart points, each server's state now, and
 * early warnings, things that are fine today but on their current trend will not be (a disk filling
 * up, memory that only grows, a queue that keeps backing up). Pure functions, so they are easy to check.
 */

export interface Finding {
  severity: 'bad' | 'warn';
  area: 'server' | 'core' | 'queue' | 'api';
  /** True for a forecast: not a problem yet. */
  early: boolean;
  title: string;
  detail: string;
}

const HOUR = 3_600_000;

/** Least-squares line through (t, v): slope per hour, how well it fits (r², 0-1) and the last value. */
export function trend(points: { t: number; v: number | null | undefined }[]) {
  const p = points.filter((x): x is { t: number; v: number } => typeof x.v === 'number' && Number.isFinite(x.v));
  if (p.length < 5) return null;
  const t0 = p[0].t;
  const xs = p.map((x) => (x.t - t0) / HOUR);
  const ys = p.map((x) => x.v);
  const n = p.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) ** 2;
    syy += (ys[i] - my) ** 2;
  }
  if (sxx === 0) return null;
  const slope = sxy / sxx;
  const r2 = syy === 0 ? 0 : (sxy * sxy) / (sxx * syy);
  const spanHours = xs[n - 1];
  return { slope, r2, last: ys[n - 1], spanHours };
}

/** Hours until the trend reaches `limit`, or null when it is not heading there (or fits too loosely). */
export function hoursUntil(t: ReturnType<typeof trend>, limit: number, minR2 = 0.6): number | null {
  if (!t || t.slope <= 0 || t.r2 < minR2 || t.last >= limit) return null;
  return (limit - t.last) / t.slope;
}

export const within = <T extends { t: number }>(points: T[], ms: number, now = Date.now()): T[] => points.filter((p) => now - p.t <= ms);

const avg = (xs: (number | null | undefined)[]) => {
  const v = xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Averages samples into at most `max` points (the peak for keys in `peak`), for charts. */
export function downsample<T extends { t: number }>(rows: T[], max: number, peak: string[] = []): T[] {
  if (rows.length <= max) return rows;
  const size = Math.ceil(rows.length / max);
  const out: T[] = [];
  for (let i = 0; i < rows.length; i += size) {
    const chunk = rows.slice(i, i + size);
    const row: Record<string, unknown> = { t: chunk[chunk.length - 1].t };
    for (const key of Object.keys(chunk[0])) {
      if (key === 't') continue;
      const vals = chunk.map((r) => (r as Record<string, unknown>)[key]).filter((v): v is number => typeof v === 'number');
      row[key] = vals.length ? (peak.includes(key) ? Math.max(...vals) : Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10) : null;
    }
    out.push(row as T);
  }
  return out;
}

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const inTime = (h: number) => (h < 1 ? plural(Math.max(1, Math.round(h * 60)), 'minute') : h < 48 ? plural(Math.round(h), 'hour') : plural(Math.round(h / 24), 'day'));

/** One server: its state now, and what its trends say. */
export function serverFindings(name: string, machine: HostInfo | undefined, history: HostSample[], now = Date.now()): { state: 'ok' | 'warn' | 'bad'; findings: Finding[] } {
  const f: Finding[] = [];
  const last = history[history.length - 1];
  if (!last) return { state: 'ok', findings: [] };
  const cores = machine?.cpuCount ?? 1;
  const last10 = within(history, 10 * 60_000, now);
  const last5 = within(history, 5 * 60_000, now);

  // Now
  const cpu10 = avg(last10.map((s) => s.cpu));
  if (cpu10 !== null && cpu10 >= 90) f.push({ severity: 'bad', area: 'server', early: false, title: `${name}: CPU at ${Math.round(cpu10)}% for 10 minutes`, detail: 'Requests and jobs slow down. Find what is busy, or move to a bigger instance.' });
  else if (cpu10 !== null && cpu10 >= 75) f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: CPU high (${Math.round(cpu10)}% for 10 minutes)`, detail: 'Little headroom left for a traffic spike.' });
  if (last.memPct >= 95) f.push({ severity: 'bad', area: 'server', early: false, title: `${name}: memory almost full (${last.memPct}%)`, detail: `${last.memAvailMb} MB left: the system may kill the process (out of memory).` });
  else if (last.memPct >= 85) f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: memory high (${last.memPct}%)`, detail: `${last.memAvailMb} MB available.` });
  if (last.diskPct !== null && last.diskPct >= 95) f.push({ severity: 'bad', area: 'server', early: false, title: `${name}: disk almost full (${last.diskPct}%)`, detail: `${last.diskFreeGb} GB free. Logs and uploads will start failing; clear old logs or grow the volume.` });
  else if (last.diskPct !== null && last.diskPct >= 85) f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: disk ${last.diskPct}% used`, detail: `${last.diskFreeGb} GB free.` });
  if (last.swapTotalMb && last.swapUsedMb !== null && last.swapUsedMb / last.swapTotalMb >= 0.5)
    f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: using swap (${last.swapUsedMb} MB)`, detail: 'The machine is short of memory and pages to disk, which makes everything slow.' });
  const lag5 = avg(last5.map((s) => s.lagP99));
  if (lag5 !== null && lag5 >= 1000) f.push({ severity: 'bad', area: 'server', early: false, title: `${name}: event loop blocked (${Math.round(lag5)} ms)`, detail: 'Something is running synchronous work: every request waits behind it.' });
  else if (lag5 !== null && lag5 >= 200) f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: event loop slow (${Math.round(lag5)} ms p99)`, detail: 'Requests queue up behind heavy synchronous work.' });
  if (last.load5 / cores >= 2) f.push({ severity: 'bad', area: 'server', early: false, title: `${name}: load ${last.load5} on ${cores} CPUs`, detail: 'More work is waiting for CPU than the machine can do.' });
  else if (last.load5 / cores >= 1.2) f.push({ severity: 'warn', area: 'server', early: false, title: `${name}: load ${last.load5} on ${cores} CPUs`, detail: 'Work is starting to wait for CPU.' });

  // Trends
  const disk = trend(history.map((s) => ({ t: s.t, v: s.diskPct })));
  const diskHours = disk && disk.spanHours >= 1 ? hoursUntil(disk, 95, 0.7) : null;
  if (diskHours !== null && diskHours < 24 * 7)
    f.push({ severity: 'warn', area: 'server', early: true, title: `${name}: disk full in about ${inTime(diskHours)}`, detail: `Use is growing ${disk!.slope.toFixed(2)} points an hour (${disk!.last}% now).` });
  const mem = trend(within(history, 3 * HOUR, now).map((s) => ({ t: s.t, v: s.memPct })));
  const memHours = mem && mem.spanHours >= 0.5 ? hoursUntil(mem, 95, 0.7) : null;
  if (memHours !== null && memHours < 12)
    f.push({ severity: 'warn', area: 'server', early: true, title: `${name}: memory full in about ${inTime(memHours)}`, detail: `Memory use is climbing ${mem!.slope.toFixed(1)} points an hour (${mem!.last}% now).` });
  const rss = trend(within(history, 6 * HOUR, now).map((s) => ({ t: s.t, v: s.rssMb })));
  if (rss && rss.spanHours >= 2 && rss.r2 >= 0.8 && rss.slope >= 25)
    f.push({ severity: 'warn', area: 'server', early: true, title: `${name}: possible memory leak`, detail: `The app's memory has grown ${Math.round(rss.slope)} MB an hour for ${Math.round(rss.spanHours)} hours without falling (${rss.last} MB now).` });
  const cpu30 = trend(within(history, 30 * 60_000, now).map((s) => ({ t: s.t, v: s.cpu })));
  const cpuHours = cpu30 && (cpu10 ?? 0) >= 50 && (cpu10 ?? 0) < 75 ? hoursUntil(cpu30, 90, 0.6) : null;
  if (cpuHours !== null && cpuHours < 1) f.push({ severity: 'warn', area: 'server', early: true, title: `${name}: CPU climbing towards 90%`, detail: `At this rate it reaches 90% in about ${inTime(cpuHours)}.` });
  if (machine?.ec2?.burstable) {
    const cpuHour = avg(within(history, HOUR, now).map((s) => s.cpu));
    if (cpuHour !== null && cpuHour >= 30)
      f.push({
        severity: 'warn',
        area: 'server',
        early: true,
        title: `${name}: may run out of CPU credits`,
        detail: `${machine.ec2.instanceType} is burstable and has averaged ${Math.round(cpuHour)}% CPU this hour. Above its baseline it spends credits, and once they are gone it is throttled. Check CPUCreditBalance in CloudWatch.`,
      });
  }

  const state = f.some((x) => !x.early && x.severity === 'bad') ? 'bad' : f.some((x) => !x.early) ? 'warn' : 'ok';
  return { state, findings: f };
}

/** Trends in the shared minute samples: database, Redis and queues. */
export function globalFindings(history: GlobalSample[], limits: { maxConnections: number | null; redisMaxMb: number | null }, now = Date.now()): Finding[] {
  const f: Finding[] = [];
  const pts = (key: string, ms: number) => within(history, ms, now).map((s) => ({ t: s.t, v: s[key] }));

  if (limits.maxConnections) {
    const conn = trend(pts('dbConnections', 2 * HOUR));
    const h = hoursUntil(conn, limits.maxConnections * 0.9, 0.6);
    if (h !== null && h < 3) f.push({ severity: 'warn', area: 'core', early: true, title: `Database connections reach the limit in about ${inTime(h)}`, detail: `${conn!.last} of ${limits.maxConnections} in use and rising.` });
  }
  if (limits.redisMaxMb) {
    const mem = trend(pts('redisMb', 6 * HOUR));
    const h = hoursUntil(mem, limits.redisMaxMb * 0.9, 0.6);
    if (h !== null && h < 24) f.push({ severity: 'warn', area: 'core', early: true, title: `Redis memory full in about ${inTime(h)}`, detail: `${Math.round(mem!.last)} of ${limits.redisMaxMb} MB and growing.` });
  }
  const dbDay = history.map((s) => s.dbMs).filter((v): v is number => typeof v === 'number');
  const dbNow = avg(pts('dbMs', 10 * 60_000).map((p) => p.v));
  const dbUsual = median(dbDay);
  if (dbNow !== null && dbUsual !== null && dbDay.length >= 60 && dbNow >= 100 && dbNow >= dbUsual * 3)
    f.push({ severity: 'warn', area: 'core', early: true, title: 'The database is answering slower than usual', detail: `${Math.round(dbNow)} ms over the last 10 minutes against ${Math.round(dbUsual)} ms usually. Look for slow queries or locks.` });

  const waiting = pts('waiting', 15 * 60_000);
  const backlog = trend(waiting);
  if (backlog && backlog.last >= 20 && backlog.slope > 0 && backlog.r2 >= 0.6)
    f.push({ severity: 'warn', area: 'queue', early: true, title: 'Queued jobs are piling up', detail: `${Math.round(backlog.last)} waiting, growing about ${Math.round(backlog.slope / 60)} a minute: workers are not keeping up.` });
  const failed = pts('failed', HOUR).filter((p) => typeof p.v === 'number') as { t: number; v: number }[];
  if (failed.length >= 2 && failed[failed.length - 1].v - failed[0].v >= 10)
    f.push({ severity: 'warn', area: 'queue', early: true, title: `${failed[failed.length - 1].v - failed[0].v} jobs failed in the last hour`, detail: 'See the Queues tab for the errors.' });
  return f;
}

/** API speed and errors this hour against the rest of the day. */
export function apiFindings(series: { at: string; requests: number; errors: number; p95: number | null }[]): Finding[] {
  const f: Finding[] = [];
  if (series.length < 4) return f;
  const current = series[series.length - 1];
  const before = series.slice(0, -1).filter((h) => h.requests >= 20);
  const usualP95 = median(before.map((h) => h.p95).filter((v): v is number => v !== null));
  if (current.requests >= 30 && current.p95 !== null && usualP95 !== null && current.p95 >= 500 && current.p95 >= usualP95 * 2)
    f.push({ severity: 'warn', area: 'api', early: true, title: 'The API is slower than usual', detail: `95% of requests answer within ${current.p95} ms this hour, against ${usualP95} ms usually.` });
  const usualRate = before.length ? before.reduce((a, h) => a + h.errors, 0) / Math.max(1, before.reduce((a, h) => a + h.requests, 0)) : 0;
  const rate = current.requests ? current.errors / current.requests : 0;
  if (current.errors >= 5 && rate >= Math.max(0.005, usualRate * 3))
    f.push({ severity: 'warn', area: 'api', early: true, title: 'Server errors are rising', detail: `${current.errors} errors (${(rate * 100).toFixed(1)}%) this hour, against ${(usualRate * 100).toFixed(2)}% usually.` });
  return f;
}
