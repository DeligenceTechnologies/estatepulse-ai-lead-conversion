import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { AppEnv } from '@/common/utils/interface';
import type { AdapterContext, ExportRow, ImportedRecord, IntegrationAdapter } from '../adapters/adapter.interface';
import { EXPORT_LEAD_SELECT, exportDef, sameExport, type ExportValue } from './lead-export';

/**
 * Sends extra lead fields (status, score, AI summary...) to the columns the
 * owner picked, one way, as part of every sync: each page read from the
 * provider is compared with the linked leads and only cells that differ are
 * written. An unchanged lead costs no API call.
 */
@Injectable()
export class LeadExportService {
  private readonly logger = new Logger(LeadExportService.name);
  private readonly appUrl: string | null;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true })?.replace(/\/+$/, '') ?? null;
  }

  /** Writes the page's out-of-date export cells. Returns how many rows were written. Throws provider errors. */
  async exportPage(adapter: IntegrationAdapter, ctx: AdapterContext, records: ImportedRecord[]): Promise<number> {
    const canExport = Boolean(adapter.writeBack?.exportRows);
    const withExports = records.filter((r) => r.exported && Object.keys(r.exported).length);
    if (!canExport || !withExports.length) return 0;

    const linked = await this.prisma.integrationRecord.findMany({
      where: {
        connectionId: ctx.connectionId,
        leadId: { not: null },
        OR: withExports.map((r) => ({ objectType: r.objectType, externalId: r.externalId.slice(0, 255) })),
      },
      select: { objectType: true, externalId: true, leadId: true },
    });
    const leadIdOf = new Map(linked.map((l) => [`${l.objectType}\u0000${l.externalId}`, l.leadId!]));
    const leadIds = [...new Set(leadIdOf.values())];
    if (!leadIds.length) return 0;
    const leads = await this.prisma.lead.findMany({ where: { id: { in: leadIds }, orgId: ctx.orgId }, select: EXPORT_LEAD_SELECT });
    const byId = new Map(leads.map((l) => [l.id, l]));

    const rows: ExportRow[] = [];
    for (const record of withExports) {
      const lead = byId.get(leadIdOf.get(`${record.objectType}\u0000${record.externalId.slice(0, 255)}`) ?? '');
      if (!lead) continue;
      const values: Record<string, ExportValue> = {};
      for (const [key, cell] of Object.entries(record.exported!)) {
        const def = exportDef(key);
        if (!def) continue;
        const value = def.value(lead, this.appUrl);
        if (!sameExport(def.kind, cell, value)) values[key] = value;
      }
      if (Object.keys(values).length) rows.push({ objectType: record.objectType, externalId: record.externalId, values });
    }
    if (!rows.length) return 0;
    await adapter.writeBack!.exportRows!(ctx, rows);
    this.logger.debug(`Sent lead fields to ${rows.length} row${rows.length === 1 ? '' : 's'} (connection ${ctx.connectionId})`);
    return rows.length;
  }
}
