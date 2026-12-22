import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { InjectQueue } from '@nestjs/bullmq';
import { HttpStatus, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { AiPlatformService } from '@/assistant/platform/ai-platform.service';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { RedisService } from '@/common/service/redis.service';
import { percentileMs, readGlobalHistory, readHeartbeats, readHttp, readInstanceHistory, readInstances, registerGlobalProbe, type InstanceInfo } from '@/common/service/system-telemetry';
import { apiFindings, downsample, globalFindings, serverFindings, type Finding } from './system-forecast';
import { CALL_QUEUE, EMAIL_QUEUE, INTEGRATION_SYNC_QUEUE, SLACK_ASSISTANT_QUEUE, SLACK_QUEUE, TEXT_QUEUE } from '@/queue/queue.constants';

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

/** Chart ranges, in hours. */
export const SYSTEM_RANGES = [1, 6, 24] as const;
export type SystemRange = (typeof SYSTEM_RANGES)[number];
const CHART_POINTS = 120;

const PROBE_TIMEOUT_MS = 3_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
/** An instance that has not reported for this long has stopped (it reports every 30 s). */
const INSTANCE_LIVE_MS = 2 * MIN;
const BACKLOG_WARN_MS = 10 * MIN;

interface QueueMeta {
  name: string;
  label: string;
  purpose: string;
  /** The environment switch that runs its worker. */
  workerFlag: string;
}

const QUEUES: QueueMeta[] = [
  { name: EMAIL_QUEUE, label: 'Emails', purpose: 'Sign-up, password reset, alerts and daily summary emails (SES).', workerFlag: 'EMAIL_WORKER_ENABLED' },
  { name: CALL_QUEUE, label: 'AI calls', purpose: 'Calls the AI agent places to leads (Telnyx).', workerFlag: 'CALL_WORKER_ENABLED' },
  { name: TEXT_QUEUE, label: 'Text-backs', purpose: 'Texts a lead asked for at a set time ("text me in 10 minutes").', workerFlag: 'CALL_WORKER_ENABLED' },
  { name: INTEGRATION_SYNC_QUEUE, label: 'Lead imports & CRM sync', purpose: 'Reads leads from connected apps and copies them to the primary CRM (Nango).', workerFlag: 'INTEGRATION_WORKER_ENABLED' },
  { name: SLACK_QUEUE, label: 'Slack alerts', purpose: 'Lead alerts posted to Slack channels and DMs.', workerFlag: 'SLACK_WORKER_ENABLED' },
  { name: SLACK_ASSISTANT_QUEUE, label: 'Slack assistant', purpose: 'Questions agents ask Ask RealtyVA in Slack.', workerFlag: 'SLACK_WORKER_ENABLED' },
];

interface JobMeta {
  key: string;
  label: string;
  purpose: string;
  /** How often it means to run, when it has never reported. */
  everyMs: number;
  /** Null: always on. Otherwise whether it is switched on (on this instance's environment). */
  enabled: (config: ConfigService) => boolean;
}

const on = (config: ConfigService, key: string, fallback = false) => {
  const v = config.get<unknown>(key);
  if (v === undefined || v === null || v === '') return fallback;
  return v === true || ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
};
const set = (config: ConfigService, key: string) => Boolean(String(config.get<unknown>(key) ?? '').trim());

const JOBS: JobMeta[] = [
  { key: 'new-lead-watcher', label: 'New-lead contact', purpose: 'Starts the first text or call to each new lead.', everyMs: 15_000, enabled: (c) => on(c, 'STRATEGY_ENGINE') },
  { key: 'followups', label: 'Follow-ups', purpose: 'Sends the next text or call on each lead’s follow-up plan.', everyMs: 15_000, enabled: (c) => on(c, 'STRATEGY_ENGINE') },
  { key: 'outreach', label: 'Scheduled outreach', purpose: 'Sends outreach that agents scheduled for later.', everyMs: 30_000, enabled: (c) => on(c, 'OUTREACH_SCHEDULING_ENABLED') },
  { key: 'daily-summary', label: 'Daily summary email', purpose: 'Emails each office its morning summary.', everyMs: 5 * MIN, enabled: (c) => on(c, 'DAILY_SUMMARY_ENABLED') },
  { key: 'integration-sync', label: 'Lead imports', purpose: 'Queues the scheduled import of every connected app.', everyMs: 5 * MIN, enabled: (c) => on(c, 'INTEGRATION_WORKER_ENABLED', true) && set(c, 'NANGO_SECRET_KEY') },
  { key: 'primary-sync', label: 'CRM sync', purpose: 'Copies new and changed leads to each office’s primary CRM.', everyMs: 30_000, enabled: (c) => on(c, 'INTEGRATION_WORKER_ENABLED', true) && set(c, 'NANGO_SECRET_KEY') },
  { key: 'calendar-sync', label: 'Calendar availability', purpose: 'Refreshes agents’ free and busy times from Calendly and Cal.com.', everyMs: 5 * MIN, enabled: () => true },
  { key: 'billing-reconcile', label: 'Stripe reconcile', purpose: 'Retries failed Stripe webhooks and re-reads stale subscriptions.', everyMs: 10 * MIN, enabled: (c) => on(c, 'BILLING_RECONCILE_ENABLED', true) && set(c, 'STRIPE_SECRET_KEY') },
  { key: 'trials', label: 'Free trials', purpose: 'Starts missing free trials and emails owners before one ends.', everyMs: HOUR, enabled: (c) => c.get('TRIAL_MODE') !== 'off' },
  { key: 'assistant-bulk', label: 'Assistant bulk actions', purpose: 'Finishes or times out the assistant’s bulk changes.', everyMs: MIN, enabled: () => true },
  { key: 'assistant-retention', label: 'Assistant chat clean-up', purpose: 'Deletes assistant chats past their keep period.', everyMs: 6 * HOUR, enabled: () => true },
  { key: 'support-auto-close', label: 'Support auto-close', purpose: 'Closes solved support requests after 7 quiet days.', everyMs: HOUR, enabled: () => true },
  { key: 'duplicate-scan', label: 'Duplicate scan', purpose: 'Finds duplicate leads in every office, nightly.', everyMs: DAY, enabled: () => true },
  { key: 'demo-transcripts', label: 'Demo call transcripts', purpose: 'Saves homepage demo transcripts that were missed right after the call.', everyMs: HOUR, enabled: (c) => set(c, 'DEMO_TELNYX_API_KEY') },
  { key: 'site-activity-prune', label: 'Site activity clean-up', purpose: 'Deletes old site visits and security events, nightly.', everyMs: DAY, enabled: () => true },
];

/** Past this a job is late; past `stoppedAfter` it has stopped. Daily jobs get two hours of slack. */
const lateAfter = (everyMs: number) => (everyMs >= HOUR ? everyMs + 2 * HOUR : Math.max(everyMs * 3, MIN));
const stoppedAfter = (everyMs: number) => (everyMs >= HOUR ? 2 * everyMs + 2 * HOUR : Math.max(everyMs * 10, 10 * MIN));

const QUEUE_NAMES = new Set(QUEUES.map((q) => q.name));

@Injectable()
export class AdminSystemService implements OnApplicationBootstrap {
  private readonly logger = new Logger(AdminSystemService.name);
  private readonly queues: Map<string, Queue>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly config: ConfigService,
    private readonly platform: AiPlatformService,
    private readonly audit: AuditService,
    @InjectQueue(EMAIL_QUEUE) email: Queue,
    @InjectQueue(CALL_QUEUE) call: Queue,
    @InjectQueue(TEXT_QUEUE) text: Queue,
    @InjectQueue(INTEGRATION_SYNC_QUEUE) sync: Queue,
    @InjectQueue(SLACK_QUEUE) slack: Queue,
    @InjectQueue(SLACK_ASSISTANT_QUEUE) slackAssistant: Queue,
  ) {
    this.queues = new Map([email, call, text, sync, slack, slackAssistant].map((q) => [q.name, q]));
  }

  /** Every instance records one shared sample a minute (whichever takes the lock): the trends' source. */
  onApplicationBootstrap(): void {
    registerGlobalProbe(() => this.probe());
  }

  private async probe(): Promise<Record<string, number | null>> {
    const at = Date.now();
    const db = await timed(this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database()`).catch(() => null);
    const dbMs = db ? Date.now() - at : null;
    const rAt = Date.now();
    const mem = await timed(this.redis.client.info('memory')).catch(() => null);
    const redisMs = mem ? Date.now() - rAt : null;
    const used = mem?.match(/used_memory:(\d+)/)?.[1];
    const counts = await Promise.all(
      [...this.queues.values()].map((q) => timed(q.getJobCounts('waiting', 'prioritized', 'active', 'delayed', 'failed')).catch(() => null)),
    );
    const total = (k: string) => (counts.every((c) => c === null) ? null : counts.reduce((a, c) => a + (c?.[k] ?? 0), 0));
    return {
      dbMs,
      dbConnections: db ? Number(db[0].n) : null,
      redisMs,
      redisMb: used ? Math.round(Number(used) / 1048576) : null,
      waiting: total('waiting') === null ? null : (total('waiting') ?? 0) + (total('prioritized') ?? 0),
      active: total('active'),
      delayed: total('delayed'),
      failed: total('failed'),
    };
  }

  /** Everything the System status page shows, checked now, with charts over the last `hours`. */
  async status(hours: SystemRange = 6) {
    const [database, redis, queues, jobs, http, instances, services, history] = await Promise.all([
      this.database(),
      this.redisInfo(),
      this.queueStates(),
      this.jobStates(),
      this.httpStats(),
      this.instances(hours),
      this.services(),
      readGlobalHistory(24).catch(() => []),
    ]);
    const findings: Finding[] = [
      ...instances.live.flatMap((i) => i.findings),
      ...globalFindings(history, { maxConnections: database.maxConnections, redisMaxMb: redis.maxBytes ? Math.round(redis.maxBytes / 1048576) : null }),
      ...(http.available ? apiFindings(http.series) : []),
    ];
    if (instances.restartsLastHour >= 3)
      findings.push({ severity: 'warn', area: 'server', early: true, title: `${instances.restartsLastHour} server restarts in the last hour`, detail: 'A process that keeps restarting may be crashing: check its logs.' });
    const problems: Problem[] = [...this.problems({ database, redis, queues, jobs, http, services }), ...findings].sort((a, b) =>
      a.severity !== b.severity ? (a.severity === 'bad' ? -1 : 1) : Number(!!a.early) - Number(!!b.early),
    );
    const now = problems.filter((p) => !p.early);
    const overall: 'ok' | 'warn' | 'bad' | 'down' =
      database.error || redis.error ? 'down' : now.some((p) => p.severity === 'bad') ? 'bad' : problems.length ? 'warn' : 'ok';
    const raw = Math.max(0, 100 - now.filter((p) => p.severity === 'bad').length * 25 - now.filter((p) => p.severity === 'warn').length * 8 - problems.filter((p) => p.early).length * 4);
    // With the database or Redis down nothing works, however few other problems there are.
    const score = overall === 'down' ? Math.min(raw, 25) : raw;
    const since = Date.now() - hours * 3_600_000;
    return {
      checkedAt: new Date().toISOString(),
      overall,
      score,
      range: hours,
      problems,
      trends: downsample(
        history.filter((s) => s.t >= since),
        CHART_POINTS,
        ['dbMs', 'redisMs', 'waiting', 'failed'],
      ),
      api: {
        env: this.config.get<string>('NODE_ENV') ?? 'development',
        node: process.version,
        uptimeSec: Math.round(process.uptime()),
        instances,
      },
      database,
      redis,
      http,
      queues,
      jobs,
      services,
    };
  }

  // ------------------------------------------------------------------ core

  private async database() {
    const started = Date.now();
    try {
      await timed(this.prisma.$queryRaw`SELECT 1`);
      const latencyMs = Date.now() - started;
      const [info] = await this.prisma.$queryRaw<{ version: string; size: bigint; connections: bigint; max: string }[]>`
        SELECT split_part(version(), ' ', 2) AS version,
               pg_database_size(current_database()) AS size,
               (SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()) AS connections,
               current_setting('max_connections') AS max`;
      const migrations = await this.migrations();
      const connections = Number(info.connections);
      const maxConnections = Number(info.max);
      const state: Health = migrations.failed.length || migrations.pending.length ? 'bad' : connections / maxConnections > 0.8 || latencyMs > 500 ? 'warn' : 'ok';
      return { state, latencyMs, version: info.version, sizeBytes: Number(info.size), connections, maxConnections, migrations, error: null as string | null };
    } catch (error) {
      return { state: 'bad' as Health, latencyMs: null, version: null, sizeBytes: null, connections: null, maxConnections: null, migrations: null, error: short(error) };
    }
  }

  /** Applied migrations against the ones this build ships with (prisma/migrations). */
  private async migrations() {
    let rows: { name: string; finished: Date | null; rolled_back: Date | null; started: Date }[];
    try {
      rows = await this.prisma.$queryRaw`
        SELECT migration_name AS name, finished_at AS finished, rolled_back_at AS rolled_back, started_at AS started
        FROM _prisma_migrations ORDER BY started_at`;
    } catch {
      // No _prisma_migrations: this database was set up without prisma migrate (a dev copy), so nothing to compare.
      return { tracked: false, applied: 0, pending: [] as string[], failed: [] as string[], checked: false, last: null };
    }
    const applied = new Set(rows.filter((r) => r.finished && !r.rolled_back).map((r) => r.name));
    const failed = rows.filter((r) => !r.finished && !r.rolled_back).map((r) => r.name);
    let shipped: string[] | null = null;
    try {
      shipped = readdirSync(join(process.cwd(), 'prisma', 'migrations'), { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch {
      shipped = null; // a build without the migrations folder: pending ones cannot be told
    }
    const last = [...rows].reverse().find((r) => r.finished && !r.rolled_back);
    return {
      tracked: true,
      applied: applied.size,
      pending: shipped ? shipped.filter((name) => !applied.has(name)) : [],
      failed,
      checked: shipped !== null,
      last: last ? { name: last.name, at: last.finished!.toISOString() } : null,
    };
  }

  private async redisInfo() {
    const started = Date.now();
    try {
      const raw = await timed(this.redis.client.info());
      const latencyMs = Date.now() - started;
      const info = Object.fromEntries(
        raw
          .split('\r\n')
          .filter((l) => l && !l.startsWith('#') && l.includes(':'))
          .map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]),
      );
      const usedBytes = Number(info.used_memory ?? 0);
      const maxBytes = Number(info.maxmemory ?? 0) || null;
      const evictionPolicy = info.maxmemory_policy ?? null;
      // BullMQ loses jobs if Redis may evict keys: it needs noeviction.
      const policyOk = !evictionPolicy || evictionPolicy === 'noeviction';
      const memoryShare = maxBytes ? usedBytes / maxBytes : null;
      const state: Health = !policyOk || (memoryShare !== null && memoryShare > 0.85) || latencyMs > 500 ? 'warn' : 'ok';
      return {
        state,
        latencyMs,
        version: info.redis_version ?? null,
        usedBytes,
        maxBytes,
        clients: Number(info.connected_clients ?? 0),
        uptimeSec: Number(info.uptime_in_seconds ?? 0),
        evictionPolicy,
        policyOk,
        error: null as string | null,
      };
    } catch (error) {
      return { state: 'bad' as Health, latencyMs: null, version: null, usedBytes: null, maxBytes: null, clients: null, uptimeSec: null, evictionPolicy: null, policyOk: true, error: short(error) };
    }
  }

  private async instances(hours: SystemRange) {
    const all = await readInstances().catch(() => [] as InstanceInfo[]);
    const now = Date.now();
    const live = await Promise.all(
      all
        .filter((i) => now - i.at < INSTANCE_LIVE_MS)
        .map(async (i) => {
          const full = await readInstanceHistory(i.id, 24).catch(() => []);
          const name = i.machine?.ec2?.instanceId ?? i.host;
          const { state, findings } = serverFindings(name, i.machine, full, now);
          const since = now - hours * 3_600_000;
          return { ...i, state, findings, history: downsample(full.filter((s) => s.t >= since), CHART_POINTS, ['lagP99', 'lagMax', 'cpu', 'procCpu']) };
        }),
    );
    const stopped = all.filter((i) => now - i.at >= INSTANCE_LIVE_MS);
    return {
      live,
      /** Processes that stopped reporting in the last day: restarts and deploys. */
      stoppedToday: stopped.length,
      restartsLastHour: stopped.filter((i) => now - i.at < 3_600_000).length,
    };
  }

  // ------------------------------------------------------------------ queues

  private async queueStates() {
    return Promise.all(
      QUEUES.map(async (meta) => {
        const queue = this.queues.get(meta.name)!;
        try {
          const [counts, paused, workers, waitingJobs, failedJobs] = await Promise.all([
            timed(queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed', 'prioritized')),
            queue.isPaused(),
            queue.getWorkersCount().catch(() => null), // CLIENT LIST is disabled on some hosted Redis
            queue.getJobs(['waiting', 'prioritized'], 0, 99, true),
            queue.getJobs(['failed'], 0, 4, false),
          ]);
          const waiting = (counts.waiting ?? 0) + (counts.prioritized ?? 0);
          const oldest = waitingJobs.reduce<number | null>((min, j) => (j?.timestamp && (min === null || j.timestamp < min) ? j.timestamp : min), null);
          const recentFailures = failedJobs
            .filter(Boolean)
            .map((j) => ({ id: String(j.id), name: j.name, reason: (j.failedReason ?? 'Failed').slice(0, 300), at: j.finishedOn ? new Date(j.finishedOn).toISOString() : null, attempts: j.attemptsMade }))
            .sort((a, b) => (b.at ?? '').localeCompare(a.at ?? ''));
          const failedToday = recentFailures.some((f) => f.at && Date.now() - Date.parse(f.at) < DAY);
          const workerOn = on(this.config, meta.workerFlag, true);
          const stuck = waiting > 0 && workers === 0;
          const backlog = oldest !== null && Date.now() - oldest > BACKLOG_WARN_MS;
          const state: Health = stuck ? 'bad' : paused || backlog || failedToday ? 'warn' : 'ok';
          return {
            ...meta,
            state,
            paused,
            workers,
            workerOnHere: workerOn,
            counts: { waiting, active: counts.active ?? 0, delayed: counts.delayed ?? 0, failed: counts.failed ?? 0, completed: counts.completed ?? 0 },
            oldestWaitingAt: oldest ? new Date(oldest).toISOString() : null,
            recentFailures,
            error: null as string | null,
          };
        } catch (error) {
          return { ...meta, state: 'bad' as Health, paused: false, workers: null, workerOnHere: on(this.config, meta.workerFlag, true), counts: null, oldestWaitingAt: null, recentFailures: [], error: short(error) };
        }
      }),
    );
  }

  private queue(name: string): Queue {
    if (!QUEUE_NAMES.has(name)) throw new AppError('NOT_FOUND', 'There is no such queue.', undefined, HttpStatus.NOT_FOUND);
    return this.queues.get(name)!;
  }

  /** Puts the queue's failed jobs back to run. */
  async retryFailed(auth: AuthContext, name: string) {
    const queue = this.queue(name);
    const failed = await queue.getFailedCount();
    if (failed) await queue.retryJobs({ state: 'failed', count: 1000 });
    await this.record(auth, 'system.queue_failed_retried', name, { jobs: failed });
    return { retried: failed };
  }

  /** Deletes the queue's failed jobs (they are kept 7 days otherwise). */
  async clearFailed(auth: AuthContext, name: string) {
    const queue = this.queue(name);
    const removed = (await queue.clean(0, 10_000, 'failed')).length;
    await this.record(auth, 'system.queue_failed_cleared', name, { jobs: removed });
    return { removed };
  }

  /** Stops every worker taking new jobs from the queue (jobs already running finish), or starts them again. */
  async setPaused(auth: AuthContext, name: string, paused: boolean) {
    const queue = this.queue(name);
    if (paused) await queue.pause();
    else await queue.resume();
    await this.record(auth, paused ? 'system.queue_paused' : 'system.queue_resumed', name, {});
    return { paused };
  }

  /** Puts one failed job back to run. */
  async retryJob(auth: AuthContext, name: string, jobId: string) {
    const queue = this.queue(name);
    const job = await queue.getJob(jobId);
    if (!job || !(await job.isFailed())) throw new AppError('NOT_FOUND', 'That job is no longer failed: it may have been retried or cleared.', undefined, HttpStatus.NOT_FOUND);
    await job.retry('failed');
    await this.record(auth, 'system.queue_job_retried', name, { jobId, job: job.name });
    return { retried: 1 };
  }

  private record(auth: AuthContext, action: string, queue: string, payload: Record<string, unknown>) {
    return this.audit.record({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action,
      entityType: 'queue',
      payload: { queue, ...payload } as never,
    });
  }

  // ------------------------------------------------------------------ background jobs

  private async jobStates() {
    const beats = await readHeartbeats().catch(() => null);
    const now = Date.now();
    return JOBS.map((meta) => {
      const beat = beats?.[meta.key];
      const everyMs = beat?.everyMs || meta.everyMs;
      const enabled = meta.enabled(this.config);
      const age = beat ? now - beat.at : null;
      let state: Health | 'waiting' | 'unknown';
      if (age !== null && age <= lateAfter(everyMs)) state = 'ok';
      else if (!enabled) state = 'off';
      else if (!beats) state = 'unknown'; // Redis unreadable: when it last ran cannot be told
      else if (age === null) state = 'waiting';
      else state = age > stoppedAfter(everyMs) ? 'bad' : 'warn';
      return {
        key: meta.key,
        label: meta.label,
        purpose: meta.purpose,
        everyMs,
        enabledHere: enabled,
        lastAt: beat ? new Date(beat.at).toISOString() : null,
        host: beat?.host ?? null,
        state,
      };
    });
  }

  // ------------------------------------------------------------------ API traffic

  private async httpStats() {
    const slots = await readHttp(24).catch(() => null);
    if (!slots) return { available: false as const };
    const sum = (list: typeof slots) => {
      const h = Array.from({ length: (list[0]?.h.length ?? 8) || 8 }, () => 0);
      let n = 0;
      let e4 = 0;
      let e5 = 0;
      let ms = 0;
      for (const s of list) {
        n += s.n;
        e4 += s.e4;
        e5 += s.e5;
        ms += s.ms;
        s.h.forEach((c, i) => (h[i] += c));
      }
      return { n, e4, e5, ms, h };
    };
    const now = Date.now();
    const hourSlot = (slot: number) => Math.floor((slot * 5 * MIN) / HOUR);
    const currentHour = Math.floor(now / HOUR);
    const day = sum(slots);
    const lastHour = sum(slots.filter((s) => now - s.slot * 5 * MIN <= HOUR));
    const series = Array.from({ length: 24 }, (_, i) => {
      const hour = currentHour - 23 + i;
      const t = sum(slots.filter((s) => hourSlot(s.slot) === hour));
      return { at: new Date(hour * HOUR).toISOString(), requests: t.n, errors: t.e5, clientErrors: t.e4, p95: percentileMs(t.h, 0.95), avgMs: t.n ? Math.round(t.ms / t.n) : null };
    });
    const failing = new Map<string, number>();
    for (const s of slots) for (const [route, count] of Object.entries(s.failing)) failing.set(route, (failing.get(route) ?? 0) + count);
    return {
      available: true as const,
      requests: day.n,
      clientErrors: day.e4,
      errors: day.e5,
      errorRate: day.n ? day.e5 / day.n : 0,
      avgMs: day.n ? Math.round(day.ms / day.n) : null,
      p50: percentileMs(day.h, 0.5),
      p95: percentileMs(day.h, 0.95),
      p99: percentileMs(day.h, 0.99),
      lastHour: { requests: lastHour.n, errors: lastHour.e5, errorRate: lastHour.n ? lastHour.e5 / lastHour.n : 0, p95: percentileMs(lastHour.h, 0.95) },
      series,
      failing: [...failing.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([route, count]) => ({ route, count })),
    };
  }

  // ------------------------------------------------------------------ third parties

  private async services() {
    const since = new Date(Date.now() - DAY);
    // Each count on its own: a table that is missing or slow leaves only its own numbers unknown (null), never zeroes the rest.
    const count = (name: string, query: Promise<{ n: bigint }[]>) =>
      timed(query)
        .then((rows) => Number(rows[0]?.n ?? 0))
        .catch((error) => {
          this.logger.warn(`System status count "${name}" failed: ${short(error)}`);
          return null;
        });
    const entries = await Promise.all(
      Object.entries({
        texts: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM messages WHERE channel = 'sms' AND direction = 'outbound' AND created_at >= ${since}`,
        texts_failed: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM messages WHERE channel = 'sms' AND direction = 'outbound' AND created_at >= ${since} AND delivery_status = 'failed'`,
        calls: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calls WHERE created_at >= ${since}`,
        calls_failed: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calls WHERE created_at >= ${since} AND status = 'failed'`,
        conn_ok: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM integration_connections WHERE status = 'connected'`,
        conn_reauth: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM integration_connections WHERE status = 'reauth_required'`,
        conn_error: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM integration_connections WHERE status = 'error'`,
        runs_ok: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM integration_sync_runs WHERE queued_at >= ${since} AND status = 'succeeded'`,
        runs_failed: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM integration_sync_runs WHERE queued_at >= ${since} AND status = 'failed'`,
        cal_ok: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calendar_connections WHERE status = 'active'`,
        cal_error: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM calendar_connections WHERE status = 'error'`,
        billing_failed: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM billing_events WHERE processing_status = 'failed'`,
        billing_stuck: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM billing_events WHERE processing_status IN ('pending', 'processing') AND updated_at < now() - interval '15 minutes'`,
        billing_ok: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM billing_events WHERE processing_status = 'processed' AND created_at >= ${since}`,
        hooks: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM custom_webhook_deliveries WHERE received_at >= ${since}`,
        hooks_failed: this.prisma.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM custom_webhook_deliveries WHERE received_at >= ${since} AND status = 'failed'`,
      }).map(async ([k, q]) => [k, await count(k, q)] as const),
    );
    const raw = Object.fromEntries(entries) as Record<string, number | null>;
    const unknown = (...keys: string[]) => keys.some((k) => raw[k] === null);
    const c = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, v ?? 0])) as Record<string, number>;
    const n = (k: string) => (raw[k] === null ? '—' : String(raw[k]));
    const rate = (failed: number, total: number) => (total ? failed / total : 0);
    const pct = (failed: number, total: number) => (total ? `${Math.round(rate(failed, total) * 1000) / 10}%` : '0%');
    const byFailures = (failed: number, total: number, min = 10): Health => (total >= min && rate(failed, total) > 0.25 ? 'bad' : total >= min && rate(failed, total) > 0.1 ? 'warn' : 'ok');

    const ai = await this.platform.runtime().catch(() => null);
    const sesOn = this.config.get<string>('MAIL_PROVIDER') === 'ses';
    const stripeOn = set(this.config, 'STRIPE_SECRET_KEY');
    const nangoOn = set(this.config, 'NANGO_SECRET_KEY');

    const services = [
      {
        key: 'email',
        label: 'Email (AWS SES)',
        state: (sesOn ? 'ok' : 'off') as Health,
        summary: sesOn ? `Sending from ${this.config.get<string>('AWS_SES_REGION') ?? 'SES'}.` : 'MAIL_PROVIDER is not set: no email is sent.',
        facts: [
          { label: 'From', value: this.config.get<string>('MAIL_FROM') ?? '—' },
          { label: 'Bounce tracking', value: set(this.config, 'AWS_SES_CONFIGURATION_SET') ? 'Configuration set on' : 'No configuration set' },
        ],
      },
      {
        key: 'telnyx',
        label: 'Texts & calls (Telnyx)',
        state: (unknown('texts', 'texts_failed', 'calls', 'calls_failed')
          ? 'warn'
          : byFailures(c.texts_failed, c.texts) === 'ok'
            ? byFailures(c.calls_failed, c.calls)
            : byFailures(c.texts_failed, c.texts)) as Health,
        summary: unknown('texts', 'calls')
          ? 'Could not count texts and calls.'
          : c.texts || c.calls
            ? `${c.texts} ${c.texts === 1 ? 'text' : 'texts'} and ${c.calls} ${c.calls === 1 ? 'call' : 'calls'} in 24 hours.`
            : 'No texts or calls in 24 hours.',
        facts: [
          { label: 'Texts failed', value: unknown('texts', 'texts_failed') ? '—' : `${c.texts_failed} · ${pct(c.texts_failed, c.texts)}` },
          { label: 'Calls failed', value: unknown('calls', 'calls_failed') ? '—' : `${c.calls_failed} · ${pct(c.calls_failed, c.calls)}` },
        ],
      },
      {
        key: 'nango',
        label: 'Connected apps (Nango)',
        state: (!nangoOn ? 'off' : byFailures(c.runs_failed ?? 0, (c.runs_ok ?? 0) + (c.runs_failed ?? 0), 5) === 'bad' ? 'bad' : (c.conn_error ?? 0) + (c.conn_reauth ?? 0) > 0 || byFailures(c.runs_failed ?? 0, (c.runs_ok ?? 0) + (c.runs_failed ?? 0), 5) === 'warn' ? 'warn' : 'ok') as Health,
        summary: nangoOn ? `${n('conn_ok')} ${raw.conn_ok === 1 ? 'connection' : 'connections'} working.` : 'NANGO_SECRET_KEY is not set.',
        facts: [
          { label: 'Need reconnecting', value: n('conn_reauth') },
          { label: 'In error', value: n('conn_error') },
          { label: 'Syncs failed (24h)', value: unknown('runs_ok', 'runs_failed') ? '—' : `${c.runs_failed} of ${c.runs_ok + c.runs_failed}` },
        ],
      },
      {
        key: 'calendar',
        label: 'Calendars (Calendly, Cal.com)',
        state: ((c.cal_error ?? 0) > 0 ? 'warn' : 'ok') as Health,
        summary: `${n('cal_ok')} ${raw.cal_ok === 1 ? 'calendar' : 'calendars'} connected.`,
        facts: [{ label: 'Need reconnecting', value: n('cal_error') }],
      },
      {
        key: 'stripe',
        label: `Billing (Stripe${stripeOn ? `, ${this.config.get<string>('STRIPE_MODE') ?? 'test'} mode` : ''})`,
        state: (!stripeOn ? 'off' : (c.billing_stuck ?? 0) > 0 || (c.billing_failed ?? 0) > 0 || !set(this.config, 'STRIPE_WEBHOOK_SECRET') ? 'warn' : 'ok') as Health,
        summary: !stripeOn
          ? 'Not set up yet (STRIPE_SECRET_KEY).'
          : !set(this.config, 'STRIPE_WEBHOOK_SECRET')
            ? 'STRIPE_WEBHOOK_SECRET is not set.'
            : `${n('billing_ok')} ${raw.billing_ok === 1 ? 'event' : 'events'} handled in 24 hours.`,
        facts: [
          { label: 'Events failed', value: n('billing_failed') },
          { label: 'Events stuck > 15 min', value: n('billing_stuck') },
          { label: 'Plan limits enforced', value: on(this.config, 'BILLING_ENFORCEMENT_ENABLED') ? 'Yes' : 'No' },
        ],
      },
      {
        key: 'ai',
        label: 'Virtual Assistant',
        state: (!ai ? 'warn' : ai.enabled ? 'ok' : !ai.serverEnabled || !ai.adminEnabled ? 'off' : 'bad') as Health,
        summary: !ai
          ? 'Could not read its settings.'
          : ai.enabled
            ? `Answering with ${ai.model} (${ai.provider}).`
            : !ai.serverEnabled
              ? 'Off on this server (ASSISTANT_ENABLED).'
              : !ai.adminEnabled
                ? 'Turned off in Virtual Assistant settings.'
                : `The ${ai.provider} API key is missing.`,
        facts: ai ? [{ label: 'Effort', value: ai.effort }] : [],
      },
      {
        key: 'webhooks',
        label: 'Custom webhooks',
        state: unknown('hooks', 'hooks_failed') ? ('warn' as Health) : byFailures(c.hooks_failed, c.hooks),
        summary: unknown('hooks') ? 'Could not count deliveries.' : `${c.hooks} ${c.hooks === 1 ? 'delivery' : 'deliveries'} in 24 hours.`,
        facts: [{ label: 'Failed (24h)', value: unknown('hooks', 'hooks_failed') ? '—' : `${c.hooks_failed} · ${pct(c.hooks_failed, c.hooks)}` }],
      },
      {
        key: 'slack',
        label: 'Slack',
        state: (set(this.config, 'SLACK_SIGNING_SECRET') ? 'ok' : 'off') as Health,
        summary: set(this.config, 'SLACK_SIGNING_SECRET') ? 'Slack requests are verified.' : 'Not set up (SLACK_SIGNING_SECRET).',
        facts: [],
      },
      {
        key: 'turnstile',
        label: 'Bot protection (Turnstile)',
        state: (set(this.config, 'TURNSTILE_SECRET_KEY') ? 'ok' : 'warn') as Health,
        summary: set(this.config, 'TURNSTILE_SECRET_KEY') ? 'Public forms check for bots.' : 'TURNSTILE_SECRET_KEY is not set: no bot check on public forms.',
        facts: [],
      },
    ];
    return services;
  }

  // ------------------------------------------------------------------ problems

  private problems(s: {
    database: Awaited<ReturnType<AdminSystemService['database']>>;
    redis: Awaited<ReturnType<AdminSystemService['redisInfo']>>;
    queues: Awaited<ReturnType<AdminSystemService['queueStates']>>;
    jobs: Awaited<ReturnType<AdminSystemService['jobStates']>>;
    http: Awaited<ReturnType<AdminSystemService['httpStats']>>;
    services: Awaited<ReturnType<AdminSystemService['services']>>;
  }): Problem[] {
    const out: Problem[] = [];
    const { database: db, redis } = s;
    if (db.error) out.push({ severity: 'bad', area: 'core', title: 'The database is not answering', detail: `Every page and job is down. ${db.error}` });
    if (db.migrations?.failed.length) out.push({ severity: 'bad', area: 'core', title: 'A database migration failed', detail: `${db.migrations.failed.join(', ')}: fix it and run prisma migrate resolve before deploying again.` });
    if (db.migrations?.pending.length)
      out.push({ severity: 'bad', area: 'core', title: `${db.migrations.pending.length} database migration${db.migrations.pending.length === 1 ? ' is' : 's are'} not applied`, detail: `${db.migrations.pending.join(', ')}. Run prisma migrate deploy.` });
    if (db.connections && db.maxConnections && db.connections / db.maxConnections > 0.8)
      out.push({ severity: 'warn', area: 'core', title: 'The database is near its connection limit', detail: `${db.connections} of ${db.maxConnections} connections in use.` });
    if (redis.error) out.push({ severity: 'bad', area: 'core', title: 'Redis is not answering', detail: `No queued job runs (emails, calls, syncs). ${redis.error}` });
    if (!redis.policyOk) out.push({ severity: 'warn', area: 'core', title: `Redis may delete queued jobs (${redis.evictionPolicy})`, detail: 'Set maxmemory-policy to noeviction: under memory pressure Redis drops keys and BullMQ loses jobs.' });
    if (redis.maxBytes && redis.usedBytes && redis.usedBytes / redis.maxBytes > 0.85)
      out.push({ severity: 'warn', area: 'core', title: 'Redis is nearly out of memory', detail: `${Math.round((redis.usedBytes / redis.maxBytes) * 100)}% of its memory is used.` });

    for (const q of s.queues) {
      // With Redis down every queue fails to read: the one Redis problem says it.
      if (q.error) {
        if (!redis.error) out.push({ severity: 'bad', area: 'queue', title: `Could not read the ${q.label} queue`, detail: q.error });
      }
      else if (q.workers === 0 && q.counts && q.counts.waiting > 0)
        out.push({ severity: 'bad', area: 'queue', title: `No worker is taking ${q.label} jobs`, detail: `${q.counts.waiting} waiting. Check that an instance runs with ${q.workerFlag}=true.` });
      else if (q.paused) out.push({ severity: 'warn', area: 'queue', title: `${q.label} queue is paused`, detail: 'Its jobs wait until it is resumed.' });
      else if (q.oldestWaitingAt && Date.now() - Date.parse(q.oldestWaitingAt) > BACKLOG_WARN_MS)
        out.push({ severity: 'warn', area: 'queue', title: `${q.label} jobs are backing up`, detail: `The oldest has waited ${ago(q.oldestWaitingAt)}.` });
      if (!q.error && q.recentFailures.some((f) => f.at && Date.now() - Date.parse(f.at) < DAY))
        out.push({ severity: 'warn', area: 'queue', title: `${q.label} jobs failed in the last 24 hours`, detail: q.recentFailures[0]?.reason ?? '' });
    }
    for (const j of s.jobs) {
      if (j.state === 'bad') out.push({ severity: 'bad', area: 'job', title: `${j.label} has stopped`, detail: `Last ran ${ago(j.lastAt)} ago.` });
      else if (j.state === 'warn') out.push({ severity: 'warn', area: 'job', title: `${j.label} is running late`, detail: `Last ran ${ago(j.lastAt)} ago.` });
    }
    if (s.http.available && s.http.lastHour.requests >= 50 && s.http.lastHour.errorRate > 0.01)
      out.push({
        severity: s.http.lastHour.errorRate > 0.05 ? 'bad' : 'warn',
        area: 'api',
        title: `${(s.http.lastHour.errorRate * 100).toFixed(1)}% of API requests failed in the last hour`,
        detail: s.http.failing[0] ? `Most from ${s.http.failing[0].route}.` : 'Server errors (5xx).',
      });
    for (const svc of s.services) if (svc.state === 'bad' || svc.state === 'warn') out.push({ severity: svc.state, area: 'service', title: svc.label, detail: svc.summary });
    return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'bad' ? -1 : 1));
  }
}

/** "4 min", "3 h", "2 days": how long since an ISO time. */
function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  if (s < 172_800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86_400)} days`;
}

function timed<T>(p: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`No answer within ${PROBE_TIMEOUT_MS / 1000}s`)), PROBE_TIMEOUT_MS)))]).finally(() =>
    clearTimeout(timer),
  );
}

/** The first line of an error worth showing (Prisma's start with a blank line and the call site). */
const short = (error: unknown) => {
  const lines = ((error as Error)?.message ?? String(error)).split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => /failed|error|refused|timeout|no answer|denied|exist/i.test(l)) ?? lines[0] ?? 'Unknown error').slice(0, 300);
};
