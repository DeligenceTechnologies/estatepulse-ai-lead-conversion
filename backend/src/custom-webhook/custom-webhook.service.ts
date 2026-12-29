import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectionMethod, CustomWebhookDeliveryStatus, CustomWebhookStatus, LeadSourceProvider, Prisma, type CustomWebhook } from '@prisma/client';
import { randomBytes, randomUUID } from 'node:crypto';
import { AuditService } from '@/audit/audit.service';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SecretBoxService } from '@/common/service/secret-box.service';
import { aad, sha256Hex } from '@/common/utils/crypto';
import type { IntegrationEnv } from '@/common/utils/interface';
import { EventsBus } from '@/events/events.bus';
import { needsSecret, type CustomAuth } from './auth';
import { CUSTOM_WEBHOOK_INGEST_ROUTE, SECRET_GRACE_MINUTES, TOKEN_PREFIX } from './constants';
import { CustomWebhookIngestService } from './custom-webhook-ingest.service';
import { flatten } from './flatten';
import { mapPayload, suggestFields, validateFields, type MappingField } from './mapping';
import { parseAuth, parseMapping, type CreateBody, type SaveMappingBody, type TestBody, type UpdateBody } from './schemas';

export interface Identity {
  organizationId: string;
  userId: string;
}

export interface CustomWebhookView {
  id: string;
  name: string;
  leadSourceId: string;
  status: CustomWebhookStatus;
  /** Null when the server has no PUBLIC_API_URL: nothing outside could reach it. */
  webhookUrl: string | null;
  tokenPrefix: string;
  auth: CustomAuth;
  deliveryIdHeader: string | null;
  secret: { last4: string | null; setAt: string | null; previousValidUntil: string | null } | null;
  mapping: { fields: MappingField[]; version: number; updatedAt: string | null };
  counts: { deliveries: number; held: number; failed: number; leads: number };
  droppedCount: number;
  lastDeliveryAt: string | null;
  lastLeadAt: string | null;
  lastRejected: { at: string; reason: string | null } | null;
  activatedAt: string | null;
  createdAt: string;
}

export interface DeliveryView {
  id: string;
  status: CustomWebhookDeliveryStatus;
  heldReason: string | null;
  outcome: string | null;
  leadId: string | null;
  errorMessage: string | null;
  attempts: number;
  usedPreviousSecret: boolean;
  receivedAt: string;
  processedAt: string | null;
}

type Row = CustomWebhook & { leadSource: { name: string } };

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/** The value a secret-bearing auth mode is checked against: long enough that guessing is hopeless. */
const newSecret = (): string => randomBytes(32).toString('base64url');

/**
 * The owner's side of a custom webhook: create it, read the first payload, map
 * it, try the mapping, switch it on, pause, rotate the secret, delete.
 *
 * Each webhook owns one lead source (provider CUSTOM), so its leads carry the
 * webhook's name everywhere a source is shown. The organization always comes
 * from the session: an id from another organization is simply not found.
 */
/** How long the answer to Resume or Switch on waits for the held deliveries to be processed. */
export const RELEASE_WAIT_MS = 5_000;

@Injectable()
export class CustomWebhookService {
  private readonly logger = new Logger(CustomWebhookService.name);
  private readonly publicUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly audit: AuditService,
    private readonly events: EventsBus,
    private readonly ingest: CustomWebhookIngestService,
    config: ConfigService<IntegrationEnv, true>,
  ) {
    this.publicUrl = (config.get('PUBLIC_API_URL', { infer: true }) ?? '').replace(/\/+$/, '');
  }

  async list(organizationId: string): Promise<CustomWebhookView[]> {
    const rows = await this.prisma.customWebhook.findMany({
      where: { orgId: organizationId },
      include: { leadSource: { select: { name: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return this.views(rows);
  }

  async get(organizationId: string, id: string): Promise<CustomWebhookView> {
    return this.view(await this.row(organizationId, id));
  }

  /** Creates the webhook listening. The URL can be copied again later; the secret is returned only now. */
  async create(who: Identity, body: CreateBody): Promise<CustomWebhookView & { newSecret: string | null }> {
    if (!this.secrets.enabled) {
      throw new AppError('CONFLICT', 'Webhooks need INTEGRATION_ENCRYPTION_KEY to be set on the server.');
    }
    await this.assertNameFree(who.organizationId, body.name);

    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const secret = needsSecret(body.auth) ? newSecret() : null;
    const id = await this.prisma.$transaction(async (tx) => {
      const source = await tx.leadSource.create({
        data: {
          orgId: who.organizationId,
          name: body.name,
          code: `custom-${randomBytes(4).toString('hex')}`,
          provider: LeadSourceProvider.CUSTOM,
          connectionMethod: ConnectionMethod.API,
        },
        select: { id: true },
      });
      // The id is chosen here, not by the database: the sealed token and secret are bound to it.
      const webhookId = randomUUID();
      await tx.customWebhook.create({
        data: {
          id: webhookId,
          orgId: who.organizationId,
          leadSourceId: source.id,
          tokenHash: sha256Hex(token),
          tokenPrefix: token.slice(0, 12),
          tokenEnc: this.secrets.seal(token, aad.customWebhookToken(who.organizationId, webhookId)),
          auth: body.auth as Prisma.InputJsonValue,
          deliveryIdHeader: body.deliveryIdHeader ?? null,
          ...(secret ? this.sealedSecret(who.organizationId, webhookId, secret) : {}),
          createdById: who.userId,
        },
      });
      await this.audit.record(
        {
          orgId: who.organizationId,
          actorType: 'user',
          actorId: who.userId,
          action: 'custom_webhook.created',
          entityType: 'custom_webhook',
          entityId: webhookId,
          payload: { name: body.name, auth: body.auth.mode },
        },
        tx,
      );
      return webhookId;
    });
    return { ...(await this.get(who.organizationId, id)), newSecret: secret };
  }

  /** Renames, changes how deliveries prove themselves, or rotates the secret. A new secret is returned once. */
  async update(who: Identity, id: string, body: UpdateBody): Promise<CustomWebhookView & { newSecret: string | null }> {
    const row = await this.row(who.organizationId, id);
    const name = body.name?.trim();
    if (name && name.toLowerCase() !== row.leadSource.name.toLowerCase()) await this.assertNameFree(who.organizationId, name, row.leadSourceId);

    const currentAuth = parseAuth(row.auth) ?? { mode: 'none' as const };
    const nextAuth = (body.auth as CustomAuth | undefined) ?? currentAuth;
    const modeChanged = JSON.stringify(nextAuth) !== JSON.stringify(currentAuth);
    // A mode that needs a secret gets a fresh one when it is new, changed, or a rotation was asked for.
    const mint = needsSecret(nextAuth) && (body.rotateSecret === true || modeChanged || !row.secretEnc);
    if (body.rotateSecret && !needsSecret(nextAuth)) throw new AppError('CONFLICT', 'This webhook does not use a secret');
    const secret = mint ? newSecret() : null;

    const data: Prisma.CustomWebhookUpdateInput = {};
    if (body.auth) data.auth = nextAuth as Prisma.InputJsonValue;
    if (body.deliveryIdHeader !== undefined) data.deliveryIdHeader = body.deliveryIdHeader;
    if (secret) {
      Object.assign(data, this.sealedSecret(who.organizationId, row.id, secret), {
        // The replaced secret keeps working for the grace window, so the sender can be updated without losing a delivery.
        previousSecretEnc: row.secretEnc,
        previousSecretValidUntil: row.secretEnc ? new Date(Date.now() + SECRET_GRACE_MINUTES * 60_000) : null,
      });
    } else if (!needsSecret(nextAuth)) {
      Object.assign(data, { secretEnc: null, secretLast4: null, secretSetAt: null, previousSecretEnc: null, previousSecretValidUntil: null });
    }

    await this.prisma.$transaction(async (tx) => {
      if (name && name !== row.leadSource.name) await tx.leadSource.update({ where: { id: row.leadSourceId }, data: { name } });
      if (Object.keys(data).length) await tx.customWebhook.update({ where: { id: row.id }, data });
      await this.audit.record(
        {
          orgId: who.organizationId,
          actorType: 'user',
          actorId: who.userId,
          action: secret && !modeChanged ? 'custom_webhook.secret_rotated' : 'custom_webhook.updated',
          entityType: 'custom_webhook',
          entityId: row.id,
          payload: { ...(name ? { name } : {}), auth: nextAuth.mode, deliveryIdHeader: body.deliveryIdHeader ?? null },
        },
        tx,
      );
    });
    return { ...(await this.get(who.organizationId, row.id)), newSecret: secret };
  }

  /**
   * Deletes the webhook: its URL stops working at once and its deliveries go.
   * Its lead source is archived, not deleted, so the leads it made keep saying
   * where they came from.
   */
  async remove(who: Identity, id: string): Promise<void> {
    const row = await this.row(who.organizationId, id);
    await this.prisma.$transaction(async (tx) => {
      await tx.customWebhook.delete({ where: { id: row.id } });
      await tx.leadSource.update({ where: { id: row.leadSourceId }, data: { archivedAt: new Date(), isActive: false } });
      await this.audit.record(
        {
          orgId: who.organizationId,
          actorType: 'user',
          actorId: who.userId,
          action: 'custom_webhook.deleted',
          entityType: 'custom_webhook',
          entityId: row.id,
          payload: { name: row.leadSource.name },
        },
        tx,
      );
    });
  }

  /** The latest payload as mappable JSON paths, with a suggested mapping. */
  async sample(organizationId: string, id: string) {
    const row = await this.row(organizationId, id);
    const base = await this.view(row);
    const latest = await this.latestDelivery(row.id);
    if (!latest) return { ...base, delivery: null, paths: [], truncated: false, suggested: [] as MappingField[] };
    const { leaves, truncated } = flatten(latest.payload);
    return {
      ...base,
      delivery: { id: latest.id, receivedAt: latest.receivedAt.toISOString(), held: latest.status === CustomWebhookDeliveryStatus.held },
      paths: leaves,
      truncated,
      suggested: suggestFields(leaves),
    };
  }

  async saveMapping(who: Identity, id: string, body: SaveMappingBody): Promise<CustomWebhookView> {
    const row = await this.row(who.organizationId, id);
    const fields = this.checked(body.fields, 'saved');
    const updated = await this.prisma.customWebhook.update({
      where: { id: row.id },
      data: { mapping: { fields } as unknown as Prisma.InputJsonValue, mappingVersion: { increment: 1 }, mappingUpdatedAt: new Date() },
      include: { leadSource: { select: { name: true } } },
    });
    await this.record(who, row.id, 'custom_webhook.mapping_saved', { fields: fields.length, version: updated.mappingVersion });
    return this.view(updated);
  }

  /** A dry run over the latest payload: the draft on screen when `fields` is sent, the saved mapping otherwise. Writes nothing. */
  async test(organizationId: string, id: string, body: TestBody) {
    const row = await this.row(organizationId, id);
    const latest = await this.latestDelivery(row.id);
    if (!latest) throw new AppError('CONFLICT', 'No payload has arrived yet. Send one to the webhook URL first.');
    let fields: MappingField[];
    if (body.fields) fields = this.checked(body.fields, 'tried');
    else {
      fields = parseMapping(row.mapping);
      if (fields.length === 0) throw new AppError('CONFLICT', 'Save a mapping first');
    }
    const mapped = mapPayload(latest.payload, fields);
    return {
      delivery: { id: latest.id, receivedAt: latest.receivedAt.toISOString() },
      preview: {
        wouldCreate: mapped.wouldCreate,
        values: Object.fromEntries(Object.entries(mapped.values).filter(([, v]) => v !== null)),
        consent: mapped.consent,
        customFields: mapped.customFields,
        reviewReasons: mapped.reviewReasons,
        warnings: mapped.warnings,
      },
    };
  }

  /**
   * Switches the webhook on. Deliveries held while it was being set up are then
   * processed in the background; their leads are created paused and flagged
   * for review, because nobody had checked the mapping on them.
   */
  async activate(who: Identity, id: string): Promise<CustomWebhookView & { released: number }> {
    const row = await this.row(who.organizationId, id);
    if (parseMapping(row.mapping).length === 0) throw new AppError('CONFLICT', 'Save a mapping before switching the webhook on');
    if (row.status === CustomWebhookStatus.active) return { ...(await this.view(row)), released: 0 };
    const held = await this.setStatus(who, row, CustomWebhookStatus.active, 'custom_webhook.activated');
    await this.settleRelease(row.id);
    return { ...(await this.get(who.organizationId, row.id)), released: held };
  }

  /** Held deliveries stay held while paused; resuming processes them as ordinary deliveries. */
  async pause(who: Identity, id: string): Promise<CustomWebhookView> {
    const row = await this.row(who.organizationId, id);
    if (row.status !== CustomWebhookStatus.active) throw new AppError('CONFLICT', 'Only a webhook that is on can be paused');
    await this.setStatus(who, row, CustomWebhookStatus.paused, 'custom_webhook.paused');
    return this.get(who.organizationId, row.id);
  }

  async resume(who: Identity, id: string): Promise<CustomWebhookView & { released: number }> {
    const row = await this.row(who.organizationId, id);
    if (row.status !== CustomWebhookStatus.paused) throw new AppError('CONFLICT', 'This webhook is not paused');
    const held = await this.setStatus(who, row, CustomWebhookStatus.active, 'custom_webhook.resumed');
    await this.settleRelease(row.id);
    return { ...(await this.get(who.organizationId, row.id)), released: held };
  }

  /** Processes what is still held or failed on a webhook that is on (a release interrupted by a restart, a failure since fixed). */
  async retry(who: Identity, id: string): Promise<CustomWebhookView & { released: number }> {
    const row = await this.row(who.organizationId, id);
    if (row.status !== CustomWebhookStatus.active) throw new AppError('CONFLICT', 'Switch the webhook on first');
    const pending = await this.prisma.customWebhookDelivery.count({
      where: { webhookId: row.id, status: { in: [CustomWebhookDeliveryStatus.held, CustomWebhookDeliveryStatus.failed] } },
    });
    this.releaseInBackground(row.id);
    await this.record(who, row.id, 'custom_webhook.retried', { pending });
    return { ...(await this.view(row)), released: pending };
  }

  async deliveries(organizationId: string, id: string): Promise<DeliveryView[]> {
    const row = await this.row(organizationId, id);
    const rows = await this.prisma.customWebhookDelivery.findMany({
      where: { webhookId: row.id },
      orderBy: { receivedAt: 'desc' },
      take: 50,
      select: {
        id: true,
        status: true,
        heldReason: true,
        outcome: true,
        leadId: true,
        errorMessage: true,
        attempts: true,
        usedPreviousSecret: true,
        receivedAt: true,
        processedAt: true,
      },
    });
    return rows.map((d) => ({ ...d, receivedAt: d.receivedAt.toISOString(), processedAt: iso(d.processedAt) }));
  }

  // --- helpers ----------------------------------------------------------------

  private async row(organizationId: string, id: string): Promise<Row> {
    const row = await this.prisma.customWebhook.findFirst({
      where: { id, orgId: organizationId },
      include: { leadSource: { select: { name: true } } },
    });
    if (!row) throw new AppError('NOT_FOUND', 'No such webhook');
    return row;
  }

  private async assertNameFree(organizationId: string, name: string, exceptSourceId?: string): Promise<void> {
    const taken = await this.prisma.leadSource.findFirst({
      where: {
        orgId: organizationId,
        archivedAt: null,
        name: { equals: name, mode: 'insensitive' },
        ...(exceptSourceId ? { id: { not: exceptSourceId } } : {}),
      },
      select: { id: true },
    });
    if (taken) throw new AppError('CONFLICT', `A lead source called "${name}" already exists. Choose another name.`);
  }

  private sealedSecret(orgId: string, webhookId: string, secret: string) {
    return {
      secretEnc: this.secrets.seal(secret, aad.customWebhookSecret(orgId, webhookId)),
      secretLast4: secret.slice(-4),
      secretSetAt: new Date(),
    };
  }

  /** Validates a mapping; a VALIDATION_ERROR with one detail per wrong row otherwise. */
  private checked(fields: MappingField[], verb: 'saved' | 'tried'): MappingField[] {
    const clean = fields.map((f) => ({ path: f.path, target: f.target, ...(f.target === 'custom' && f.customName ? { customName: f.customName.trim() } : {}) }));
    const errors = validateFields(fields);
    if (errors.length) throw new AppError('VALIDATION_ERROR', `The mapping needs a change before it can be ${verb}`, errors);
    return clean;
  }

  /** The newest delivery: the one the owner maps from and tries mappings on. */
  private latestDelivery(webhookId: string) {
    return this.prisma.customWebhookDelivery.findFirst({
      where: { webhookId },
      orderBy: { receivedAt: 'desc' },
      select: { id: true, receivedAt: true, payload: true, status: true },
    });
  }

  /** Moves the webhook to `status`, then releases what it holds when it is now on. Returns how many deliveries were held. */
  private async setStatus(who: Identity, row: Row, status: CustomWebhookStatus, action: string): Promise<number> {
    const moved = await this.prisma.customWebhook.updateMany({
      where: { id: row.id, status: row.status },
      data: { status, ...(status === CustomWebhookStatus.active && !row.activatedAt ? { activatedAt: new Date() } : {}) },
    });
    if (moved.count === 0) throw new AppError('CONFLICT', 'The webhook changed while you were looking at it. Refresh and try again.');
    const held =
      status === CustomWebhookStatus.active
        ? await this.prisma.customWebhookDelivery.count({ where: { webhookId: row.id, status: CustomWebhookDeliveryStatus.held } })
        : 0;
    await this.record(who, row.id, action, { from: row.status, to: status, held });
    if (status === CustomWebhookStatus.active) this.releaseInBackground(row.id);
    this.events.publish({ organizationId: row.orgId, type: 'delivery.received', leadSourceId: row.leadSourceId });
    return held;
  }

  private releaseInBackground(webhookId: string): void {
    const release = this.ingest.releaseHeld(webhookId).then(
      () => undefined,
      (error) => {
        this.logger.error(`Custom webhook ${webhookId}: releasing held deliveries failed: ${error instanceof Error ? error.message : String(error)}`);
      },
    );
    this.releases.set(webhookId, release);
    void release.finally(() => this.releases.get(webhookId) === release && this.releases.delete(webhookId));
  }

  /** The release a status change just started, by webhook, so the answer to Resume can wait a moment for it. */
  private readonly releases = new Map<string, Promise<void>>();

  /**
   * Gives a release just started a few seconds to finish before the webhook is read back, so the page that
   * resumed it shows what is true ("0 waiting") and not the count from before (QA Q9: it looked as if Resume
   * had released nothing). A long backlog goes on in the background as before.
   */
  private async settleRelease(webhookId: string): Promise<void> {
    const release = this.releases.get(webhookId);
    if (!release) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([release, new Promise<void>((resolve) => (timer = setTimeout(resolve, RELEASE_WAIT_MS)))]);
    clearTimeout(timer);
  }

  private record(who: Identity, webhookId: string, action: string, payload: Prisma.InputJsonObject): Promise<void> {
    return this.audit.record({
      orgId: who.organizationId,
      actorType: 'user',
      actorId: who.userId,
      action,
      entityType: 'custom_webhook',
      entityId: webhookId,
      payload,
    });
  }

  private url(row: CustomWebhook): string | null {
    if (!this.publicUrl) return null;
    try {
      return `${this.publicUrl}/${CUSTOM_WEBHOOK_INGEST_ROUTE}/${this.secrets.open(row.tokenEnc, aad.customWebhookToken(row.orgId, row.id))}`;
    } catch (error) {
      this.logger.error(`Custom webhook ${row.id}: its URL token could not be opened: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    }
  }

  private async view(row: Row): Promise<CustomWebhookView> {
    return (await this.views([row]))[0];
  }

  /** Views for several webhooks with their counts in two grouped queries. */
  private async views(rows: Row[]): Promise<CustomWebhookView[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [byStatus, byLeads] = await Promise.all([
      this.prisma.customWebhookDelivery.groupBy({ by: ['webhookId', 'status'], where: { webhookId: { in: ids } }, _count: { _all: true } }),
      this.prisma.lead.groupBy({ by: ['leadSourceId'], where: { leadSourceId: { in: rows.map((r) => r.leadSourceId) }, mergedIntoId: null }, _count: { _all: true } }),
    ]);
    return rows.map((row) => {
      const mine = byStatus.filter((g) => g.webhookId === row.id);
      const count = (s: CustomWebhookDeliveryStatus) => mine.find((g) => g.status === s)?._count._all ?? 0;
      const auth = parseAuth(row.auth) ?? { mode: 'none' as const };
      return {
        id: row.id,
        name: row.leadSource.name,
        leadSourceId: row.leadSourceId,
        status: row.status,
        webhookUrl: this.url(row),
        tokenPrefix: row.tokenPrefix,
        auth,
        deliveryIdHeader: row.deliveryIdHeader,
        secret: needsSecret(auth)
          ? { last4: row.secretLast4, setAt: iso(row.secretSetAt), previousValidUntil: row.previousSecretValidUntil && row.previousSecretValidUntil > new Date() ? iso(row.previousSecretValidUntil) : null }
          : null,
        mapping: { fields: parseMapping(row.mapping), version: row.mappingVersion, updatedAt: iso(row.mappingUpdatedAt) },
        counts: {
          deliveries: mine.reduce((n, g) => n + g._count._all, 0),
          held: count(CustomWebhookDeliveryStatus.held),
          failed: count(CustomWebhookDeliveryStatus.failed),
          leads: byLeads.find((g) => g.leadSourceId === row.leadSourceId)?._count._all ?? 0,
        },
        droppedCount: row.droppedCount,
        lastDeliveryAt: iso(row.lastDeliveryAt),
        lastLeadAt: iso(row.lastLeadAt),
        lastRejected: row.lastRejectedAt ? { at: row.lastRejectedAt.toISOString(), reason: row.lastRejectedReason } : null,
        activatedAt: iso(row.activatedAt),
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}
