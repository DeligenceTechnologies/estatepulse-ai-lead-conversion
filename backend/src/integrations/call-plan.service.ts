import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError, httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { IntegrationEnv } from '@/common/utils/interface';
import { RELEASABLE_LEAD } from '@/lead/lead-scope';
import { LeadStateService } from '@/lead/lead-state.service';
import { enqueueOutreach, fromSource, outreachRequest, savesOnly, type OutreachChoice } from '@/outreach/batches';
import { summaryOf, type BatchSource, type OutreachSummary } from '@/outreach/schedule';
import { countryHeldReview, countryRefusal } from '@/telnyx/destinations';
import { AdapterRegistry } from './adapters/adapter.registry';
import { CALL_PLAN_KEY, readyToCall, sourceKind, type CallPlan, type LaterLeads } from './call-plan';
import { ConnectionsService } from './connections/connections.service';
import type { ConnectionView } from './integrations.types';

/** Leads approved per transaction: one transaction per chunk keeps each short on a remote database. */
const CHUNK = 500;
const TX = { maxWait: 10_000, timeout: 30_000 };

export interface LaunchResult {
  /** Leads approved: they leave Needs review. */
  approved: number;
  /** Of those, queued on the outreach batch (scheduling on) or released at once (off). */
  queued: number;
  /** Save without calling: approved into Leads and left paused on purpose (Leads → Saved only). */
  saved?: number;
  /** Approved but kept in Needs review: their number is in a country the office does not contact. */
  heldForCountry: number;
  /** Scheduling on: the batch the leads were queued on. */
  outreach?: OutreachSummary;
}

/**
 * The owner's calling choices on a connected app (call-plan.ts): whether a
 * list app's later contacts are called as they arrive, and calling the leads
 * that wait only for the owner's go-ahead, now or at a time. Those leads go
 * through an outreach batch, like an approved file import, so they are paced
 * by the organization's call limits and kept inside its contact hours.
 */
@Injectable()
export class CallPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly adapters: AdapterRegistry,
    private readonly audit: AuditService,
    private readonly leadState: LeadStateService,
    private readonly config: ConfigService<IntegrationEnv, true>,
    private readonly connections: ConnectionsService,
  ) {}

  async update(auth: AuthContext, connectionId: string, input: { later?: LaterLeads; launch?: OutreachChoice }): Promise<{ connection: ConnectionView; launched: LaunchResult | null }> {
    const orgId = auth.organizationId;
    const connection = await this.prisma.integrationConnection.findFirst({ where: { id: connectionId, orgId }, select: { id: true, provider: true, status: true } });
    if (!connection || connection.status === 'disconnected') {
      throw httpError(404, 'INTEGRATION_CONNECTION_NOT_FOUND', 'That connected account no longer exists. Refresh the page.');
    }
    if (!this.adapters.get(connection.provider)?.import) throw new AppError('VALIDATION_ERROR', 'This app does not bring in leads.');

    if (input.later !== undefined) {
      if (sourceKind(connection.provider) === 'form') {
        throw new AppError('VALIDATION_ERROR', 'New form responses are always called right away. There is nothing to choose.');
      }
      const plan: CallPlan = { later: input.later, chosenAt: new Date().toISOString(), chosenBy: auth.userId };
      // Merged in one statement: the worker's own marks on the same JSON are never overwritten.
      await this.prisma.$executeRaw`
        UPDATE "integration_connections"
        SET "settings" = COALESCE("settings", '{}'::jsonb) || jsonb_build_object(${CALL_PLAN_KEY}::text, ${JSON.stringify(plan)}::jsonb), "updated_at" = now()
        WHERE "id" = ${connection.id}::uuid AND "organization_id" = ${orgId}::uuid`;
      await this.audit.record({
        orgId,
        actorType: 'user',
        actorId: auth.userId,
        action: 'integration.call_plan_updated',
        entityType: 'integration_connection',
        entityId: connection.id,
        payload: { later: input.later },
      });
    }

    const launched = input.launch ? await this.launch(auth, connection.id, input.launch) : null;
    return { connection: await this.connections.get(orgId, connection.id), launched };
  }

  /** "Google Sheets · Open house sign-ins": the app, and the sheet, form or list it reads when that says more. */
  private async sourceOf(orgId: string, connectionId: string): Promise<BatchSource> {
    const view = await this.connections.get(orgId, connectionId).catch(() => null);
    if (!view) return { kind: 'app', name: null };
    const list = view.leadSource?.name;
    return { kind: 'app', name: list && list !== view.providerName ? `${view.providerName} · ${list}` : view.providerName };
  }

  /**
   * Approves this connection's ready leads (call-plan.ts readyToCall) and queues them to be called,
   * or with a save-only choice keeps them in Leads without calling (Leads → Saved only).
   */
  private async launch(auth: AuthContext, connectionId: string, choice: OutreachChoice): Promise<LaunchResult> {
    const orgId = auth.organizationId;
    const saveOnly = savesOnly(choice);
    const enabled = this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true });
    // Without scheduling there are no batches: a scheduled choice would silently become "now".
    if (!enabled && choice.mode === 'scheduled') throw new AppError('VALIDATION_ERROR', 'Scheduling calls is not switched on for this server. Choose Start now.');
    const outreach = saveOnly ? undefined : fromSource(await outreachRequest(this.prisma, enabled, orgId, { userId: auth.userId }, choice), await this.sourceOf(orgId, connectionId));

    // In the order they came in, so the batch calls the oldest first.
    const ids = (
      await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT l.id FROM leads AS l
         WHERE EXISTS (SELECT 1 FROM integration_records AS r WHERE r.lead_id = l.id AND ${readyToCall(orgId, connectionId)})
         ORDER BY l.created_at, l.id`
    ).map((r) => r.id);
    if (ids.length === 0) throw httpError(409, 'NOTHING_TO_CALL', 'No leads from this app are waiting to be called. Refresh the page.');
    const result: LaunchResult = { approved: 0, queued: 0, heldForCountry: 0, ...(saveOnly ? { saved: 0 } : {}) };

    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { contactCountries: true } });
    const approvedIds: string[] = [];
    for (let i = 0; i < ids.length; i += CHUNK) {
      const chunk = ids.slice(i, i + CHUNK);
      const done = await this.prisma.$transaction(async (tx) => {
        // Checked again under the update: a lead approved, edited or merged meanwhile is left alone.
        const approved = await tx.$queryRaw<{ id: string; phone: string | null }[]>`
          UPDATE leads AS l SET needs_review = false, review_reasons = '{}', updated_at = now()
           WHERE l.organization_id = ${orgId}::uuid AND l.id = ANY(${chunk}::uuid[])
             AND EXISTS (SELECT 1 FROM integration_records AS r WHERE r.lead_id = l.id AND ${readyToCall(orgId, connectionId)})
          RETURNING l.id, l.phone`;
        // Saved: approved and still paused. The country is checked when someone starts them.
        if (saveOnly) return { approved: approved.length, releasable: [] as string[], abroad: 0, saved: approved.map((l) => l.id) };
        const releasable: string[] = [];
        let abroad = 0;
        for (const lead of approved) {
          const refused = lead.phone ? countryRefusal(lead.phone, settings?.contactCountries) : null;
          if (!refused) {
            releasable.push(lead.id);
            continue;
          }
          // Queued, it would only be held at its first step: it stays in Needs review, saying why, still paused.
          abroad++;
          await tx.lead.update({ where: { id: lead.id }, data: { needsReview: true, reviewReasons: [countryHeldReview(refused)] } });
        }
        if (outreach) {
          await enqueueOutreach(tx, this.audit, orgId, outreach, releasable, abroad);
        } else if (releasable.length) {
          await tx.$executeRaw`
            UPDATE leads AS l SET automation_paused = false, updated_at = now()
             WHERE l.organization_id = ${orgId}::uuid AND l.id = ANY(${releasable}::uuid[]) AND ${RELEASABLE_LEAD}`;
        }
        return { approved: approved.length, releasable, abroad, saved: [] as string[] };
      }, TX);
      result.approved += done.approved;
      result.queued += done.releasable.length;
      result.heldForCountry += done.abroad;
      if (saveOnly) result.saved = (result.saved ?? 0) + done.saved.length;
      approvedIds.push(...done.releasable, ...done.saved);
    }

    await this.audit.record({
      orgId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'integration.leads_launched',
      entityType: 'integration_connection',
      entityId: connectionId,
      payload: {
        mode: choice.mode,
        approved: result.approved,
        queued: result.queued,
        heldForCountry: result.heldForCountry,
        ...(saveOnly ? { saved: result.saved } : {}),
        outreachBatchId: outreach?.batchId ?? null,
      },
    });
    for (const leadId of approvedIds) {
      this.leadState.quietly({
        orgId,
        leadId,
        type: 'review_approved',
        source: 'user',
        actor: { type: 'user', id: auth.userId },
        reason: saveOnly ? 'Saved only on the connected app: no outreach until someone starts it' : 'Approved on the connected app',
      });
    }
    const summary = summaryOf(outreach);
    return summary ? { ...result, outreach: summary } : result;
  }
}
