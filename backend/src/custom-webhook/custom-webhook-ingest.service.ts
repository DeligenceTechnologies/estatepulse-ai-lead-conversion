import { Injectable, Logger } from '@nestjs/common';
import { CustomWebhookDeliveryStatus, CustomWebhookStatus, Prisma, type CustomWebhook } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ConnectionAlertService } from '@/common/service/connection-alert.service';
import { SecretBoxService } from '@/common/service/secret-box.service';
import { aad, sha256Hex } from '@/common/utils/crypto';
import { EventsBus } from '@/events/events.bus';
import { authHeaderName, headerValue, verifyCustomAuth, type CustomAuth } from './auth';
import { HELD_AWAITING_MAPPING, HELD_CAP, HELD_PAUSED, LIVE_DELIVERIES_PER_HOUR, RELEASE_BATCH, TOKEN_PATTERN } from './constants';
import { CustomWebhookLeadsService, type LeadOutcome } from './custom-webhook-leads.service';
import { parseAuth, parseMapping } from './schemas';

/**
 * Outcome of one request to a webhook URL. The controller maps these onto HTTP
 * statuses; nothing here throws for an ordinary business failure.
 */
export type CustomIngestResult =
  | { kind: 'processed'; deliveryId: string; outcome: LeadOutcome['kind'] }
  | { kind: 'duplicate'; deliveryId: string }
  | { kind: 'held'; deliveryId: string; reason: typeof HELD_AWAITING_MAPPING | typeof HELD_PAUSED }
  | { kind: 'dropped'; reason: 'held_backlog_full' }
  | { kind: 'rejected'; reason: 'invalid_signature' | 'signature_required' }
  | { kind: 'invalid_payload'; detail: string }
  | { kind: 'failed'; deliveryId: string }
  | { kind: 'unknown_token' };

/** A delivery that failed this many times is left for the owner to look at. */
const MAX_ATTEMPTS = 5;
/** A delivery claimed longer ago than this and still not finished was interrupted (a restart): it may be claimed again. */
const STALE_CLAIM_MS = 2 * 60_000;
/** Marks a delivery claimed for processing; replaced by the outcome or the error once it finishes. */
const IN_PROGRESS = 'Processing was interrupted; it will be retried';

const KEPT_HEADERS = ['content-type', 'content-length', 'user-agent', 'x-forwarded-for'];

/**
 * Only headers worth reading in support. The auth header carries a secret (or a
 * MAC over the body) and is stored as a marker; the delivery-id header, when one
 * is configured, is kept because it is the sender's own reference.
 */
function redactHeaders(headers: Record<string, unknown>, auth: CustomAuth | null, deliveryIdHeader: string | null): Record<string, string> {
  const keep = new Set(KEPT_HEADERS);
  if (deliveryIdHeader) keep.add(deliveryIdHeader);
  const secretHeader = auth ? authHeaderName(auth) : null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (key === secretHeader) out[key] = '[present, redacted]';
    else if (keep.has(key)) out[key] = (Array.isArray(v) ? v.join(', ') : String(v)).slice(0, 500);
  }
  return out;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 500);

type WebhookWithSource = CustomWebhook & { leadSource: { id: string; name: string; archivedAt: Date | null } };

/**
 * The public side of a custom webhook: resolve the token, prove the sender,
 * store the delivery, and (when the webhook is on) make the lead before
 * answering. Deliveries that arrive while the webhook is being set up or is
 * paused are stored and held; switching it on or resuming releases them.
 */
@Injectable()
export class CustomWebhookIngestService {
  private readonly logger = new Logger(CustomWebhookIngestService.name);
  /** Webhooks whose held deliveries this process is releasing, so two releases never overlap. */
  private readonly releasing = new Set<string>();

  constructor(
    // Unscoped by necessity: the token in the URL is how the organization is found. Everything after the lookup stays inside it.
    private readonly prisma: PrismaService,
    private readonly secrets: SecretBoxService,
    private readonly events: EventsBus,
    private readonly leads: CustomWebhookLeadsService,
    private readonly alerts: ConnectionAlertService,
  ) {}

  async receive(params: { token: string; rawBody: Buffer; body: unknown; headers: Record<string, unknown> }): Promise<CustomIngestResult> {
    const { token, rawBody, body, headers } = params;
    if (!TOKEN_PATTERN.test(token)) return { kind: 'unknown_token' };

    const webhook = await this.prisma.customWebhook.findUnique({
      where: { tokenHash: sha256Hex(token) },
      include: { leadSource: { select: { id: true, name: true, archivedAt: true } } },
    });
    if (!webhook || webhook.leadSource.archivedAt) return { kind: 'unknown_token' };

    // --- Authentication: fails closed on a config it cannot read. --------------
    const auth = parseAuth(webhook.auth);
    const verdict = this.verify(webhook, auth, rawBody, headers);
    if (!verdict.ok) {
      await this.prisma.customWebhook.update({
        where: { id: webhook.id },
        data: { lastRejectedAt: new Date(), lastRejectedReason: verdict.reason },
      });
      this.logger.warn(`Custom webhook ${webhook.id} refused a delivery: ${verdict.reason}`);
      return { kind: 'rejected', reason: verdict.reason };
    }

    if (!isPlainObject(body)) return { kind: 'invalid_payload', detail: 'The body must be a JSON object or form fields' };

    const deliveryId = webhook.deliveryIdHeader ? headerValue(headers, webhook.deliveryIdHeader)?.trim() || null : null;
    const payloadHash = sha256Hex(rawBody);
    // The sender's delivery id when it sends one, else the bytes themselves: a retry of a delivery we hold is a no-op.
    const dedupeKey = deliveryId ? `id:${deliveryId.slice(0, 120)}` : `sha256:${payloadHash}`;

    const status =
      webhook.status === CustomWebhookStatus.active && (await this.pausedForFlood(webhook)) ? CustomWebhookStatus.paused : webhook.status;
    const heldReason =
      status === CustomWebhookStatus.listening
        ? HELD_AWAITING_MAPPING
        : status === CustomWebhookStatus.paused
          ? HELD_PAUSED
          : null;

    if (heldReason) {
      const backlog = await this.prisma.customWebhookDelivery.count({
        where: { webhookId: webhook.id, status: CustomWebhookDeliveryStatus.held },
      });
      if (backlog >= HELD_CAP) {
        // Unless it is a retry of one we already hold, which costs nothing.
        const known = await this.prisma.customWebhookDelivery.findUnique({
          where: { webhookId_dedupeKey: { webhookId: webhook.id, dedupeKey } },
          select: { id: true },
        });
        if (known) return { kind: 'duplicate', deliveryId: known.id };
        await this.prisma.customWebhook.update({ where: { id: webhook.id }, data: { droppedCount: { increment: 1 } } });
        this.events.publish({ organizationId: webhook.orgId, type: 'delivery.received', leadSourceId: webhook.leadSourceId });
        this.logger.warn(`Custom webhook ${webhook.id} dropped a delivery: ${backlog} already held`);
        return { kind: 'dropped', reason: 'held_backlog_full' };
      }
    }

    const now = new Date();
    const created = await this.prisma.customWebhookDelivery.createManyAndReturn({
      data: [
        {
          orgId: webhook.orgId,
          webhookId: webhook.id,
          dedupeKey,
          status: CustomWebhookDeliveryStatus.held,
          heldReason,
          payload: body as Prisma.InputJsonValue,
          payloadHash,
          headers: redactHeaders(headers, auth, webhook.deliveryIdHeader),
          contentLength: rawBody.byteLength,
          usedPreviousSecret: verdict.usedPrevious,
          receivedAt: now,
        },
      ],
      // ON CONFLICT (webhook_id, dedupe_key) DO NOTHING.
      skipDuplicates: true,
      select: { id: true },
    });

    if (created.length === 0) {
      const existing = await this.prisma.customWebhookDelivery.findUnique({
        where: { webhookId_dedupeKey: { webhookId: webhook.id, dedupeKey } },
        select: { id: true, status: true },
      });
      if (!existing) return { kind: 'failed', deliveryId: '' };
      // A retry of a delivery that failed: the sender is giving us another go.
      if (existing.status === CustomWebhookDeliveryStatus.failed && !heldReason) {
        return this.processLive(webhook, existing.id, deliveryId);
      }
      return { kind: 'duplicate', deliveryId: existing.id };
    }

    const id = created[0].id;
    await this.prisma.customWebhook.update({ where: { id: webhook.id }, data: { lastDeliveryAt: now } });
    this.events.publish({ organizationId: webhook.orgId, type: 'delivery.received', leadSourceId: webhook.leadSourceId });

    if (heldReason) return { kind: 'held', deliveryId: id, reason: heldReason };
    return this.processLive(webhook, id, deliveryId);
  }

  /**
   * Processes the held (and earlier failed) deliveries of a webhook that is on,
   * oldest first. Safe to call at any time: each delivery is claimed before it
   * is processed, so no delivery makes two leads. Returns how many it processed.
   */
  async releaseHeld(webhookId: string): Promise<number> {
    if (this.releasing.has(webhookId)) return 0;
    this.releasing.add(webhookId);
    let processed = 0;
    let anyLead = false;
    let orgId: string | null = null;
    let leadSourceId: string | null = null;
    try {
      for (;;) {
        const webhook = await this.prisma.customWebhook.findUnique({
          where: { id: webhookId },
          include: { leadSource: { select: { id: true, name: true, archivedAt: true } } },
        });
        if (!webhook || webhook.status !== CustomWebhookStatus.active || webhook.leadSource.archivedAt) break;
        orgId = webhook.orgId;
        leadSourceId = webhook.leadSourceId;

        const batch = await this.prisma.customWebhookDelivery.findMany({
          where: {
            webhookId,
            OR: [
              { status: CustomWebhookDeliveryStatus.held },
              { status: CustomWebhookDeliveryStatus.failed, attempts: { lt: MAX_ATTEMPTS }, processedAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) } },
            ],
          },
          orderBy: { receivedAt: 'asc' },
          take: RELEASE_BATCH,
          select: { id: true },
        });
        if (batch.length === 0) break;

        let progressed = 0;
        for (const { id } of batch) {
          const result = await this.processOne(webhook, id, { force: false });
          if (result === 'not_claimed') continue;
          progressed++;
          processed++;
          if (result === 'created' || result === 'attached') anyLead = true;
        }
        // Everything in the batch was taken by someone else: let them finish.
        if (progressed === 0) break;
      }
    } finally {
      this.releasing.delete(webhookId);
    }
    if (anyLead && orgId) this.events.publish({ organizationId: orgId, type: 'lead.created', leadSourceId });
    if (processed > 0) this.logger.log(`Custom webhook ${webhookId}: released ${processed} held deliveries`);
    return processed;
  }

  // --- helpers ----------------------------------------------------------------

  private async processLive(webhook: WebhookWithSource, deliveryRowId: string, senderId: string | null): Promise<CustomIngestResult> {
    const result = await this.processOne(webhook, deliveryRowId, { force: true, senderId });
    if (result === 'failed' || result === 'not_claimed') return { kind: 'failed', deliveryId: deliveryRowId };
    if (result !== 'no_contact') this.events.publish({ organizationId: webhook.orgId, type: 'lead.created', leadSourceId: webhook.leadSourceId });
    return { kind: 'processed', deliveryId: deliveryRowId, outcome: result };
  }

  /**
   * Claims one delivery (held, or failed and not being worked on), turns it
   * into a lead and records what happened. `force` lets the sender's own retry
   * claim a delivery that failed moments ago.
   */
  private async processOne(
    webhook: WebhookWithSource,
    deliveryRowId: string,
    opts: { force: boolean; senderId?: string | null },
  ): Promise<LeadOutcome['kind'] | 'failed' | 'not_claimed'> {
    const now = new Date();
    const claimable: Prisma.CustomWebhookDeliveryWhereInput[] = [
      { status: CustomWebhookDeliveryStatus.held },
      opts.force
        ? { status: CustomWebhookDeliveryStatus.failed }
        : { status: CustomWebhookDeliveryStatus.failed, processedAt: { lt: new Date(now.getTime() - STALE_CLAIM_MS) } },
    ];
    const delivery = await this.prisma.customWebhookDelivery.findFirst({
      where: { id: deliveryRowId, webhookId: webhook.id, OR: claimable },
      select: { id: true, payload: true, heldReason: true, receivedAt: true, headers: true },
    });
    if (!delivery) return 'not_claimed';
    const claim = await this.prisma.customWebhookDelivery.updateMany({
      where: { id: delivery.id, OR: claimable },
      data: { status: CustomWebhookDeliveryStatus.failed, errorMessage: IN_PROGRESS, processedAt: now, attempts: { increment: 1 } },
    });
    if (claim.count === 0) return 'not_claimed';

    const fields = parseMapping(webhook.mapping);
    try {
      if (fields.length === 0) throw new Error('The webhook has no saved mapping');
      const senderId =
        opts.senderId ??
        (webhook.deliveryIdHeader && isPlainObject(delivery.headers) ? (delivery.headers[webhook.deliveryIdHeader] as string | undefined) ?? null : null);
      const outcome = await this.leads.fromPayload(
        {
          orgId: webhook.orgId,
          leadSourceId: webhook.leadSourceId,
          sourceName: webhook.leadSource.name,
          fields,
          externalId: senderId,
          capturedDuringSetup: delivery.heldReason === HELD_AWAITING_MAPPING,
          receivedAt: delivery.receivedAt,
        },
        delivery.payload,
      );
      const done = new Date();
      await this.prisma.$transaction([
        this.prisma.customWebhookDelivery.update({
          where: { id: delivery.id },
          data: {
            status: outcome.kind === 'no_contact' ? CustomWebhookDeliveryStatus.skipped : CustomWebhookDeliveryStatus.processed,
            outcome: outcome.kind,
            leadId: outcome.kind === 'no_contact' ? null : outcome.leadId,
            errorMessage: null,
            processedAt: done,
          },
        }),
        ...(outcome.kind === 'no_contact'
          ? []
          : [this.prisma.customWebhook.update({ where: { id: webhook.id }, data: { lastLeadAt: done } })]),
      ]);
      return outcome.kind;
    } catch (error) {
      this.logger.error(`Custom webhook ${webhook.id} delivery ${delivery.id} failed: ${errorText(error)}`);
      await this.prisma.customWebhookDelivery
        .update({ where: { id: delivery.id }, data: { status: CustomWebhookDeliveryStatus.failed, errorMessage: errorText(error), processedAt: new Date() } })
        .catch((e) => this.logger.error(`Could not record the failure of delivery ${delivery.id}: ${errorText(e)}`));
      return 'failed';
    }
  }

  /**
   * True once a webhook that is on has taken LIVE_DELIVERIES_PER_HOUR deliveries
   * in the last hour: it is paused here, so this delivery and the ones after it
   * are held and nobody is contacted until an owner looks. Deliveries released
   * from a hold carry their held reason and do not count. Only the request that
   * flips the status alerts the owners.
   */
  private async pausedForFlood(webhook: WebhookWithSource): Promise<boolean> {
    const recent = await this.prisma.customWebhookDelivery.count({
      where: { webhookId: webhook.id, heldReason: null, receivedAt: { gte: new Date(Date.now() - 3_600_000) } },
    });
    if (recent < LIVE_DELIVERIES_PER_HOUR) return false;

    const pausedAt = new Date();
    const flipped = await this.prisma.customWebhook.updateMany({
      where: { id: webhook.id, status: CustomWebhookStatus.active },
      data: { status: CustomWebhookStatus.paused },
    });
    if (flipped.count > 0) {
      this.logger.warn(`Custom webhook ${webhook.id} paused itself: ${recent} deliveries in the last hour`);
      this.alerts.webhookAutoPaused({
        orgId: webhook.orgId,
        webhookId: webhook.id,
        webhookName: webhook.leadSource.name,
        perHour: LIVE_DELIVERIES_PER_HOUR,
        pausedAt,
      });
    }
    return true;
  }

  private verify(
    webhook: CustomWebhook,
    auth: CustomAuth | null,
    rawBody: Buffer,
    headers: Record<string, unknown>,
  ): { ok: true; usedPrevious: boolean } | { ok: false; reason: 'invalid_signature' | 'signature_required' } {
    if (!auth) return { ok: false, reason: 'signature_required' };
    if (auth.mode === 'none') return { ok: true, usedPrevious: false };

    const secretAad = aad.customWebhookSecret(webhook.orgId, webhook.id);
    const open = (sealed: string | null): string | null => {
      if (!sealed) return null;
      try {
        return this.secrets.open(sealed, secretAad);
      } catch (error) {
        this.logger.error(`Custom webhook ${webhook.id}: a stored secret could not be opened: ${errorText(error)}`);
        return null;
      }
    };
    const current = open(webhook.secretEnc);
    const graceOpen = webhook.previousSecretValidUntil !== null && webhook.previousSecretValidUntil > new Date();
    const previous = graceOpen ? open(webhook.previousSecretEnc) : null;

    const verdict = verifyCustomAuth(auth, { current, previous }, rawBody, headers);
    return verdict.ok ? { ok: true, usedPrevious: verdict.usedPrevious } : { ok: false, reason: verdict.reason };
  }
}
