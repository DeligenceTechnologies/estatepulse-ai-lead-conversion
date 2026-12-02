import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type IntegrationConnection } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { NangoEnv } from '@/common/utils/interface';
import type { AdapterContext, IntegrationAdapter, PendingFill } from '../adapters/adapter.interface';
import { NangoError } from '../nango/nango.service';
import { WriteRefused, isSyncField, leadValues, normalize, readState, recordValues, stateJson, type SyncField, type SyncValues } from './two-way';

const LEAD_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  location: true,
  timeline: true,
  motivation: true,
  minBudget: true,
  maxBudget: true,
  bedrooms: true,
} satisfies Prisma.LeadSelect;

/** The stored pending fill, or null when there is none (or it is malformed). */
export function readPendingFill(settings: Record<string, unknown>): PendingFill | null {
  const p = settings.pendingFill as Partial<PendingFill> | undefined;
  if (!p || typeof p !== 'object' || typeof p.objectType !== 'string' || !Array.isArray(p.fields)) return null;
  const fields = p.fields.filter((f): f is SyncField => typeof f === 'string' && isSyncField(f));
  if (!fields.length) return null;
  const defaults: SyncValues = {};
  for (const [f, v] of Object.entries(p.defaults ?? {})) if (isSyncField(f)) defaults[f] = normalize(f, v);
  return { objectType: p.objectType, fields, defaults };
}

/**
 * Fills columns EstatePulse added to a provider table (Airtable), once, right
 * after a sync linked the rows to leads: every empty cell gets the row's lead
 * value, or the column's default when there is no lead or no value. A cell
 * that already holds something is never touched.
 *
 * Linked rows also get their two-way base for these fields (what each side
 * holds now), so the next sync neither copies the default onto the lead nor
 * sees the write as a change. Safe to repeat: a filled cell is skipped.
 */
@Injectable()
export class ColumnFillService {
  private readonly logger = new Logger(ColumnFillService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<NangoEnv, true>,
  ) {}

  /** Runs the connection's pending fill, if any. Never throws: the sync it follows has already succeeded. */
  async runPending(connection: IntegrationConnection, adapter: IntegrationAdapter, ctx: AdapterContext): Promise<void> {
    const fill = readPendingFill(ctx.settings);
    if (!fill || !adapter.import || !adapter.writeBack) return;

    let done = true;
    try {
      const written = await this.fill(adapter, ctx, fill);
      this.logger.log(`Filled ${written} row${written === 1 ? '' : 's'} of the new ${fill.fields.join(', ')} column(s) on connection ${connection.id}`);
    } catch (error) {
      // Rate limit or outage: keep it pending, the next sync carries on (filled cells are skipped).
      done = !(error instanceof NangoError && (error.kind === 'RATE_LIMITED' || error.kind === 'UNAVAILABLE'));
      this.logger.warn(`Could not fill the new columns of connection ${connection.id}${done ? '' : ' (will retry)'}: ${(error as Error).message}`);
    }
    if (done) await this.clear(connection.id, fill);
  }

  private async fill(adapter: IntegrationAdapter, ctx: AdapterContext, fill: PendingFill): Promise<number> {
    const max = this.config.get('INTEGRATION_SYNC_MAX_RECORDS', { infer: true });
    let cursor: unknown = null;
    let seen = 0;
    let written = 0;
    do {
      const page = await adapter.import!.fetchPage(ctx, cursor);
      const records = page.records.filter((r) => r.objectType === fill.objectType);
      const linked = await this.linkedLeads(ctx.connectionId, fill.objectType, records.map((r) => r.externalId.slice(0, 255)));

      for (const record of records) {
        const link = linked.get(record.externalId.slice(0, 255));
        const remote = recordValues(record, fill.fields);
        const local = link?.lead ? leadValues(link.lead, fill.fields) : {};
        const changes: SyncValues = {};
        for (const f of fill.fields) {
          if (remote[f] !== null) continue;
          const value = local[f] ?? fill.defaults[f] ?? null;
          if (value !== null) changes[f] = value;
        }
        if (Object.keys(changes).length) {
          try {
            await adapter.writeBack!.push(
              ctx,
              { objectType: record.objectType, externalId: record.externalId, meta: link ? readState(link.syncState).meta : {} },
              changes,
              { ...local, ...changes },
            );
            written++;
          } catch (error) {
            // One row the provider refused (deleted meanwhile, bad value): skip it, fill the rest.
            if (error instanceof WriteRefused || (error instanceof NangoError && error.kind === 'REJECTED' && error.status !== 403)) {
              this.logger.warn(`Skipped row ${record.externalId} while filling new columns: ${(error as Error).message}`);
              continue;
            }
            throw error;
          }
        }
        if (link?.syncState !== null && link?.syncState !== undefined) await this.setBase(link.id, fill.fields, local, { ...remote, ...changes });
      }

      seen += page.records.length;
      cursor = page.next;
    } while (cursor && seen < max);
    return written;
  }

  /** Lead values of linked rows, by external id, in two queries per page. */
  private async linkedLeads(connectionId: string, objectType: string, externalIds: string[]) {
    if (!externalIds.length) return new Map<string, { id: string; syncState: Prisma.JsonValue | null; lead: Prisma.LeadGetPayload<{ select: typeof LEAD_SELECT }> | null }>();
    const rows = await this.prisma.integrationRecord.findMany({
      where: { connectionId, objectType, externalId: { in: externalIds } },
      select: { id: true, externalId: true, leadId: true, syncState: true },
    });
    const leadIds = rows.map((r) => r.leadId).filter((id): id is string => Boolean(id));
    const leads = leadIds.length ? await this.prisma.lead.findMany({ where: { id: { in: leadIds } }, select: LEAD_SELECT }) : [];
    const byId = new Map(leads.map((l) => [l.id, l]));
    return new Map(rows.map((r) => [r.externalId, { id: r.id, syncState: r.syncState, lead: r.leadId ? (byId.get(r.leadId) ?? null) : null }]));
  }

  /** Both sides now agree on what they hold for these fields. */
  private async setBase(recordId: string, fields: SyncField[], local: SyncValues, remote: SyncValues): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationRecord.findUnique({ where: { id: recordId }, select: { syncState: true } });
      if (!row || row.syncState === null) return;
      const state = readState(row.syncState);
      for (const f of fields) {
        state.local[f] = local[f] ?? null;
        state.remote[f] = remote[f] ?? null;
      }
      await tx.integrationRecord.update({ where: { id: recordId }, data: { syncState: stateJson(state) } });
    });
  }

  /** Removes the pending fill, unless a newer save replaced it meanwhile. */
  private async clear(connectionId: string, fill: PendingFill): Promise<void> {
    const row = await this.prisma.integrationConnection.findUnique({ where: { id: connectionId }, select: { settings: true } });
    const settings = (row?.settings ?? {}) as Record<string, unknown>;
    if (JSON.stringify(readPendingFill(settings)) !== JSON.stringify(fill)) return;
    const { pendingFill: _done, ...rest } = settings;
    await this.prisma.integrationConnection.update({ where: { id: connectionId }, data: { settings: rest as Prisma.InputJsonValue } });
  }
}
