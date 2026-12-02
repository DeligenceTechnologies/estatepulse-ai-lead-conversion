import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { Prisma, type IntegrationConnection } from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Subscription } from 'rxjs';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { AppEnv, NangoEnv } from '@/common/utils/interface';
import { EventsBus } from '@/events/events.bus';
import { INTEGRATION_SYNC_QUEUE, IntegrationSyncJob } from '@/queue/queue.constants';
import type { AdapterContext, AdapterMirror, IntegrationAdapter } from '../adapters/adapter.interface';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { ProviderClient } from '../adapters/provider-client';
import type { MirrorJobData } from '../integrations.types';
import { NangoError, NangoService } from '../nango/nango.service';
import { NO_SOURCE_ID, MIRROR_LEAD_SELECT, PUSH_FIELDS, pushValues, readLeadPush, sourceFilter, type LeadPushSettings, type MirrorLead } from './lead-mirror';
import { NO_SOURCE_LABEL } from './lead-export';

/** Leads read per step; each step writes them in provider-sized batches. */
const STEP = 100;
/** Rows one job writes before it hands over to a fresh job (keeps a job short and fair to other accounts). */
const PER_JOB = 1_000;
/** A row the provider refused is tried again after this long, or when its lead changes. */
const RETRY_AFTER_MS = 60 * 60_000;
/** Lead events within this window share one job (added to the young-lead wait below). */
const COALESCE_MS = 5_000;
/**
 * A lead this young is left for the next run: the import may still be linking
 * it to a row of the same table (it came from there), and it must not be sent
 * back as a second row.
 */
const MIN_AGE_SECONDS = 20;
/** External id of a link whose row could not be created yet ("failed:<lead id>"). */
const FAILED = 'failed:';

export interface LeadPushView {
  available: boolean;
  enabled: boolean;
  summary: string | null;
  target: Record<string, unknown> | null;
  sourceIds: string[] | null;
  includeExisting: boolean;
  error: string | null;
  errorAt: string | null;
  sent: number;
  failed: number;
  waiting: number;
  lastSentAt: string | null;
  sources: { id: string; name: string; leads: number }[];
  fields: { key: string; label: string; core: boolean }[];
}

export interface LeadPushInput {
  enabled: boolean;
  baseId?: string;
  tableId?: string;
  columns?: Record<string, string>;
  sourceIds?: string[] | null;
  includeExisting?: boolean;
}

/**
 * "Send leads to <provider>": every lead in EstatePulse, from any source (or
 * the sources picked), becomes a row in the chosen table, and the row follows
 * the lead. One way. Leads that came from that same table are not sent back.
 *
 * WHEN: lead events queue the connection's job within seconds; a sweep every
 * minute catches everything else (new leads, AI updates, merges). One job per
 * connection at a time (job id), so a lead is never created twice.
 *
 * HOW: each lead sent gets a link (integration_records, object type
 * "<provider>-out:<table>") holding the row id; `local_checked_at` is the lead
 * version last written, so only changed leads are written again.
 *
 * FAILURES: a row the provider refuses (deleted, bad value) is marked and
 * retried after an hour or when the lead changes; no write access stops
 * sending with the reason on screen; rate limits and outages are retried by
 * the queue. A create is never retried blindly (no duplicate rows).
 */
/** The provider's own words when it gave them, else the error's message. */
const reasonOf = (error: unknown): string => (error instanceof NangoError && error.detail) || (error as Error).message || 'unknown error';

@Injectable()
export class LeadMirrorService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(LeadMirrorService.name);
  private readonly appUrl: string | null;
  private subscription: Subscription | null = null;
  private sweeping = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: AdapterRegistry,
    private readonly nango: NangoService,
    private readonly audit: AuditService,
    private readonly events: EventsBus,
    private readonly config: ConfigService<NangoEnv & AppEnv, true>,
    @InjectQueue(INTEGRATION_SYNC_QUEUE) private readonly queue: Queue<MirrorJobData>,
  ) {
    this.appUrl = this.config.get('APP_URL', { infer: true })?.replace(/\/+$/, '') ?? null;
  }

  onModuleInit(): void {
    this.subscription = this.events.all().subscribe((event) => {
      if (event.type !== 'lead.created' && event.type !== 'lead.updated' && event.type !== 'lead.assigned') return;
      this.queueForOrg(event.organizationId).catch((error) =>
        this.logger.warn(`Could not queue lead sending for ${event.organizationId}: ${(error as Error).message}`),
      );
    });
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
  }

  // ─── Settings ────────────────────────────────────────────────────────────

  async view(orgId: string, connectionId: string): Promise<LeadPushView> {
    const connection = await this.owned(orgId, connectionId);
    const mirror = this.adapters.get(connection.provider)?.mirror;
    const push = readLeadPush(this.settingsOf(connection));
    const [sources, noSource] = await Promise.all([
      this.prisma.leadSource.findMany({
        where: { orgId },
        select: { id: true, name: true, _count: { select: { leads: { where: { mergedIntoId: null } } } } },
        orderBy: { name: 'asc' },
      }),
      this.prisma.lead.count({ where: { orgId, leadSourceId: null, mergedIntoId: null } }),
    ]);
    const base = {
      available: Boolean(mirror),
      // Leads with no source (typed in, made by the AI assistant) are a source of their own here, so they can be picked.
      sources: [
        ...sources.map((s) => ({ id: s.id, name: s.name, leads: s._count.leads })),
        { id: NO_SOURCE_ID, name: NO_SOURCE_LABEL, leads: noSource },
      ],
      fields: PUSH_FIELDS.map((f) => ({ key: f.key, label: f.label, core: f.core })),
    };
    if (!mirror || !push) {
      return { ...base, enabled: false, summary: null, target: null, sourceIds: null, includeExisting: true, error: null, errorAt: null, sent: 0, failed: 0, waiting: 0, lastSentAt: null };
    }
    const objectType = mirror.objectType(push.target);
    const [sent, failed, last, waiting] = await Promise.all([
      this.prisma.integrationRecord.count({ where: { connectionId, objectType, NOT: { externalId: { startsWith: FAILED } } } }),
      this.prisma.integrationRecord.count({ where: { connectionId, objectType, pushErrorAt: { not: null } } }),
      this.prisma.integrationRecord.findFirst({ where: { connectionId, objectType, pushedAt: { not: null } }, orderBy: { pushedAt: 'desc' }, select: { pushedAt: true } }),
      push.enabled ? this.countWaiting(connection, mirror, push) : Promise.resolve(0),
    ]);
    return {
      ...base,
      enabled: push.enabled,
      summary: push.summary,
      target: push.target,
      sourceIds: push.sourceIds,
      includeExisting: push.since === null,
      error: push.error,
      errorAt: push.errorAt,
      sent,
      failed,
      waiting,
      lastSentAt: last?.pushedAt?.toISOString() ?? null,
    };
  }

  async update(auth: AuthContext, connectionId: string, input: LeadPushInput): Promise<LeadPushView> {
    const connection = await this.owned(auth.organizationId, connectionId);
    const adapter = this.adapters.get(connection.provider);
    if (!adapter?.mirror) throw new AppError('VALIDATION_ERROR', `${adapter?.displayName ?? connection.provider} cannot receive leads.`);
    const current = readLeadPush(this.settingsOf(connection));

    let next: LeadPushSettings;
    if (!input.enabled) {
      if (!current) return this.view(auth.organizationId, connectionId);
      next = { ...current, enabled: false };
    } else {
      if (connection.status !== 'connected') throw new AppError('CONFLICT', 'Reconnect this account first.');
      const { target, summary } = await this.call(adapter, () =>
        adapter.mirror!.validate(this.context(connection, auth.userId), { baseId: input.baseId, tableId: input.tableId, columns: input.columns }),
      );
      const sourceIds = input.sourceIds === null || input.sourceIds === undefined ? null : await this.ownSources(auth.organizationId, input.sourceIds);
      const sameTable = current && adapter.mirror.objectType(current.target) === adapter.mirror.objectType(target);
      // "Only new leads": from now, or from when it was first switched on for this same table.
      const since = input.includeExisting ? null : sameTable && current.since ? current.since : new Date().toISOString();
      next = { enabled: true, target, summary, sourceIds, since, error: null, errorAt: null };
    }

    await this.writeSettings(connection.id, next);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: next.enabled ? 'integration.lead_push_enabled' : 'integration.lead_push_disabled',
      entityType: 'integration_connection',
      entityId: connection.id,
      payload: { provider: connection.provider, summary: next.summary, sources: next.sourceIds?.length ?? 'all', fields: Object.keys(next.target.columns) },
    });
    if (next.enabled) await this.queueJob(connection.id, 0);
    return this.view(auth.organizationId, connectionId);
  }

  // ─── Scheduling ──────────────────────────────────────────────────────────

  /** Every minute: a job for each account that sends leads (job ids dedupe). */
  @Cron('* * * * *', { name: 'integration-lead-push-sweep' })
  async sweep(): Promise<void> {
    if (this.sweeping || !this.nango.configured || !this.config.get('INTEGRATION_WORKER_ENABLED', { infer: true })) return;
    this.sweeping = true;
    try {
      const rows = await this.prisma.integrationConnection.findMany({
        where: { status: 'connected', settings: { path: ['leadPush', 'enabled'], equals: true } },
        select: { id: true, settings: true },
      });
      for (const row of rows) if (!readLeadPush(this.settingsOf(row))?.error) await this.queueJob(row.id, 0);
    } catch (error) {
      this.logger.warn(`Lead sending sweep failed: ${(error as Error).message}`);
    } finally {
      this.sweeping = false;
    }
  }

  private async queueForOrg(orgId: string): Promise<void> {
    const rows = await this.prisma.integrationConnection.findMany({
      where: { orgId, status: 'connected', settings: { path: ['leadPush', 'enabled'], equals: true } },
      select: { id: true },
    });
    for (const row of rows) await this.queueJob(row.id, COALESCE_MS + MIN_AGE_SECONDS * 1000);
  }

  private async queueJob(connectionId: string, delay: number): Promise<void> {
    await this.queue.add(IntegrationSyncJob.Mirror, { connectionId }, { jobId: `integration-mirror-${connectionId}`, delay, removeOnComplete: true, removeOnFail: true });
  }

  // ─── The job ─────────────────────────────────────────────────────────────

  /**
   * Sends new leads and changed leads of one connection. Throws NangoError
   * RATE_LIMITED / UNAVAILABLE for the worker to delay or retry.
   */
  async run(connectionId: string): Promise<{ created: number; updated: number; failed: number }> {
    const totals = { created: 0, updated: 0, failed: 0 };
    const connection = await this.prisma.integrationConnection.findUnique({ where: { id: connectionId } });
    if (!connection || connection.status !== 'connected') return totals;
    const adapter = this.adapters.get(connection.provider);
    const mirror = adapter?.mirror;
    const push = readLeadPush(this.settingsOf(connection));
    if (!adapter || !mirror || !push?.enabled || push.error) return totals;

    const ctx = this.context(connection, null);
    const keys = Object.keys(push.target.columns);
    const objectType = mirror.objectType(push.target);
    const importType = mirror.importObjectType(push.target);

    try {
      while (totals.created + totals.updated + totals.failed < PER_JOB) {
        const created = await this.createStep(connection, mirror, ctx, push, keys, objectType, importType);
        const updated = await this.updateStep(connection, mirror, ctx, push, keys, objectType);
        totals.created += created.done;
        totals.updated += updated.done;
        totals.failed += created.failed + updated.failed;
        if (created.read < STEP && updated.read < STEP) break;
      }
    } catch (error) {
      if (error instanceof NangoError && (error.kind === 'RATE_LIMITED' || error.kind === 'UNAVAILABLE')) throw error;
      await this.stop(connection.id, this.reason(error, adapter));
      return totals;
    }
    if (totals.created + totals.updated + totals.failed >= PER_JOB) await this.queueJob(connection.id, 1_000);
    if (totals.created || totals.updated || totals.failed) {
      this.logger.log(`Sent leads to ${adapter.displayName} (${push.summary}): ${totals.created} new, ${totals.updated} updated, ${totals.failed} refused`);
    }
    return totals;
  }

  /** Leads with no row yet: create rows, then remember each link. */
  private async createStep(
    connection: IntegrationConnection,
    mirror: AdapterMirror,
    ctx: AdapterContext,
    push: LeadPushSettings,
    keys: string[],
    objectType: string,
    importType: string,
  ): Promise<{ read: number; done: number; failed: number }> {
    const sources = sourceFilter(push.sourceIds);
    const since = push.since ? Prisma.sql`AND l.created_at >= ${new Date(push.since)}` : Prisma.empty;
    const retryBefore = new Date(Date.now() - RETRY_AFTER_MS);
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT l.id FROM leads l
      WHERE l.organization_id = ${connection.orgId}::uuid
        AND l.merged_into_id IS NULL
        AND l.created_at < now() - make_interval(secs => ${MIN_AGE_SECONDS})
        ${sources}
        ${since}
        AND NOT EXISTS (
          SELECT 1 FROM integration_records r
          WHERE r.connection_id = ${connection.id}::uuid AND r.lead_id = l.id AND r.object_type IN (${objectType}, ${importType})
            -- A lead whose row was refused is tried again after a while, or when it changes.
            AND NOT (r.external_id LIKE ${`${FAILED}%`} AND (r.push_error_at < ${retryBefore} OR l.updated_at > r.push_error_at))
        )
      ORDER BY l.created_at
      LIMIT ${STEP}`;
    if (!ids.length) return { read: 0, done: 0, failed: 0 };
    const leads = await this.leads(ids.map((r) => r.id));

    let done = 0;
    let failed = 0;
    for (let i = 0; i < leads.length; i += mirror.batchSize) {
      const batch = leads.slice(i, i + mirror.batchSize);
      try {
        await this.createRows(connection, mirror, ctx, push, keys, objectType, batch);
        done += batch.length;
      } catch (error) {
        if (!this.rowRefusal(error)) throw error;
        // One bad value fails the whole batch: create them one by one to find it.
        for (const lead of batch) {
          try {
            await this.createRows(connection, mirror, ctx, push, keys, objectType, [lead]);
            done++;
          } catch (rowError) {
            if (!this.rowRefusal(rowError)) throw rowError;
            failed++;
            await this.markCreateFailed(connection, objectType, lead, rowError as Error);
          }
        }
      }
    }
    return { read: ids.length, done, failed };
  }

  /** Creates the rows, then remembers each link at once (a crash after this must not create them again). */
  private async createRows(
    connection: IntegrationConnection,
    mirror: AdapterMirror,
    ctx: AdapterContext,
    push: LeadPushSettings,
    keys: string[],
    objectType: string,
    leads: MirrorLead[],
  ): Promise<void> {
    const rowIds = await mirror.createRows(ctx, push.target, leads.map((l) => pushValues(l, keys, this.appUrl)));
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.integrationRecord.deleteMany({
        where: { connectionId: connection.id, objectType, externalId: { in: leads.map((l) => `${FAILED}${l.id}`) } },
      }),
      this.prisma.integrationRecord.createMany({
        data: leads.map((lead, j) => ({
          orgId: connection.orgId,
          connectionId: connection.id,
          objectType,
          externalId: rowIds[j],
          leadId: lead.id,
          contentHash: '',
          localCheckedAt: lead.updatedAt,
          pushedAt: now,
        })),
        skipDuplicates: true,
      }),
    ]);
  }

  /** A lead the provider would not take: remembered with the reason, tried again later. */
  private async markCreateFailed(connection: IntegrationConnection, objectType: string, lead: MirrorLead, error: Error): Promise<void> {
    const externalId = `${FAILED}${lead.id}`;
    const data = { pushError: `Not sent: ${reasonOf(error)}`.slice(0, 500), pushErrorAt: new Date(), localCheckedAt: lead.updatedAt };
    await this.prisma.integrationRecord.upsert({
      where: { connectionId_objectType_externalId: { connectionId: connection.id, objectType, externalId } },
      create: { orgId: connection.orgId, connectionId: connection.id, objectType, externalId, leadId: lead.id, contentHash: '', ...data },
      update: data,
    });
  }

  /** Rows whose lead changed since it was last written: write them again. */
  private async updateStep(
    connection: IntegrationConnection,
    mirror: AdapterMirror,
    ctx: AdapterContext,
    push: LeadPushSettings,
    keys: string[],
    objectType: string,
  ): Promise<{ read: number; done: number; failed: number }> {
    const retryBefore = new Date(Date.now() - RETRY_AFTER_MS);
    const due = await this.prisma.$queryRaw<{ id: string; external_id: string; lead_id: string; push_error_at: Date | null }[]>`
      SELECT r.id, r.external_id, r.lead_id, r.push_error_at
      FROM integration_records r
      JOIN leads l ON l.id = r.lead_id
      WHERE r.connection_id = ${connection.id}::uuid
        AND r.object_type = ${objectType}
        AND r.external_id NOT LIKE ${`${FAILED}%`}
        -- Milliseconds: the version stored is a JS date, while raw SQL writes updated_at = now() in microseconds.
        AND (r.local_checked_at IS NULL OR date_trunc('milliseconds', l.updated_at) > r.local_checked_at)
        AND (r.push_error_at IS NULL OR r.push_error_at < ${retryBefore} OR date_trunc('milliseconds', l.updated_at) > r.push_error_at)
      ORDER BY l.updated_at
      LIMIT ${STEP}`;
    if (!due.length) return { read: 0, done: 0, failed: 0 };
    const byId = new Map((await this.leads(due.map((d) => d.lead_id))).map((l) => [l.id, l]));

    let done = 0;
    let failed = 0;
    for (let i = 0; i < due.length; i += mirror.batchSize) {
      const batch = due.slice(i, i + mirror.batchSize);
      const live = batch.filter((d) => byId.get(d.lead_id) && !byId.get(d.lead_id)!.mergedIntoId);
      // Merged away: the surviving lead has (or gets) its own row; stop writing this one.
      for (const d of batch.filter((x) => !live.includes(x))) {
        await this.prisma.integrationRecord.update({ where: { id: d.id }, data: { localCheckedAt: new Date(), pushError: null, pushErrorAt: null } });
      }
      if (!live.length) continue;
      const rows = live.map((d) => ({ record: d, lead: byId.get(d.lead_id)!, values: pushValues(byId.get(d.lead_id)!, keys, this.appUrl) }));
      try {
        await mirror.updateRows(ctx, push.target, rows.map((r) => ({ externalId: r.record.external_id, values: r.values })));
        await this.settle(rows.map((r) => ({ id: r.record.id, version: r.lead.updatedAt })));
        done += rows.length;
      } catch (error) {
        if (!this.rowRefusal(error)) throw error;
        // One bad row fails the whole batch: write them one by one to find it.
        for (const r of rows) {
          try {
            await mirror.updateRows(ctx, push.target, [{ externalId: r.record.external_id, values: r.values }]);
            await this.settle([{ id: r.record.id, version: r.lead.updatedAt }]);
            done++;
          } catch (rowError) {
            if (!this.rowRefusal(rowError)) throw rowError;
            failed++;
            await this.prisma.integrationRecord.update({
              where: { id: r.record.id },
              data: { pushError: `Not saved: ${reasonOf(rowError)}`.slice(0, 500), pushErrorAt: new Date(), localCheckedAt: r.lead.updatedAt },
            });
          }
        }
      }
    }
    return { read: due.length, done, failed };
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private async settle(rows: { id: string; version: Date }[]): Promise<void> {
    const now = new Date();
    for (const r of rows) {
      await this.prisma.integrationRecord.update({ where: { id: r.id }, data: { localCheckedAt: r.version, pushedAt: now, pushError: null, pushErrorAt: null, lastSeenAt: now } });
    }
  }

  private leads(ids: string[]): Promise<MirrorLead[]> {
    return this.prisma.lead.findMany({ where: { id: { in: ids } }, select: MIRROR_LEAD_SELECT });
  }

  /** A refusal of one row's content (deleted row, a value the provider rejects), not of the account. */
  private rowRefusal(error: unknown): boolean {
    return error instanceof NangoError && error.kind === 'REJECTED' && (error.status === 404 || error.status === 422);
  }

  /** Why sending stopped, in words the owner can act on. */
  private reason(error: unknown, adapter: IntegrationAdapter): string {
    if (error instanceof NangoError && error.kind === 'REAUTH') return `${adapter.displayName} access expired. Reconnect, then save again.`;
    if (error instanceof NangoError && error.status === 403) {
      return `${adapter.displayName} refused to add rows: this account has no write access to the table. Reconnect (data.records:write), then save again.`;
    }
    if (error instanceof NangoError && error.status === 422) return `${adapter.displayName} refused the rows: ${reasonOf(error)}. Check the chosen columns, then save again.`;
    return (error as Error).message || 'Sending stopped.';
  }

  private async stop(connectionId: string, reason: string): Promise<void> {
    this.logger.warn(`Lead sending stopped on connection ${connectionId}: ${reason}`);
    const row = await this.prisma.integrationConnection.findUnique({ where: { id: connectionId } });
    const push = row ? readLeadPush(this.settingsOf(row)) : null;
    if (!row || !push) return;
    await this.writeSettings(connectionId, { ...push, error: reason.slice(0, 500), errorAt: new Date().toISOString() });
  }

  /** Saves `settings.leadPush`, keeping the rest of the settings as they are now. */
  private async writeSettings(connectionId: string, push: LeadPushSettings): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationConnection.findUnique({ where: { id: connectionId }, select: { settings: true } });
      const settings = { ...this.settingsOf(row ?? { settings: {} }), leadPush: push };
      await tx.integrationConnection.update({ where: { id: connectionId }, data: { settings: settings as unknown as Prisma.InputJsonValue } });
    });
  }

  private async countWaiting(connection: IntegrationConnection, mirror: AdapterMirror, push: LeadPushSettings): Promise<number> {
    const objectType = mirror.objectType(push.target);
    const importType = mirror.importObjectType(push.target);
    const sources = sourceFilter(push.sourceIds);
    const since = push.since ? Prisma.sql`AND l.created_at >= ${new Date(push.since)}` : Prisma.empty;
    const [row] = await this.prisma.$queryRaw<{ n: bigint }[]>`
      SELECT COUNT(*)::bigint AS n FROM leads l
      WHERE l.organization_id = ${connection.orgId}::uuid
        AND l.merged_into_id IS NULL
        ${sources}
        ${since}
        AND NOT EXISTS (
          SELECT 1 FROM integration_records r
          WHERE r.connection_id = ${connection.id}::uuid AND r.lead_id = l.id AND r.object_type IN (${objectType}, ${importType})
        )`;
    return Number(row?.n ?? 0);
  }

  private async ownSources(orgId: string, ids: string[]): Promise<string[]> {
    const unique = [...new Set(ids)];
    if (!unique.length) throw new AppError('VALIDATION_ERROR', 'Pick at least one lead source, or send every source.');
    const real = unique.filter((id) => id !== NO_SOURCE_ID);
    const found = real.length ? await this.prisma.leadSource.findMany({ where: { orgId, id: { in: real } }, select: { id: true } }) : [];
    if (found.length !== real.length) throw new AppError('VALIDATION_ERROR', 'One of the lead sources no longer exists. Refresh and pick again.');
    return unique;
  }

  private async owned(orgId: string, id: string): Promise<IntegrationConnection> {
    const row = await this.prisma.integrationConnection.findFirst({ where: { id, orgId } });
    if (!row) throw new NotFoundException('That connected account no longer exists. Refresh the page.');
    return row;
  }

  private settingsOf(row: { settings: unknown }): Record<string, unknown> {
    return row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings) ? (row.settings as Record<string, unknown>) : {};
  }

  private context(connection: IntegrationConnection, actorId: string | null): AdapterContext {
    return {
      connectionId: connection.id,
      orgId: connection.orgId,
      settings: this.settingsOf(connection),
      client: new ProviderClient(this.nango, connection.providerConfigKey, connection.nangoConnectionId),
      actorId,
    };
  }

  /** A provider call for a request: provider errors become HTTP answers the screen can show. */
  private async call<T>(adapter: IntegrationAdapter, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      if (error instanceof NangoError) throw this.nango.toHttp(error, adapter.displayName);
      throw error;
    }
  }
}
