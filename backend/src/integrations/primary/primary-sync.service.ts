import { InjectQueue } from '@nestjs/bullmq';
import { HttpException, Injectable, Logger, NotFoundException, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type IntegrationConnection } from '@prisma/client';
import type { Queue } from 'bullmq';
import type { Subscription } from 'rxjs';
import { AuditService } from '@/audit/audit.service';
import { RedisService } from '@/common/service/redis.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { AppEnv, NangoEnv, QueueEnv } from '@/common/utils/interface';
import { EventsBus } from '@/events/events.bus';
import { FILE_IMPORT_REVIEW_REASON } from '@/file-import/import-rows';
import { RELEASABLE_LEAD } from '@/lead/lead-scope';
import { LeadStateService } from '@/lead/lead-state.service';
import { INTEGRATION_SYNC_QUEUE, IntegrationSyncJob } from '@/queue/queue.constants';
import type { AdapterContext, IntegrationAdapter } from '../adapters/adapter.interface';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { ProviderClient } from '../adapters/provider-client';
import { NangoError, NangoService } from '../nango/nango.service';
import { ProvidersService } from '../providers/providers.service';
import { sameExport, type ExportKind } from '../sync/lead-export';
import { syncedLeadUpdate } from '../sync/lead-importer.service';
import { afterPush, mergeInbound, normalize, readState, sameValue, stateJson, type SyncField, type SyncState, type SyncValues } from '../sync/two-way';
import {
  PRIMARY_FIELDS,
  PRIMARY_LEAD_SELECT,
  TWO_WAY_KEYS,
  isPrimaryFieldKey,
  localTwoWay,
  outHash,
  outPart,
  primaryField,
  primaryValues,
  resolveKeys,
  twoWayPart,
  type PrimaryFieldKey,
  type PrimaryLead,
  type PrimaryValues,
} from './primary-fields';
import type { AdapterPrimary, PrimaryJobData, PrimaryOption, PrimaryRecord, PrimaryRow, PrimarySyncView, PrimaryTargetState } from './primary.types';
import { heartbeat } from '@/common/service/system-telemetry';

/** Leads read per step; each step writes them in app-sized batches. */
const STEP = 100;
/** Records one job writes before it hands over to a fresh job (short jobs, fair to other organizations). */
const PER_JOB = 1_000;
/** A record the app refused is tried again after this long, or when its lead changes. */
const RETRY_AFTER_MS = 60 * 60_000;
/** Lead events within this window share one job. */
const COALESCE_MS = 5_000;
/** A lead this young waits for the next run, so an import that is still linking it settles first. */
const MIN_AGE_SECONDS = 20;
/**
 * Apps read by record id (HubSpot, Follow Up Boss) read every copy, so they are
 * read back at most this often whatever PRIMARY_SYNC_INTERVAL_SECONDS says:
 * fast enough, and kind to their rate limits. HubSpot also sends webhooks.
 */
const BY_ID_READ_FLOOR_MS = 60_000;
/** Ids read back per request, for apps that read by id. */
const READ_CHUNK = 100;
/** Records the app said changed (webhooks) wait this long at most for a run; the timed read covers any lost. */
const PENDING_READ_TTL_SECONDS = 24 * 60 * 60;
/** Most record ids one webhook call may add. */
const PENDING_READ_MAX = 1_000;
/** A RealtyVA-only value edited in the app is put back at most this often per record (never a write loop). */
const DRIFT_EVERY_MS = 24 * 60 * 60_000;
/** External id of a link whose copy could not be made yet ("failed:<lead id>"). */
const FAILED = 'failed:';

/**
 * Leads that wait only because they came in from a connected app
 * (lead-importer's "Imported from X — awaiting owner approval"), with nothing
 * else to check: no bad phone, DNC or possible duplicate. File imports are
 * decided in Import Review, so they are not among them.
 */
const awaitingAppApproval = (orgId: string) => Prisma.sql`
  l.organization_id = ${orgId}::uuid
  AND l.merged_into_id IS NULL
  AND l.needs_review
  AND cardinality(l.review_reasons) > 0
  AND NOT EXISTS (
    SELECT 1 FROM unnest(l.review_reasons) AS r(reason)
    WHERE r.reason NOT LIKE 'Imported from % — awaiting owner approval' OR r.reason = ${FILE_IMPORT_REVIEW_REASON}
  )`;

export interface PrimaryChoice {
  connectionId: string;
  optionId?: string | null;
  keys?: string[] | null;
  confirm?: unknown;
}

export interface CopyPlan {
  /** Two-way values to write: changed in RealtyVA since the last agreed value, or new on the copy. */
  changes: SyncValues;
  /** Bases after accepting what needs no write. Apply `afterPush` once the write succeeds. */
  next: SyncState;
}

/**
 * The two-way part of a copy update. Like two-way.ts `planOutbound`, except
 * that a field the copy never had (added to the copy later) is filled from
 * the lead: the field was made empty by RealtyVA, so the lead's value is the
 * one it should hold.
 */
export function planCopyOutbound(fields: readonly SyncField[], localNow: SyncValues, state: SyncState): CopyPlan {
  const next: SyncState = { v: 1, local: { ...state.local }, remote: { ...state.remote }, meta: { ...state.meta } };
  const changes: SyncValues = {};
  for (const f of fields) {
    const l = localNow[f] ?? null;
    if (!(f in state.local)) {
      if (l !== null) changes[f] = l;
      else {
        next.local[f] = null;
        next.remote[f] = null;
      }
      continue;
    }
    if (!sameValue(f, l, state.local[f])) changes[f] = l;
  }
  return { changes, next };
}

/** The stored target, or null when it is missing or not ours. */
export function readTarget(json: unknown): PrimaryTargetState | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const o = json as Partial<PrimaryTargetState>;
  if (!o.app || typeof o.app !== 'object' || !Array.isArray(o.keys)) return null;
  return {
    v: 1,
    keys: resolveKeys(o.keys.filter(isPrimaryFieldKey)),
    summary: typeof o.summary === 'string' ? o.summary : '',
    app: o.app as Record<string, unknown>,
    readAt: typeof o.readAt === 'string' && !Number.isNaN(Date.parse(o.readAt)) ? o.readAt : null,
  };
}

/** The kind sameExport compares a value as. */
const compareKind = (key: PrimaryFieldKey): ExportKind => {
  const kind = primaryField(key)?.kind ?? 'text';
  if (kind === 'email' || kind === 'phone') return 'text';
  if (kind === 'currency') return 'number';
  return kind;
};

/** The provider's own words when it gave them, else the error's message. */
const reasonOf = (error: unknown): string => (error instanceof NangoError && error.detail) || (error as Error).message || 'unknown error';
/** Why a lead was not sent: the app matched it to a record another lead already uses. */
const duplicateReason = (job: { adapter: IntegrationAdapter; primary: AdapterPrimary }): string =>
  `Another lead with the same ${job.primary.sameRecordBy} is already synced to this ${job.adapter.displayName} record. Merge the two leads in RealtyVA to fix it.`;

/** A refusal of one record's content (deleted, a value the app rejects), not of the account. */
const isRowRefusal = (error: unknown): boolean =>
  error instanceof NangoError && error.kind === 'REJECTED' && [400, 404, 409, 422].includes(error.status ?? 0);

/** The record no longer exists in the app (deleted there): 404, or Airtable's ROW_DOES_NOT_EXIST. */
const isGone = (error: unknown): boolean =>
  error instanceof NangoError && (error.status === 404 || /ROW_DOES_NOT_EXIST|record id .* does not exist/i.test(error.detail ?? ''));

const nameOf = (l: { firstName: string | null; lastName: string | null; email: string | null; phone: string | null }): string =>
  [l.firstName, l.lastName].filter((p) => p && p.trim()).join(' ').trim() || l.email || l.phone || 'Unnamed lead';

interface DueRecord {
  id: string;
  external_id: string;
  lead_id: string;
  sync_state: unknown;
  content_hash: string;
}

/**
 * Primary sync: one connected app per organization (Airtable, HubSpot or
 * Follow Up Boss) holds a copy of every approved lead, with the same fields
 * the Leads screen shows, and two-way contact fields.
 *
 * WHEN: lead events queue the primary account's job within seconds; a sweep
 * every minute catches everything else (approvals, AI updates, merges). One
 * job per account at a time (job id), so a lead is never copied twice.
 *
 * WHAT: (1) approved leads without a copy get one (found first in the app,
 * else created); (2) copies of changed leads are updated; (3) every five
 * minutes the copy is read back and contact edits made there merge into the
 * lead (sync/two-way.ts rules: RealtyVA wins a conflict, a blank never
 * erases). Leads in review are never copied. A lead merged away has its copy
 * moved to the surviving lead, or released.
 *
 * FAILURES: a record the app refuses is marked with the reason and retried
 * after an hour or when the lead changes; no write access stops the job with
 * the reason on the card; rate limits and outages are retried by the queue.
 * A create is never retried blindly.
 */
@Injectable()
export class PrimarySyncService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrimarySyncService.name);
  private readonly appUrl: string | null;
  private subscription: Subscription | null = null;
  private sweeping = false;
  private timer: NodeJS.Timeout | null = null;
  /** PRIMARY_SYNC_INTERVAL_SECONDS: how often each primary account runs, both ways. */
  private readonly intervalMs: number;
  /** Each read starts this far before the last one, so an edit saved during a read is not missed. */
  private readonly readOverlapMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: AdapterRegistry,
    private readonly nango: NangoService,
    private readonly providers: ProvidersService,
    private readonly audit: AuditService,
    private readonly events: EventsBus,
    private readonly leadState: LeadStateService,
    private readonly config: ConfigService<NangoEnv & AppEnv & QueueEnv, true>,
    @InjectQueue(INTEGRATION_SYNC_QUEUE) private readonly queue: Queue<PrimaryJobData>,
    private readonly redis: RedisService,
  ) {
    this.appUrl = this.config.get('APP_URL', { infer: true })?.replace(/\/+$/, '') ?? null;
    const seconds = Number(this.config.get('PRIMARY_SYNC_INTERVAL_SECONDS', { infer: true }));
    this.intervalMs = Math.min(3_600, Math.max(5, Number.isFinite(seconds) && seconds > 0 ? seconds : 30)) * 1000;
    this.readOverlapMs = Math.min(120_000, Math.max(15_000, this.intervalMs * 3));
  }

  onModuleInit(): void {
    this.subscription = this.events.all().subscribe((event) => {
      if (event.type !== 'lead.created' && event.type !== 'lead.updated' && event.type !== 'lead.assigned') return;
      this.queueForOrg(event.organizationId).catch((error) =>
        this.logger.warn(`Could not queue primary sync for ${event.organizationId}: ${(error as Error).message}`),
      );
    });
    this.timer = setInterval(() => void this.sweep(), this.intervalMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    this.subscription?.unsubscribe();
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ─── Settings ────────────────────────────────────────────────────────────

  async view(orgId: string): Promise<PrimarySyncView> {
    const rows = await this.prisma.integrationConnection.findMany({
      where: { orgId, status: { not: 'disconnected' } },
      orderBy: { createdAt: 'asc' },
    });
    const eligibleLeads = await this.prisma.lead.count({ where: { orgId, mergedIntoId: null, needsReview: false } });
    const [review] = await this.prisma.$queryRaw<{ total: bigint; quick: bigint }[]>`
      SELECT COUNT(*)::bigint AS total,
             COUNT(*) FILTER (WHERE ${awaitingAppApproval(orgId)})::bigint AS quick
      FROM leads l
      WHERE l.organization_id = ${orgId}::uuid AND l.merged_into_id IS NULL AND l.needs_review`;
    const names = new Map<string, string>();
    const nameFor = async (provider: string) => {
      if (!names.has(provider)) names.set(provider, (await this.providers.displayOf(provider)).name);
      return names.get(provider)!;
    };

    const candidates: PrimarySyncView['candidates'] = [];
    for (const r of rows) {
      const primary = this.adapters.get(r.provider)?.primary;
      if (!primary || r.status !== 'connected') continue;
      candidates.push({
        connectionId: r.id,
        provider: r.provider,
        providerName: await nameFor(r.provider),
        accountName: r.accountName,
        accountEmail: r.accountEmail,
        needs: primary.needs,
        requirement: primary.requirement,
      });
    }

    const current = rows.find((r) => r.primarySync) ?? null;
    let primary: PrimarySyncView['primary'] = null;
    const adapterPrimary = current ? this.adapters.get(current.provider)?.primary : null;
    const state = current ? readTarget(current.primaryTarget) : null;
    if (current && adapterPrimary && state) {
      const objectType = adapterPrimary.objectType(state.app);
      const [counts] = await this.prisma.$queryRaw<{ linked: bigint; synced: bigint; failed: bigint; last: Date | null }[]>`
        SELECT COUNT(*)::bigint AS linked,
               COUNT(*) FILTER (WHERE r.external_id NOT LIKE ${`${FAILED}%`} AND r.push_error_at IS NULL)::bigint AS synced,
               COUNT(*) FILTER (WHERE r.push_error_at IS NOT NULL)::bigint AS failed,
               MAX(r.pushed_at) AS last
        FROM integration_records r
        JOIN leads l ON l.id = r.lead_id
        WHERE r.connection_id = ${current.id}::uuid AND r.object_type = ${objectType}
          AND l.merged_into_id IS NULL AND l.needs_review = false`;
      const failures = await this.prisma.integrationRecord.findMany({
        where: { connectionId: current.id, objectType, pushErrorAt: { not: null }, leadId: { not: null } },
        orderBy: { pushErrorAt: 'desc' },
        take: 5,
        select: { leadId: true, pushError: true, pushErrorAt: true },
      });
      const leads = failures.length
        ? await this.prisma.lead.findMany({
            where: { orgId, id: { in: failures.map((f) => f.leadId!) } },
            select: { id: true, firstName: true, lastName: true, email: true, phone: true },
          })
        : [];
      const leadName = new Map(leads.map((l) => [l.id, nameOf(l)]));
      const linked = Number(counts?.linked ?? 0);
      primary = {
        connectionId: current.id,
        provider: current.provider,
        providerName: await nameFor(current.provider),
        accountName: current.accountName,
        accountEmail: current.accountEmail,
        summary: state.summary,
        since: current.primarySince?.toISOString() ?? null,
        keys: state.keys,
        error: current.primaryError ?? (current.status === 'connected' ? null : 'This account is disconnected. Reconnect it to resume syncing.'),
        errorAt: current.primaryErrorAt?.toISOString() ?? null,
        counts: {
          eligible: eligibleLeads,
          synced: Number(counts?.synced ?? 0),
          failed: Number(counts?.failed ?? 0),
          waiting: Math.max(0, eligibleLeads - linked),
        },
        lastWrittenAt: counts?.last?.toISOString() ?? null,
        lastReadAt: state.readAt,
        failures: failures.map((f) => ({
          leadId: f.leadId!,
          name: leadName.get(f.leadId!) ?? 'Lead',
          reason: f.pushError ?? 'Not synced yet',
          at: f.pushErrorAt!.toISOString(),
        })),
      };
    }

    return {
      primary,
      candidates,
      fields: PRIMARY_FIELDS.filter((f) => !f.tableOnly).map((f) => ({ key: f.key, label: f.label, direction: f.direction, required: f.required })),
      eligibleLeads,
      awaitingApproval: {
        quick: Number(review?.quick ?? 0),
        other: Number(review?.total ?? 0) - Number(review?.quick ?? 0),
      },
      legacyTwoWay: !current && rows.some((r) => r.writeBackEnabled),
    };
  }

  /** What the owner picks before an account can be primary (Airtable bases). */
  async options(orgId: string, connectionId: string): Promise<PrimaryOption[]> {
    const connection = await this.owned(orgId, connectionId);
    const { adapter, primary } = this.capable(connection);
    if (connection.status !== 'connected') throw new AppError('CONFLICT', 'Reconnect this account first.');
    return this.call(adapter, () => primary.options(this.context(connection, null)));
  }

  /**
   * Makes an account the organization's primary app (or changes its fields).
   * The server refuses it without the owner's explicit confirmation, because
   * it writes the organization's lead data into a third-party account.
   */
  async choose(auth: AuthContext, input: PrimaryChoice): Promise<PrimarySyncView> {
    const connection = await this.owned(auth.organizationId, input.connectionId);
    const { adapter, primary } = this.capable(connection);
    if (input.confirm !== true) throw new AppError('VALIDATION_ERROR', `Confirm that your lead data can be shared with ${adapter.displayName}.`);
    if (connection.status !== 'connected') throw new AppError('CONFLICT', 'Reconnect this account first.');
    if (input.keys && input.keys.some((k) => !isPrimaryFieldKey(k))) throw new AppError('VALIDATION_ERROR', 'One of the fields is not known. Refresh and try again.');
    const keys = resolveKeys(input.keys ?? null);
    const previous = readTarget(connection.primaryTarget);
    const optionId = typeof input.optionId === 'string' && input.optionId.trim() ? input.optionId.trim() : null;
    if (primary.needs === 'base' && !optionId && !previous) throw new AppError('VALIDATION_ERROR', `Choose the ${adapter.displayName} base to keep your leads in.`);

    const prepared = await this.call(adapter, () =>
      primary.prepare(this.context(connection, auth.userId), { optionId, previous: previous?.app ?? null }, keys),
    );
    const objectType = primary.objectType(prepared.app);
    const sameCopy = previous !== null && primary.objectType(previous.app) === objectType;
    const added = sameCopy ? keys.some((k) => !previous.keys.includes(k)) : false;
    const state: PrimaryTargetState = { v: 1, keys, summary: prepared.summary, app: prepared.app, readAt: sameCopy ? previous.readAt : null };

    const current = await this.prisma.integrationConnection.findFirst({ where: { orgId: auth.organizationId, primarySync: true } });
    const now = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        if (current && current.id !== connection.id) {
          await tx.integrationConnection.update({ where: { id: current.id }, data: { primarySync: false } });
        }
        await tx.integrationConnection.update({
          where: { id: connection.id },
          data: {
            primarySync: true,
            primarySince: current?.id === connection.id ? (connection.primarySince ?? now) : now,
            primaryTarget: state as unknown as Prisma.InputJsonValue,
            primaryError: null,
            primaryErrorAt: null,
          },
        });
        // Per-source two-way is over for this organization: the one-time notice has done its job.
        await tx.integrationConnection.updateMany({ where: { orgId: auth.organizationId, writeBackEnabled: true }, data: { writeBackEnabled: false } });
        // Fields added to the copy: every copy gets them on the next run.
        if (added) await tx.integrationRecord.updateMany({ where: { connectionId: connection.id, objectType }, data: { localCheckedAt: null } });
        await this.audit.record(
          {
            orgId: auth.organizationId,
            actorType: 'user',
            actorId: auth.userId,
            action: current && current.id !== connection.id ? 'primary_sync.switched' : current ? 'primary_sync.updated' : 'primary_sync.enabled',
            entityType: 'integration_connection',
            entityId: connection.id,
            payload: {
              provider: connection.provider,
              account: connection.accountName,
              summary: state.summary,
              fields: keys,
              ...(current && current.id !== connection.id ? { from: { connectionId: current.id, provider: current.provider, account: current.accountName } } : {}),
            },
          },
          tx,
        );
      });
    } catch (error) {
      // The partial unique index: another owner made a different account primary at the same moment.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new AppError('CONFLICT', 'Someone else changed primary sync at the same moment. Refresh and try again.');
      }
      throw error;
    }
    await this.queueJob(connection.id, 0);
    return this.view(auth.organizationId);
  }

  /** No primary app: nothing is written anywhere. Copies already made stay where they are. */
  async disable(auth: AuthContext): Promise<PrimarySyncView> {
    const current = await this.prisma.integrationConnection.findFirst({ where: { orgId: auth.organizationId, primarySync: true } });
    if (current) {
      await this.prisma.integrationConnection.update({ where: { id: current.id }, data: { primarySync: false } });
      this.audit.quietly({
        orgId: auth.organizationId,
        actorType: 'user',
        actorId: auth.userId,
        action: 'primary_sync.disabled',
        entityType: 'integration_connection',
        entityId: current.id,
        payload: { provider: current.provider, account: current.accountName },
      });
    }
    return this.view(auth.organizationId);
  }

  /** After the owner fixed the cause: clears the stop reason and the per-lead failures, and runs again. */
  async retry(auth: AuthContext): Promise<PrimarySyncView> {
    const current = await this.prisma.integrationConnection.findFirst({ where: { orgId: auth.organizationId, primarySync: true } });
    if (!current) throw new AppError('CONFLICT', 'Primary sync is not set up. Choose an app first.');
    const state = readTarget(current.primaryTarget);
    const primary = this.adapters.get(current.provider)?.primary;
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationConnection.update({ where: { id: current.id }, data: { primaryError: null, primaryErrorAt: null } });
      if (state && primary) {
        const objectType = primary.objectType(state.app);
        // A copy that could not be made is tried again from scratch; a refused update keeps its link.
        await tx.integrationRecord.deleteMany({ where: { connectionId: current.id, objectType, externalId: { startsWith: FAILED } } });
        await tx.integrationRecord.updateMany({ where: { connectionId: current.id, objectType, pushErrorAt: { not: null } }, data: { pushErrorAt: null, pushError: null, localCheckedAt: null } });
      }
    });
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'primary_sync.retried',
      entityType: 'integration_connection',
      entityId: current.id,
      payload: { provider: current.provider },
    });
    await this.queueJob(current.id, 0);
    return this.view(auth.organizationId);
  }

  /**
   * Approves, in one go, the leads that wait only because they were imported
   * from a connected app (see awaitingAppApproval), so they sync. The same as
   * approving each one on its lead: the reasons clear and, when the lead can
   * be contacted, outreach starts. Leads with something to check stay.
   */
  async approveWaiting(auth: AuthContext): Promise<PrimarySyncView> {
    const orgId = auth.organizationId;
    const approved = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; released: boolean }[]>`
        UPDATE leads AS l
           SET needs_review = false,
               review_reasons = '{}',
               automation_paused = CASE WHEN ${RELEASABLE_LEAD} THEN false ELSE l.automation_paused END,
               updated_at = now()
         WHERE ${awaitingAppApproval(orgId)}
        RETURNING l.id, NOT l.automation_paused AS released`;
      if (rows.length) {
        await this.audit.record(
          {
            orgId,
            actorType: 'user',
            actorId: auth.userId,
            action: 'primary_sync.leads_approved',
            entityType: 'organization',
            entityId: orgId,
            payload: { approved: rows.length, released: rows.filter((r) => r.released).length },
          },
          tx,
        );
      }
      return rows;
    });
    for (const row of approved) {
      this.leadState.quietly({ orgId, leadId: row.id, type: 'review_approved', source: 'user', actor: { type: 'user', id: auth.userId }, reason: 'Approved at review' });
    }
    // Sync them now instead of at the next sweep.
    const primary = await this.prisma.integrationConnection.findFirst({
      where: { orgId, primarySync: true, status: 'connected', primaryError: null },
      select: { id: true },
    });
    if (primary && approved.length) await this.queueJob(primary.id, 0);
    return this.view(orgId);
  }

  /** The owner read the notice about per-source two-way ending. */
  async dismissNotice(auth: AuthContext): Promise<PrimarySyncView> {
    const { count } = await this.prisma.integrationConnection.updateMany({ where: { orgId: auth.organizationId, writeBackEnabled: true }, data: { writeBackEnabled: false } });
    if (count) {
      this.audit.quietly({
        orgId: auth.organizationId,
        actorType: 'user',
        actorId: auth.userId,
        action: 'primary_sync.notice_dismissed',
        entityType: 'organization',
        entityId: auth.organizationId,
        payload: { connections: count },
      });
    }
    return this.view(auth.organizationId);
  }

  // ─── Scheduling ──────────────────────────────────────────────────────────

  /** Every PRIMARY_SYNC_INTERVAL_SECONDS: a job for each primary account (job ids dedupe). Safe on several instances. */
  async sweep(): Promise<void> {
    if (this.sweeping || !this.nango.configured || !this.config.get('INTEGRATION_WORKER_ENABLED', { infer: true })) return;
    heartbeat('primary-sync', this.intervalMs);
    this.sweeping = true;
    try {
      const rows = await this.prisma.integrationConnection.findMany({
        where: { primarySync: true, status: 'connected', primaryError: null },
        select: { id: true },
      });
      for (const row of rows) await this.queueJob(row.id, 0);
    } catch (error) {
      this.logger.warn(`Primary sync sweep failed: ${(error as Error).message}`);
    } finally {
      this.sweeping = false;
    }
  }

  async queueForOrg(orgId: string): Promise<void> {
    const row = await this.prisma.integrationConnection.findFirst({
      where: { orgId, primarySync: true, status: 'connected', primaryError: null },
      select: { id: true },
    });
    // A brand-new lead is held back by createStep until it is MIN_AGE_SECONDS old; the timer picks it up then.
    if (row) await this.queueJob(row.id, Math.min(COALESCE_MS, this.intervalMs));
  }

  /**
   * The app said these records changed (a webhook): they are read on the next
   * run, within seconds, instead of waiting for the timed read. Ids are kept
   * per account, so a burst of edits, or a job already queued, reads them once.
   */
  async readSoon(connectionId: string, externalIds: string[]): Promise<void> {
    const ids = [...new Set(externalIds.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 255))].slice(0, PENDING_READ_MAX);
    if (!ids.length) return;
    const key = this.pendingKey(connectionId);
    await this.redis.client.multi().sadd(key, ...ids).expire(key, PENDING_READ_TTL_SECONDS).exec();
    await this.queueJob(connectionId, COALESCE_MS);
  }

  private pendingKey(connectionId: string): string {
    return `${this.config.get('QUEUE_PREFIX', { infer: true }) ?? 'realtyva'}:primary-read:${connectionId}`;
  }

  async queueJob(connectionId: string, delay: number): Promise<void> {
    await this.queue.add(IntegrationSyncJob.Primary, { connectionId }, { jobId: `integration-primary-${connectionId}`, delay, removeOnComplete: true, removeOnFail: true });
  }

  // ─── The job ─────────────────────────────────────────────────────────────

  /**
   * Copies new leads, updates changed ones and reads edits back, for one
   * account. Throws NangoError RATE_LIMITED / UNAVAILABLE for the worker to
   * delay or retry; every other failure stops the copy with its reason.
   */
  async run(connectionId: string): Promise<{ created: number; updated: number; failed: number; read: number }> {
    const totals = { created: 0, updated: 0, failed: 0, read: 0 };
    const connection = await this.prisma.integrationConnection.findUnique({ where: { id: connectionId } });
    if (!connection?.primarySync || connection.status !== 'connected' || connection.primaryError) return totals;
    const adapter = this.adapters.get(connection.provider);
    const primary = adapter?.primary;
    if (!adapter || !primary) return totals;
    const state = readTarget(connection.primaryTarget);
    if (!state) {
      await this.stop(connection, `Choose ${adapter.displayName} as the primary app again: its settings are missing.`);
      return totals;
    }
    const job: Job = { connection, adapter, primary, state, ctx: this.context(connection, null), objectType: primary.objectType(state.app) };

    try {
      while (totals.created + totals.updated + totals.failed < PER_JOB) {
        // Switched away while this job ran: not one more write to this account.
        if (!(await this.stillPrimary(connection.id))) return totals;
        const created = await this.createStep(job);
        const updated = await this.updateStep(job);
        totals.created += created.done;
        totals.updated += updated.done;
        totals.failed += created.failed + updated.failed;
        if (created.read < STEP && updated.read < STEP) break;
      }
      if (await this.stillPrimary(connection.id)) totals.read += await this.pendingReadStep(job);
      if (await this.stillPrimary(connection.id)) totals.read += await this.readStep(job);
    } catch (error) {
      if (error instanceof NangoError && (error.kind === 'RATE_LIMITED' || error.kind === 'UNAVAILABLE')) throw error;
      if (error instanceof NangoError && error.kind === 'REAUTH') {
        await this.prisma.integrationConnection.updateMany({
          where: { id: connection.id, status: { in: ['connected', 'error'] } },
          data: {
            status: 'reauth_required',
            lastErrorCode: 'REAUTH_REQUIRED',
            lastErrorMessage: `${adapter.displayName} access was revoked or has expired. Reconnect to continue.`,
            lastErrorAt: new Date(),
          },
        });
        return totals;
      }
      // A refusal or a setup problem the owner must fix: copying pauses with the reason on the card.
      if (error instanceof NangoError || error instanceof HttpException) {
        await this.stop(connection, this.reason(error, adapter, primary));
        return totals;
      }
      // Anything else (the database, a bug) is not the owner's to fix: the queue retries, then the sweep.
      throw error;
    }
    if (totals.created + totals.updated + totals.failed >= PER_JOB) await this.queueJob(connection.id, 1_000);
    if (totals.created || totals.updated || totals.failed || totals.read) {
      this.logger.log(
        `Primary sync to ${adapter.displayName} (${state.summary}): ${totals.created} copied, ${totals.updated} updated, ${totals.failed} refused, ${totals.read} edits read back`,
      );
    }
    return totals;
  }

  /** Approved leads with no copy yet: find them in the app or create them, and link each at once. */
  private async createStep(job: Job): Promise<{ read: number; done: number; failed: number }> {
    const { connection, primary, ctx, state, objectType } = job;
    const retryBefore = new Date(Date.now() - RETRY_AFTER_MS);
    const ids = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT l.id FROM leads l
      WHERE l.organization_id = ${connection.orgId}::uuid
        AND l.merged_into_id IS NULL
        AND l.needs_review = false
        AND l.created_at < now() - make_interval(secs => ${MIN_AGE_SECONDS})
        AND NOT EXISTS (
          SELECT 1 FROM integration_records r
          WHERE r.connection_id = ${connection.id}::uuid AND r.lead_id = l.id AND r.object_type = ${objectType}
            -- A lead whose copy was refused is tried again after a while, or when it changes.
            AND NOT (r.external_id LIKE ${`${FAILED}%`} AND (r.push_error_at < ${retryBefore} OR l.updated_at > r.push_error_at))
        )
      ORDER BY l.created_at
      LIMIT ${STEP}`;
    if (!ids.length) return { read: 0, done: 0, failed: 0 };
    const leads = await this.leads(ids.map((r) => r.id));
    const rows = leads.map((lead) => this.row(lead, state.keys));
    const byLead = new Map(leads.map((l) => [l.id, l]));

    let done = 0;
    let failed = 0;
    const matched = await primary.match(ctx, state.app, rows);
    const toAttach = rows.filter((r) => matched.has(r.leadId));
    const toCreate = rows.filter((r) => !matched.has(r.leadId));

    for (let i = 0; i < toAttach.length; i += primary.batchSize) {
      const batch = toAttach.slice(i, i + primary.batchSize).map((r) => ({ row: r, externalId: matched.get(r.leadId)! }));
      const free = await this.unlinkedTargets(job, batch);
      for (const b of batch.filter((x) => !free.includes(x))) {
        failed++;
        await this.markCreateFailed(job, byLead.get(b.row.leadId)!, duplicateReason(job));
      }
      if (!free.length) continue;
      try {
        await primary.update(ctx, state.app, free.map((b) => ({ externalId: b.externalId, values: b.row.values })));
        done += await this.link(job, free.map((b) => ({ lead: byLead.get(b.row.leadId)!, externalId: b.externalId, values: b.row.values })));
      } catch (error) {
        if (!isRowRefusal(error)) throw error;
        for (const b of free) {
          try {
            await primary.update(ctx, state.app, [{ externalId: b.externalId, values: b.row.values }]);
            done += await this.link(job, [{ lead: byLead.get(b.row.leadId)!, externalId: b.externalId, values: b.row.values }]);
          } catch (rowError) {
            if (!isRowRefusal(rowError)) throw rowError;
            failed++;
            await this.markCreateFailed(job, byLead.get(b.row.leadId)!, `Could not sync: ${reasonOf(rowError)}`);
          }
        }
      }
    }

    for (let i = 0; i < toCreate.length; i += primary.batchSize) {
      const batch = toCreate.slice(i, i + primary.batchSize);
      try {
        const created = await this.createAndLink(job, batch, byLead);
        done += created.done;
        failed += created.failed;
      } catch (error) {
        if (!isRowRefusal(error) || batch.length === 1) {
          if (!isRowRefusal(error)) throw error;
          failed++;
          await this.markCreateFailed(job, byLead.get(batch[0].leadId)!, `Could not sync: ${reasonOf(error)}`);
          continue;
        }
        // One bad value fails the whole batch: create them one by one to find it.
        for (const row of batch) {
          try {
            const created = await this.createAndLink(job, [row], byLead);
            done += created.done;
            failed += created.failed;
          } catch (rowError) {
            if (!isRowRefusal(rowError)) throw rowError;
            failed++;
            await this.markCreateFailed(job, byLead.get(row.leadId)!, `Could not sync: ${reasonOf(rowError)}`);
          }
        }
      }
    }
    return { read: ids.length, done, failed };
  }

  /** Creates the copies, then links each at once: a crash after this must not create them again. */
  private async createAndLink(job: Job, rows: PrimaryRow[], byLead: Map<string, PrimaryLead>): Promise<{ done: number; failed: number }> {
    const made = await job.primary.create(job.ctx, job.state.app, rows);
    if (made.length !== rows.length) throw new AppError('UPSTREAM_ERROR', `${job.adapter.displayName} did not confirm every new record.`);
    const pairs = rows.map((row, i) => ({ row, externalId: made[i].externalId, existing: made[i].existing }));
    // The app found a person instead of making one (same email or phone): it may be one another lead already holds.
    const free = await this.unlinkedTargets(job, pairs);
    let failed = 0;
    for (const p of pairs.filter((x) => !free.includes(x))) {
      failed++;
      await this.markCreateFailed(job, byLead.get(p.row.leadId)!, duplicateReason(job));
    }
    const written: typeof pairs = free.filter((p) => !p.existing);
    // Found, and nobody else's: written now, like an attach. Their own fields are never part of the write.
    for (const p of free.filter((x) => x.existing)) {
      try {
        await job.primary.update(job.ctx, job.state.app, [{ externalId: p.externalId, values: p.row.values }]);
        written.push(p);
      } catch (error) {
        if (!isRowRefusal(error)) throw error;
        failed++;
        await this.markCreateFailed(job, byLead.get(p.row.leadId)!, `Could not sync: ${reasonOf(error)}`);
      }
    }
    const done = await this.link(job, written.map((p) => ({ lead: byLead.get(p.row.leadId)!, externalId: p.externalId, values: p.row.values })));
    return { done, failed };
  }

  /**
   * The pairs whose record no other live lead holds: not linked to another
   * lead, and not handed to an earlier lead of the same batch (two leads with
   * one email).
   */
  private async unlinkedTargets<T extends { row: PrimaryRow; externalId: string }>(job: Job, pairs: T[]): Promise<T[]> {
    if (!pairs.length) return [];
    const taken = await this.prisma.integrationRecord.findMany({
      where: { connectionId: job.connection.id, objectType: job.objectType, externalId: { in: pairs.map((p) => p.externalId) } },
      select: { externalId: true, leadId: true },
    });
    const owner = new Map(taken.map((t) => [t.externalId, t.leadId]));
    const claimed = new Map<string, string>();
    return pairs.filter((p) => {
      const holder = owner.get(p.externalId);
      if (holder && holder !== p.row.leadId) return false;
      const earlier = claimed.get(p.externalId);
      if (earlier && earlier !== p.row.leadId) return false;
      claimed.set(p.externalId, p.row.leadId);
      return true;
    });
  }

  /** Remembers each copy with both sides agreeing on what was just written. */
  private async link(job: Job, items: { lead: PrimaryLead; externalId: string; values: PrimaryValues }[]): Promise<number> {
    if (!items.length) return 0;
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationRecord.deleteMany({
        where: { connectionId: job.connection.id, objectType: job.objectType, externalId: { in: items.map((i) => `${FAILED}${i.lead.id}`) } },
      });
      for (const { lead, externalId, values } of items) {
        const both = twoWayPart(values);
        const data = {
          leadId: lead.id,
          contentHash: outHash(values),
          syncState: stateJson({ v: 1, local: { ...both }, remote: { ...both }, meta: {} }),
          localCheckedAt: lead.updatedAt,
          pushedAt: now,
          pushError: null,
          pushErrorAt: null,
          lastSeenAt: now,
        };
        await tx.integrationRecord.upsert({
          where: { connectionId_objectType_externalId: { connectionId: job.connection.id, objectType: job.objectType, externalId } },
          create: { orgId: job.connection.orgId, connectionId: job.connection.id, objectType: job.objectType, externalId, ...data },
          update: data,
        });
      }
    });
    return items.length;
  }

  /** A lead the app would not take: remembered with the reason, tried again later. */
  private async markCreateFailed(job: Job, lead: PrimaryLead, reason: string): Promise<void> {
    const externalId = `${FAILED}${lead.id}`;
    const data = { pushError: reason.slice(0, 500), pushErrorAt: new Date(), localCheckedAt: lead.updatedAt, leadId: lead.id };
    await this.prisma.integrationRecord.upsert({
      where: { connectionId_objectType_externalId: { connectionId: job.connection.id, objectType: job.objectType, externalId } },
      create: { orgId: job.connection.orgId, connectionId: job.connection.id, objectType: job.objectType, externalId, contentHash: '', ...data },
      update: data,
    });
  }

  /** Copies whose lead changed since it was last written: write what changed. */
  private async updateStep(job: Job): Promise<{ read: number; done: number; failed: number }> {
    const { connection, primary, ctx, state, objectType } = job;
    const retryBefore = new Date(Date.now() - RETRY_AFTER_MS);
    const due = await this.prisma.$queryRaw<DueRecord[]>`
      SELECT r.id, r.external_id, r.lead_id, r.sync_state, r.content_hash
      FROM integration_records r
      JOIN leads l ON l.id = r.lead_id
      WHERE r.connection_id = ${connection.id}::uuid
        AND r.object_type = ${objectType}
        AND r.external_id NOT LIKE ${`${FAILED}%`}
        -- Milliseconds: local_checked_at is a JS date, while raw SQL writes updated_at = now() in microseconds.
        AND (r.local_checked_at IS NULL OR date_trunc('milliseconds', l.updated_at) > r.local_checked_at)
        AND (r.push_error_at IS NULL OR r.push_error_at < ${retryBefore} OR date_trunc('milliseconds', l.updated_at) > r.push_error_at)
      ORDER BY l.updated_at
      LIMIT ${STEP}`;
    if (!due.length) return { read: 0, done: 0, failed: 0 };
    const byId = new Map((await this.leads(due.map((d) => d.lead_id))).map((l) => [l.id, l]));
    const fields = TWO_WAY_KEYS.filter((f) => state.keys.includes(f as PrimaryFieldKey));

    const writes: { record: DueRecord; lead: PrimaryLead; values: PrimaryValues; plan: CopyPlan; hash: string }[] = [];
    for (const record of due) {
      const lead = byId.get(record.lead_id);
      if (!lead) continue;
      if (lead.mergedIntoId) {
        await this.released(job, record, lead.mergedIntoId);
        continue;
      }
      const all = primaryValues(lead, state.keys, this.appUrl);
      const plan = planCopyOutbound(fields, localTwoWay(lead), readState(record.sync_state));
      const hash = outHash(all);
      if (!Object.keys(plan.changes).length && hash === record.content_hash) {
        // Nothing the copy does not already hold: a database write, never an API call.
        await this.settle(record.id, plan.next, {}, hash, lead.updatedAt, false);
        continue;
      }
      writes.push({ record, lead, values: { ...outPart(all), ...(plan.changes as PrimaryValues) }, plan, hash });
    }

    let done = 0;
    let failed = 0;
    for (let i = 0; i < writes.length; i += primary.batchSize) {
      const batch = writes.slice(i, i + primary.batchSize);
      try {
        await primary.update(ctx, state.app, batch.map((w) => ({ externalId: w.record.external_id, values: w.values })));
        for (const w of batch) await this.settle(w.record.id, w.plan.next, w.plan.changes, w.hash, w.lead.updatedAt, true);
        done += batch.length;
      } catch (error) {
        if (!isRowRefusal(error)) throw error;
        // One bad record fails the whole batch: write them one by one to find it.
        for (const w of batch) {
          try {
            await primary.update(ctx, state.app, [{ externalId: w.record.external_id, values: w.values }]);
            await this.settle(w.record.id, w.plan.next, w.plan.changes, w.hash, w.lead.updatedAt, true);
            done++;
          } catch (rowError) {
            if (!isRowRefusal(rowError)) throw rowError;
            if (isGone(rowError)) {
              // The copy was deleted in the app: forgotten, so the next run makes a new one (the lead is still approved).
              await this.prisma.integrationRecord.delete({ where: { id: w.record.id } });
              continue;
            }
            failed++;
            await this.prisma.integrationRecord.update({
              where: { id: w.record.id },
              data: { pushError: `Not saved: ${reasonOf(rowError)}`.slice(0, 500), pushErrorAt: new Date(), localCheckedAt: w.lead.updatedAt },
            });
          }
        }
      }
    }
    return { read: due.length, done, failed };
  }

  /** The copy now holds `pushed`: both sides agree on it. */
  private async settle(recordId: string, next: SyncState, pushed: SyncValues, hash: string, version: Date, wrote: boolean): Promise<void> {
    const now = new Date();
    await this.prisma.integrationRecord.update({
      where: { id: recordId },
      data: {
        syncState: stateJson(afterPush(next, pushed)),
        contentHash: hash,
        localCheckedAt: version,
        ...(wrote ? { pushedAt: now, pushError: null, pushErrorAt: null, lastSeenAt: now } : {}),
      },
    });
  }

  /**
   * The lead was merged into another. The copy follows the surviving lead when
   * that one has none; otherwise this copy is released in the app and forgotten.
   */
  private async released(job: Job, record: DueRecord, mergedIntoId: string): Promise<void> {
    let survivor = mergedIntoId;
    for (let i = 0; i < 5; i++) {
      const next = await this.prisma.lead.findUnique({ where: { id: survivor }, select: { mergedIntoId: true } });
      if (!next?.mergedIntoId) break;
      survivor = next.mergedIntoId;
    }
    const survivorCopy = await this.prisma.integrationRecord.findFirst({
      where: { connectionId: job.connection.id, objectType: job.objectType, leadId: survivor, NOT: { externalId: { startsWith: FAILED } } },
      select: { id: true },
    });
    if (!survivorCopy) {
      await this.prisma.$transaction([
        // The survivor now has a copy: a refused attempt to make it one is moot.
        this.prisma.integrationRecord.deleteMany({ where: { connectionId: job.connection.id, objectType: job.objectType, externalId: `${FAILED}${survivor}` } }),
        this.prisma.integrationRecord.update({ where: { id: record.id }, data: { leadId: survivor, localCheckedAt: null } }),
      ]);
      return;
    }
    try {
      await job.primary.release(job.ctx, job.state.app, record.external_id);
    } catch (error) {
      // Already gone in the app: nothing left to release.
      if (!isGone(error)) throw error;
    }
    await this.prisma.integrationRecord.delete({ where: { id: record.id } });
  }

  /**
   * Edits made in the app since the last read: two-way fields merge into the
   * lead; a RealtyVA-only value changed there is put back (at most once a day
   * per record). Every five minutes.
   */
  private async readStep(job: Job): Promise<number> {
    const { connection, primary, ctx, state, objectType } = job;
    const every = primary.readsByTime ? this.intervalMs : Math.max(this.intervalMs, BY_ID_READ_FLOOR_MS);
    // A little early is fine: the timer and the job do not tick at exactly the same moment.
    if (state.readAt && Date.now() - Date.parse(state.readAt) < every - 1_000) return 0;
    const startedAt = new Date();
    const since = state.readAt ? new Date(Date.parse(state.readAt) - this.readOverlapMs) : null;

    let changed = 0;
    const apply = async (records: PrimaryRecord[]) => {
      for (const record of records) if (await this.applyInbound(job, record, startedAt)) changed++;
    };
    if (primary.readsByTime) {
      await apply(await primary.read(ctx, state.app, { since, externalIds: [] }));
    } else {
      let cursor: string | null = null;
      for (;;) {
        const page: { id: string; externalId: string }[] = await this.prisma.integrationRecord.findMany({
          where: { connectionId: connection.id, objectType, NOT: { externalId: { startsWith: FAILED } }, ...(cursor ? { id: { gt: cursor } } : {}) },
          orderBy: { id: 'asc' },
          take: READ_CHUNK,
          select: { id: true, externalId: true },
        });
        if (!page.length) break;
        await apply(await primary.read(ctx, state.app, { since, externalIds: page.map((p) => p.externalId) }));
        cursor = page[page.length - 1].id;
        if (page.length < READ_CHUNK) break;
      }
    }
    // Merged into what is stored now, so a field change saved meanwhile is never overwritten.
    await this.prisma.$executeRaw`
      UPDATE "integration_connections"
      SET "primary_target" = jsonb_set("primary_target", '{readAt}', to_jsonb(${startedAt.toISOString()}::text))
      WHERE "id" = ${connection.id}::uuid AND "primary_target" IS NOT NULL`;
    return changed;
  }

  /**
   * Reads now the records the app said changed (readSoon), whatever the
   * timer says. Only records RealtyVA copied are read; the timed read is left
   * as it is. On a failure the ids go back for the next run.
   */
  private async pendingReadStep(job: Job): Promise<number> {
    const { connection, primary, ctx, state, objectType } = job;
    if (primary.readsByTime) return 0;
    const key = this.pendingKey(connection.id);
    const res = await this.redis.client.multi().smembers(key).del(key).exec();
    const ids = (res?.[0]?.[1] as string[] | undefined) ?? [];
    if (!ids.length) return 0;
    try {
      const linked = await this.prisma.integrationRecord.findMany({
        where: { connectionId: connection.id, objectType, externalId: { in: ids }, NOT: { externalId: { startsWith: FAILED } } },
        select: { externalId: true },
      });
      const startedAt = new Date();
      let changed = 0;
      for (let i = 0; i < linked.length; i += READ_CHUNK) {
        const records = await primary.read(ctx, state.app, { since: null, externalIds: linked.slice(i, i + READ_CHUNK).map((r) => r.externalId) });
        for (const record of records) if (await this.applyInbound(job, record, startedAt)) changed++;
      }
      return changed;
    } catch (error) {
      await this.redis.client.multi().sadd(key, ...ids).expire(key, PENDING_READ_TTL_SECONDS).exec().catch(() => undefined);
      throw error;
    }
  }

  /** One record read back. True when the lead changed. */
  private async applyInbound(job: Job, record: PrimaryRecord, startedAt: Date): Promise<boolean> {
    const { connection, state, objectType, adapter } = job;
    const fields = TWO_WAY_KEYS.filter((f) => state.keys.includes(f as PrimaryFieldKey));
    const remoteNow = twoWayPart(Object.fromEntries(Object.entries(record.values).filter(([k]) => fields.includes(k as SyncField))) as PrimaryValues);

    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM integration_records
          WHERE connection_id = ${connection.id}::uuid AND object_type = ${objectType} AND external_id = ${record.externalId.slice(0, 255)}
          FOR UPDATE`;
        // A record RealtyVA did not copy (a row typed into the table by hand) is not a lead: left alone.
        if (!locked.length) return false;
        const row = await tx.integrationRecord.findUniqueOrThrow({ where: { id: locked[0].id }, select: { id: true, leadId: true, syncState: true, pushedAt: true } });
        // Read before our own last write reached the app: this copy is stale; the next read sees the new one.
        if (row.pushedAt && row.pushedAt > startedAt) return false;
        if (!row.leadId) return false;
        const lead = await tx.lead.findUnique({ where: { id: row.leadId }, select: PRIMARY_LEAD_SELECT });
        if (!lead || lead.mergedIntoId || lead.orgId !== connection.orgId) return false;

        const stateNow = readState(row.syncState);
        const localNow = localTwoWay(lead);
        const merge = mergeInbound(fields, remoteNow, localNow, stateNow);
        // A new name typed in the Airtable "Name" column becomes the lead's first and last name.
        const renamed = this.nameEdit(state, record, lead, stateNow, remoteNow, localNow, merge.apply);
        if (renamed) {
          merge.apply.firstName = renamed.firstName;
          merge.apply.lastName = renamed.lastName;
          // The copy's own First / Last name cells still hold the old name: kept as the base, so the next write sends the new one.
          merge.next.local.firstName = stateNow.remote.firstName ?? null;
          merge.next.local.lastName = stateNow.remote.lastName ?? null;
        }
        const changedFields = Object.keys(merge.apply) as SyncField[];

        let version = lead.updatedAt;
        if (changedFields.length) {
          const data = await syncedLeadUpdate(tx, lead.orgId, merge.apply, lead.dncStatus);
          const updated = await tx.lead.update({ where: { id: lead.id }, data, select: { updatedAt: true } });
          version = updated.updatedAt;
          await this.leadState.record(
            {
              orgId: lead.orgId,
              leadId: lead.id,
              type: 'integration_synced',
              source: 'integration',
              reason: `Updated from ${adapter.displayName} (primary sync): ${changedFields.join(', ')}`,
              payload: { connectionId: connection.id, fields: changedFields, keptRealtyVA: merge.conflicts },
            },
            tx,
          );
        }

        // RealtyVA won a conflict: its value still has to go to the copy.
        const after = { ...localNow, ...merge.apply };
        let pending = Object.keys(planCopyOutbound(fields, after, merge.next).changes).length > 0;
        // A RealtyVA-only value changed in the app: put ours back, at most once a day per record.
        const next = merge.next;
        let hashReset = false;
        const lastDrift = Date.parse(next.meta.drift ?? '');
        if (!(lastDrift > Date.now() - DRIFT_EVERY_MS)) {
          const current = outPart(primaryValues(renamed ? { ...lead, ...renamed } : lead, state.keys, this.appUrl));
          const drifted = (Object.keys(current) as PrimaryFieldKey[]).some(
            (k) => k in record.values && !sameExport(compareKind(k), record.values[k], current[k] ?? null),
          );
          if (drifted) {
            next.meta = { ...next.meta, drift: new Date().toISOString() };
            hashReset = true;
            pending = true;
          }
        }
        await tx.integrationRecord.update({
          where: { id: row.id },
          data: {
            syncState: stateJson(next),
            lastSeenAt: new Date(),
            ...(hashReset ? { contentHash: '' } : {}),
            localCheckedAt: pending ? null : version,
          },
        });
        return changedFields.length > 0;
      },
      { timeout: 20_000 },
    );
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  /**
   * The name typed in the copy's "Name" column (Airtable), split into first
   * and last name, when it is a real edit: different from the name RealtyVA
   * would write, the copy's First / Last name cells not edited in the same
   * read (those win), and the lead's name not changed in RealtyVA since the
   * last sync (RealtyVA wins a conflict). Null otherwise.
   */
  private nameEdit(
    state: PrimaryTargetState,
    record: PrimaryRecord,
    lead: PrimaryLead,
    stateNow: SyncState,
    remoteNow: SyncValues,
    localNow: SyncValues,
    apply: SyncValues,
  ): { firstName: string; lastName: string | null } | null {
    if (!state.keys.includes('fullName') || !state.keys.includes('firstName') || !state.keys.includes('lastName')) return null;
    if (!('fullName' in record.values)) return null;
    const squash = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const typed = squash(record.values.fullName);
    if (!typed) return null;
    if (typed === squash(primaryValues(lead, ['fullName'], this.appUrl).fullName)) return null;
    if ('firstName' in apply || 'lastName' in apply) return null;
    for (const f of ['firstName', 'lastName'] as const) {
      if (!sameValue(f, remoteNow[f] ?? null, stateNow.remote[f] ?? null)) return null;
      if (!sameValue(f, localNow[f] ?? null, stateNow.local[f] ?? null)) return null;
    }
    const [first, ...rest] = typed.split(' ');
    const firstName = normalize('firstName', first);
    if (typeof firstName !== 'string') return null;
    const lastName = normalize('lastName', rest.join(' '));
    return { firstName, lastName: typeof lastName === 'string' ? lastName : null };
  }

  private row(lead: PrimaryLead, keys: readonly PrimaryFieldKey[]): PrimaryRow {
    return {
      leadId: lead.id,
      values: primaryValues(lead, keys, this.appUrl),
      email: lead.normalizedEmail ?? (lead.email ? lead.email.trim().toLowerCase() : null),
      phone: lead.normalizedPhone ?? null,
    };
  }

  private leads(ids: string[]): Promise<PrimaryLead[]> {
    return this.prisma.lead.findMany({ where: { id: { in: ids } }, select: PRIMARY_LEAD_SELECT });
  }

  private async stillPrimary(connectionId: string): Promise<boolean> {
    const row = await this.prisma.integrationConnection.findUnique({ where: { id: connectionId }, select: { primarySync: true, status: true, primaryError: true } });
    return Boolean(row?.primarySync && row.status === 'connected' && !row.primaryError);
  }

  /** Why copying stopped, in words the owner can act on. */
  private reason(error: unknown, adapter: IntegrationAdapter, primary: AdapterPrimary): string {
    const name = adapter.displayName;
    if (error instanceof NangoError) {
      if (error.kind === 'MISCONFIGURED') return `RealtyVA's ${name} integration is not set up correctly. Contact support.`;
      if (error.status === 403) {
        this.logger.warn(`${name} refused a primary sync write (403); the connection needs: ${primary.scopes.join(', ')}`);
        return `${name} did not allow RealtyVA to save the changes. ${primary.requirement} Then click Try again.`;
      }
      return `${name} returned an error (HTTP ${error.status ?? 'error'}): ${reasonOf(error)}`.slice(0, 500);
    }
    if (error instanceof HttpException) return error.message;
    return (error as Error).message || 'Syncing stopped.';
  }

  private async stop(connection: IntegrationConnection, reason: string): Promise<void> {
    this.logger.warn(`Primary sync stopped on connection ${connection.id}: ${reason}`);
    await this.prisma.integrationConnection.update({ where: { id: connection.id }, data: { primaryError: reason.slice(0, 500), primaryErrorAt: new Date() } });
    this.audit.quietly({
      orgId: connection.orgId,
      actorType: 'system',
      action: 'primary_sync.paused',
      entityType: 'integration_connection',
      entityId: connection.id,
      payload: { provider: connection.provider, reason: reason.slice(0, 300) },
    });
  }

  private async owned(orgId: string, id: string): Promise<IntegrationConnection> {
    const row = await this.prisma.integrationConnection.findFirst({ where: { id, orgId, status: { not: 'disconnected' } } });
    if (!row) throw new NotFoundException('That connected account no longer exists. Refresh the page.');
    return row;
  }

  private capable(connection: IntegrationConnection): { adapter: IntegrationAdapter; primary: AdapterPrimary } {
    const adapter = this.adapters.get(connection.provider);
    if (!adapter?.primary) throw new AppError('VALIDATION_ERROR', `${adapter?.displayName ?? connection.provider} cannot be used for primary sync.`);
    return { adapter, primary: adapter.primary };
  }

  private context(connection: IntegrationConnection, actorId: string | null): AdapterContext {
    return {
      connectionId: connection.id,
      orgId: connection.orgId,
      settings: connection.settings && typeof connection.settings === 'object' && !Array.isArray(connection.settings) ? (connection.settings as Record<string, unknown>) : {},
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

interface Job {
  connection: IntegrationConnection;
  adapter: IntegrationAdapter;
  primary: AdapterPrimary;
  state: PrimaryTargetState;
  ctx: AdapterContext;
  objectType: string;
}
