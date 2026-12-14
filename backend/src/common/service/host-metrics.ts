import { readFile, statfs } from 'node:fs/promises';
import { cpus, freemem, loadavg, release, totalmem, type, uptime as osUptime } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';

/**
 * The machine this process runs on (an EC2 instance in production) and the process itself, read
 * every 30 s by system-telemetry: CPU, memory, swap, disk, network, load and event-loop delay.
 * Linux figures come from /proc; elsewhere the Node fallbacks are used and the rest is left null.
 */

export interface HostSample {
  /** When it was taken (ms). */
  t: number;
  /** Whole machine CPU busy, 0-100, since the last sample. */
  cpu: number | null;
  /** This process's CPU, as a share of the whole machine (0-100). */
  procCpu: number | null;
  load1: number;
  load5: number;
  /** Memory in use (total minus what is available, page cache excluded), 0-100. */
  memPct: number;
  memAvailMb: number;
  swapUsedMb: number | null;
  swapTotalMb: number | null;
  diskPct: number | null;
  diskFreeGb: number | null;
  /** Network in and out, KB/s, all interfaces but loopback. */
  netInKbs: number | null;
  netOutKbs: number | null;
  rssMb: number;
  heapMb: number;
  heapTotalMb: number;
  /** Event-loop delay over the sample: the median and the 99th percentile, ms. */
  lagP50: number;
  lagP99: number;
  lagMax: number;
  /** Open sockets, timers and files of this process. */
  handles: number;
}

export interface HostInfo {
  cpuCount: number;
  cpuModel: string;
  memTotalMb: number;
  diskTotalGb: number | null;
  os: string;
  bootedAt: number;
  ec2: Ec2Info | null;
}

export interface Ec2Info {
  instanceId: string;
  instanceType: string | null;
  availabilityZone: string | null;
  region: string | null;
  /** t2/t3/t3a/t4g: CPU above the baseline spends credits, and runs slow once they are gone. */
  burstable: boolean;
}

const MB = 1024 * 1024;
/** The histogram's timer fires every LAG_RESOLUTION_MS; the delay is what it measures beyond that. */
const LAG_RESOLUTION_MS = 10;
const lag = monitorEventLoopDelay({ resolution: LAG_RESOLUTION_MS });
lag.enable();

let lastCpu: { idle: number; total: number } | null = null;
let lastProc: { usage: NodeJS.CpuUsage; at: number } | null = null;
let lastNet: { rx: number; tx: number; at: number } | null = null;
let info: HostInfo | null = null;

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const c of cpus()) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  return { idle, total };
}

async function meminfo(): Promise<Record<string, number> | null> {
  try {
    const raw = await readFile('/proc/meminfo', 'utf8');
    return Object.fromEntries(
      raw
        .split('\n')
        .map((l) => l.match(/^(\w+):\s+(\d+)/))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => [m[1], Number(m[2]) * 1024]),
    );
  } catch {
    return null;
  }
}

async function netBytes(): Promise<{ rx: number; tx: number } | null> {
  try {
    const raw = await readFile('/proc/net/dev', 'utf8');
    let rx = 0;
    let tx = 0;
    for (const line of raw.split('\n').slice(2)) {
      const [name, rest] = line.split(':');
      if (!rest || name.trim() === 'lo') continue;
      const f = rest.trim().split(/\s+/).map(Number);
      rx += f[0];
      tx += f[8];
    }
    return { rx, tx };
  } catch {
    return null;
  }
}

async function disk(): Promise<{ total: number; free: number } | null> {
  try {
    const s = await statfs('/');
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

/** Reads the instance's identity from EC2's metadata service (IMDSv2); null off EC2. Asked once. */
async function ec2(): Promise<Ec2Info | null> {
  if (process.env.EC2_METADATA_DISABLED === 'true') return null;
  const base = 'http://169.254.169.254/latest';
  try {
    const token = await fetch(`${base}/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '60' }, signal: AbortSignal.timeout(700) }).then((r) =>
      r.ok ? r.text() : null,
    );
    const get = (path: string) =>
      fetch(`${base}/meta-data/${path}`, { headers: token ? { 'X-aws-ec2-metadata-token': token } : {}, signal: AbortSignal.timeout(700) })
        .then((r) => (r.ok ? r.text() : null))
        .catch(() => null);
    const instanceId = await get('instance-id');
    if (!instanceId) return null;
    const [instanceType, availabilityZone] = await Promise.all([get('instance-type'), get('placement/availability-zone')]);
    return {
      instanceId,
      instanceType,
      availabilityZone,
      region: availabilityZone ? availabilityZone.replace(/[a-z]$/, '') : null,
      burstable: !!instanceType && /^t\d/.test(instanceType),
    };
  } catch {
    return null;
  }
}

/** What does not change while the process runs; the EC2 lookup happens on the first call. */
export async function hostInfo(): Promise<HostInfo> {
  if (info) return info;
  const d = await disk();
  const c = cpus();
  info = {
    cpuCount: c.length,
    cpuModel: c[0]?.model?.trim() ?? 'unknown',
    memTotalMb: Math.round(totalmem() / MB),
    diskTotalGb: d ? Math.round((d.total / 1024 ** 3) * 10) / 10 : null,
    os: `${type()} ${release()}`,
    bootedAt: Date.now() - osUptime() * 1000,
    ec2: await ec2(),
  };
  return info;
}

const round = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;

/** One reading; rates (CPU, network) are since the previous call. */
export async function sampleHost(): Promise<HostSample> {
  const now = Date.now();
  const cores = cpus().length || 1;

  const times = cpuTimes();
  let cpu: number | null = null;
  if (lastCpu && times.total > lastCpu.total) cpu = round(100 * (1 - (times.idle - lastCpu.idle) / (times.total - lastCpu.total)));
  lastCpu = times;

  const usage = process.cpuUsage();
  let procCpu: number | null = null;
  if (lastProc) {
    const used = usage.user - lastProc.usage.user + (usage.system - lastProc.usage.system);
    const elapsed = (now - lastProc.at) * 1000;
    if (elapsed > 0) procCpu = round(Math.min(100, (100 * used) / elapsed / cores));
  }
  lastProc = { usage, at: now };

  const [mem, net, d] = await Promise.all([meminfo(), netBytes(), disk()]);
  const total = mem?.MemTotal ?? totalmem();
  const available = mem?.MemAvailable ?? freemem();
  let netInKbs: number | null = null;
  let netOutKbs: number | null = null;
  if (net && lastNet && now > lastNet.at) {
    const secs = (now - lastNet.at) / 1000;
    netInKbs = round(Math.max(0, net.rx - lastNet.rx) / 1024 / secs);
    netOutKbs = round(Math.max(0, net.tx - lastNet.tx) / 1024 / secs);
  }
  if (net) lastNet = { ...net, at: now };

  const m = process.memoryUsage();
  const ns = (v: number) => (Number.isFinite(v) ? Math.max(0, round(v / 1e6 - LAG_RESOLUTION_MS)) : 0);
  const sample: HostSample = {
    t: now,
    cpu,
    procCpu,
    load1: round(loadavg()[0], 2),
    load5: round(loadavg()[1], 2),
    memPct: round(100 * (1 - available / total)),
    memAvailMb: Math.round(available / MB),
    swapUsedMb: mem?.SwapTotal !== undefined ? Math.round((mem.SwapTotal - (mem.SwapFree ?? 0)) / MB) : null,
    swapTotalMb: mem?.SwapTotal !== undefined ? Math.round(mem.SwapTotal / MB) : null,
    diskPct: d && d.total ? round(100 * (1 - d.free / d.total)) : null,
    diskFreeGb: d ? round(d.free / 1024 ** 3) : null,
    netInKbs,
    netOutKbs,
    rssMb: Math.round(m.rss / MB),
    heapMb: Math.round(m.heapUsed / MB),
    heapTotalMb: Math.round(m.heapTotal / MB),
    lagP50: ns(lag.percentile(50)),
    lagP99: ns(lag.percentile(99)),
    lagMax: ns(lag.max),
    handles: typeof process.getActiveResourcesInfo === 'function' ? process.getActiveResourcesInfo().length : 0,
  };
  lag.reset();
  return sample;
}
