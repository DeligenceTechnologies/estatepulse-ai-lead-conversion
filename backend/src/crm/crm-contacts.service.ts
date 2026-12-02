import { Injectable, Logger } from '@nestjs/common';
import { ConnectionMethod, CrmOutboxKind, IntegrationStatus, LeadSourceProvider, Prisma } from '@prisma/client';
import { AirtableClient } from '@/airtable/airtable.client';
import { AirtableConnectionsService } from '@/airtable/airtable-connections.service';
import { airtableRowKey } from '@/airtable/airtable-records';
import { AirtableSourcesService } from '@/airtable/airtable-sources.service';
import { readSyncConfig, writesOut } from '@/airtable/sync-config';
import { AirtableApiError } from '@/airtable/types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { SessionIdentity } from '@/google-sheets/google-connections.service';
import { AirtableContacts } from './airtable/airtable-contacts';
import { CrmConnectionsService } from './crm-connections.service';
import { ESTATEPULSE_OWNED_FIELDS, crmRowKey } from './crm-records';
import { CrmRegistry } from './crm-registry';
import { CrmSyncService } from './crm-sync.service';
import { CrmApiError, type CrmAdapter, type CrmCapabilities, type CrmContactView, type CrmContactsApi, type CrmScope, type CrmSearchQuery } from './types';

/** The lead sources whose records the assistant can read and edit. */
const CRM_PROVIDERS = [LeadSourceProvider.HUBSPOT, LeadSourceProvider.BOLDTRAIL, LeadSourceProvider.AIRTABLE] as const;

/** One office's connected CRM as the assistant tools see it: a synced lead source and its credential. */
export interface CrmSource {
  id: string;
  provider: LeadSourceProvider;
  /** "HubSpot", or "Airtable (Buyers table)" when an office syncs several tables. */
  name: string;
  integrationId: string;
  scope: CrmScope;
  /** Why this source refuses writes from chat (an import-only Airtable table); null when it takes them. */
  writeRefusal: string | null;
}

const SOURCE_SELECT = {
  id: true,
  name: true,
  provider: true,
  integrationId: true,
  externalFormId: true,
  syncConfig: true,
  mappings: { where: { isActive: true }, select: { sourceFieldKey: true, targetField: true } },
} satisfies Prisma.LeadSourceSelect;

type SourceRow = Prisma.LeadSourceGetPayload<{ select: typeof SOURCE_SELECT }>;

/** Fields the import engine owns and a CRM edit from chat never sets: they reach a CRM through the sync and stage mapping. */
const OWNED_TARGETS = new Set<string>(ESTATEPULSE_OWNED_FIELDS);

/**
 * Everything the assistant's CRM tools need, with no provider named in a tool:
 * which CRMs the office has connected, which contact a lead is linked to, a
 * fresh token, the right adapter, and the outbox a write is queued in.
 *
 * Queries go through the unguarded client because lead_sources and integrations
 * are not tenant-scoped models; every one filters by orgId by hand
 * (crm-contacts.service.spec.ts pins that another office's ids find nothing).
 */
@Injectable()
export class CrmContactsService {
  private readonly logger = new Logger(CrmContactsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: CrmRegistry,
    private readonly crmConnections: CrmConnectionsService,
    private readonly crmSync: CrmSyncService,
    private readonly airtable: AirtableContacts,
    private readonly airtableClient: AirtableClient,
    private readonly airtableConnections: AirtableConnectionsService,
    private readonly airtableSources: AirtableSourcesService,
  ) {}

  /** The contacts API for a provider, when it is switched on in this deployment. */
  api(provider: LeadSourceProvider): CrmContactsApi | null {
    if (provider === LeadSourceProvider.AIRTABLE) return this.airtableClient.isConfigured() ? this.airtable : null;
    const adapter = this.adapter(provider);
    return adapter ? (adapter as unknown as CrmContactsApi) : null;
  }

  capabilities(source: CrmSource): CrmCapabilities {
    return this.mustApi(source).capabilities();
  }

  /** The office's CRMs that are connected and working now, oldest first so the order is stable. */
  async connections(orgId: string): Promise<CrmSource[]> {
    const rows = await this.prisma.leadSource.findMany({
      where: {
        orgId,
        provider: { in: [...CRM_PROVIDERS] },
        connectionMethod: ConnectionMethod.SYNC,
        archivedAt: null,
        integration: { orgId, status: IntegrationStatus.active, revokedAt: null },
      },
      select: SOURCE_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    const live = rows.filter((r) => r.integrationId && this.api(r.provider));
    const perProvider = new Map<LeadSourceProvider, number>();
    for (const r of live) perProvider.set(r.provider, (perProvider.get(r.provider) ?? 0) + 1);
    return live.map((r) => this.toSource(r, (perProvider.get(r.provider) ?? 0) > 1));
  }

  /**
   * The CRM to search. With one connected, that one. With several, the one the
   * user named ("hubspot", "airtable", or an Airtable table's name), checked
   * against what this office has: never a provider list in the tool's schema.
   */
  async pick(orgId: string, crm: string | undefined): Promise<CrmSource> {
    const all = await this.connections(orgId);
    if (all.length === 0) throw noCrm();
    const names = all.map((s) => s.name).join(', ');
    if (!crm?.trim()) {
      if (all.length === 1) return all[0];
      throw new AppError('VALIDATION_ERROR', `This office has several CRMs connected (${names}). Say which one with the crm input.`);
    }
    const want = crm.trim().toLowerCase();
    const exact = all.filter((s) => s.name.toLowerCase() === want);
    const loose = exact.length ? exact : all.filter((s) => s.name.toLowerCase().includes(want));
    if (loose.length === 1) return loose[0];
    if (loose.length === 0) throw new AppError('NOT_FOUND', `"${crm}" is not a CRM connected for this office. Connected: ${names}.`);
    throw new AppError('VALIDATION_ERROR', `"${crm}" matches several connected CRMs (${loose.map((s) => s.name).join(', ')}). Name one exactly.`);
  }

  /**
   * The CRM contact a lead is linked to: the lead came from a connected CRM
   * source, and that source's tracking row still ties this very record id to
   * this lead. A lead linked to another source's id is never written to.
   */
  async linkOf(orgId: string, lead: { id: string; leadSourceId: string | null; externalLeadId: string | null }, who: string): Promise<{ source: CrmSource; externalId: string }> {
    const notLinked = () => new AppError('CONFLICT', `${who} is not linked to a contact in a connected CRM. Only leads that came from HubSpot or Airtable have one.`);
    if (!lead.leadSourceId || !lead.externalLeadId) throw (await this.connections(orgId)).length ? notLinked() : noCrm();
    const all = await this.connections(orgId);
    const source = all.find((s) => s.id === lead.leadSourceId);
    if (!source) {
      const raw = await this.prisma.leadSource.findFirst({ where: { id: lead.leadSourceId, orgId }, select: { provider: true, name: true } });
      if (raw && (CRM_PROVIDERS as readonly string[]).includes(raw.provider)) {
        throw new AppError(
          'CONFLICT',
          `${crmLabel(raw.provider as LeadSourceProvider, raw.name)} is disconnected, so EstatePulse cannot open or change ${who}'s record there. An owner can reconnect it in Lead Integrations.`,
        );
      }
      if (all.length === 0) throw noCrm();
      throw notLinked();
    }
    const tracked = await this.prisma.sheetImportRow.count({
      where: { orgId, leadSourceId: source.id, leadId: lead.id, rowKey: rowKeyOf(source.provider, lead.externalLeadId) },
    });
    if (!tracked) throw notLinked();
    return { source, externalId: lead.externalLeadId };
  }

  async search(orgId: string, source: CrmSource, query: CrmSearchQuery, limit: number): Promise<CrmContactView[]> {
    const api = this.mustApi(source);
    const can = api.capabilities();
    if (!can.search) throw new AppError('VALIDATION_ERROR', `${source.name} cannot be searched from EstatePulse yet.`);
    if (query.phone && !can.searchByPhone) throw new AppError('VALIDATION_ERROR', `${source.name} cannot search by phone.`);
    return this.call(orgId, source, (token) => api.searchContacts(token, source.scope, query, limit));
  }

  async get(orgId: string, source: CrmSource, externalId: string): Promise<CrmContactView | null> {
    const api = this.mustApi(source);
    return this.call(orgId, source, (token) => api.getContact(token, source.scope, externalId));
  }

  /** Refuses, with the reason, a write this source cannot take; called by a tool's preview before anything is queued. */
  async assertWritable(orgId: string, source: CrmSource, kind: CrmOutboxKind): Promise<void> {
    const can = this.capabilities(source);
    if (kind === CrmOutboxKind.add_note && !can.notes) throw new AppError('VALIDATION_ERROR', `${source.name} has no notes, so a note cannot be added there.`);
    if (kind === CrmOutboxKind.set_fields && !can.write) throw new AppError('VALIDATION_ERROR', `Editing ${source.name} contacts from EstatePulse is not supported yet.`);
    if (source.writeRefusal) throw new AppError('CONFLICT', source.writeRefusal);
    if (source.provider === LeadSourceProvider.AIRTABLE && !(await this.airtableConnections.permissions(orgId, source.integrationId)).writeRecords) {
      throw new AppError('FORBIDDEN', 'Airtable was connected without permission to edit records. An owner can reconnect Airtable to allow edits.');
    }
  }

  /** Queues an approved change. One row per approved card: the key is the assistant action's id. */
  async enqueue(
    orgId: string,
    row: { source: CrmSource; leadId: string | null; externalId: string; kind: CrmOutboxKind; payload: Prisma.InputJsonValue; idempotencyKey: string; requestedBy: string },
  ): Promise<{ id: string }> {
    const data = {
      orgId,
      leadSourceId: row.source.id,
      leadId: row.leadId,
      provider: row.source.provider,
      externalId: row.externalId,
      kind: row.kind,
      payload: row.payload,
      idempotencyKey: row.idempotencyKey,
      requestedBy: row.requestedBy,
    };
    const saved = await this.prisma.crmOutbox.upsert({
      where: { orgId_idempotencyKey: { orgId, idempotencyKey: row.idempotencyKey } },
      create: data,
      update: {},
      select: { id: true },
    });
    return saved;
  }

  /** Runs the source's own sync now, as its "Sync now" button does. */
  async syncNow(who: SessionIdentity, source: CrmSource): Promise<{ started: boolean; note: string }> {
    if (source.provider === LeadSourceProvider.AIRTABLE) {
      await this.airtableSources.syncNow(who, source.id);
      return { started: true, note: `${source.name} sync started. New and changed records arrive in a minute or two; anything that needs a look waits in Import Review.` };
    }
    const adapter = this.adapter(source.provider);
    if (!adapter) throw new AppError('CONFLICT', `${source.name} is not available on this server.`);
    const { alreadyActive } = await this.crmSync.requestSync(adapter, who);
    return {
      started: !alreadyActive,
      note: alreadyActive ? `A ${source.name} import is already running.` : `${source.name} import started. New contacts wait in Import Review for an owner to approve.`,
    };
  }

  /**
   * Calls the CRM with a fresh token for this source's credential, and turns a
   * provider failure into a one-line AppError. A raw response body never
   * reaches a result.
   */
  async call<T>(orgId: string, source: CrmSource, fn: (token: string) => Promise<T>): Promise<T> {
    try {
      return await this.withToken(orgId, source, fn);
    } catch (e) {
      throw toAppError(e, source.name, this.logger);
    }
  }

  /** The token, with no error mapping: the outbox runner reads the provider's error kind itself. */
  withToken<T>(orgId: string, source: CrmSource, fn: (token: string) => Promise<T>): Promise<T> {
    if (source.provider === LeadSourceProvider.AIRTABLE) return this.airtableConnections.withAccessToken(orgId, source.integrationId, fn);
    const adapter = this.adapter(source.provider);
    if (!adapter) throw new AppError('CONFLICT', `${source.name} is not available on this server.`);
    return this.crmConnections.withAccessToken(adapter, orgId, source.integrationId, fn);
  }

  /**
   * CRMs this office set up whose connection is gone (revoked, expired, or switched off on this
   * server), named the way the user knows them: "Airtable (Leads Tracker › Property Leads)".
   */
  async disconnected(orgId: string): Promise<string[]> {
    const [rows, live] = await Promise.all([
      this.prisma.leadSource.findMany({
        where: { orgId, provider: { in: [...CRM_PROVIDERS] }, connectionMethod: ConnectionMethod.SYNC, archivedAt: null },
        select: { id: true, name: true, provider: true },
        orderBy: { createdAt: 'asc' },
      }),
      this.connections(orgId),
    ]);
    const liveIds = new Set(live.map((s) => s.id));
    return rows.filter((r) => !liveIds.has(r.id)).map((r) => crmLabel(r.provider, r.name));
  }

  /** One source by id, if it is still a live CRM connection of this office. */
  async source(orgId: string, sourceId: string): Promise<CrmSource | null> {
    return (await this.connections(orgId)).find((s) => s.id === sourceId) ?? null;
  }

  mustApi(source: CrmSource): CrmContactsApi {
    const api = this.api(source.provider);
    if (!api) throw new AppError('CONFLICT', `${source.name} is not available on this server.`);
    return api;
  }

  private adapter(provider: LeadSourceProvider): CrmAdapter | null {
    const adapter = this.registry.byProvider(provider);
    return adapter && this.registry.enabled(adapter) ? adapter : null;
  }

  private toSource(r: SourceRow, several: boolean): CrmSource {
    const displayName = r.provider === LeadSourceProvider.AIRTABLE ? 'Airtable' : (this.adapter(r.provider)?.label.displayName ?? r.provider);
    const mappings = r.mappings.map((m) => ({ fieldKey: m.sourceFieldKey, target: m.targetField }));
    const owned = new Set(mappings.filter((m) => OWNED_TARGETS.has(m.target)).map((m) => m.fieldKey));
    let writeRefusal: string | null = null;
    if (r.provider === LeadSourceProvider.AIRTABLE) {
      const config = readSyncConfig(r.syncConfig);
      for (const w of config.writeBack) owned.add(w.fieldId);
      if (!writesOut(config)) {
        writeRefusal = `${r.name} is set to import only, which promises EstatePulse never writes to that Airtable table. An owner can switch it to two-way sync in Lead Integrations.`;
      }
    }
    return {
      id: r.id,
      provider: r.provider,
      name: r.provider === LeadSourceProvider.AIRTABLE || several ? `${displayName} (${r.name})` : displayName,
      integrationId: r.integrationId!,
      scope: { container: r.externalFormId, mappings, ownedFieldKeys: [...owned] },
      writeRefusal,
    };
  }
}

const PROVIDER_NAME: Partial<Record<LeadSourceProvider, string>> = {
  [LeadSourceProvider.AIRTABLE]: 'Airtable',
  [LeadSourceProvider.HUBSPOT]: 'HubSpot',
  [LeadSourceProvider.BOLDTRAIL]: 'BoldTrail',
};

/** A CRM source as people know it: the app's name first, then the office's own name for it. */
export function crmLabel(provider: LeadSourceProvider, name: string): string {
  const app = PROVIDER_NAME[provider] ?? provider;
  return name && name !== app ? `${app} (${name})` : app;
}

const noCrm = () => new AppError('CONFLICT', 'No CRM is connected for this office. An owner can connect HubSpot or Airtable in Lead Integrations.');

/** The tracking key a source gives one of its records, which is how a lead's link to it is proven. */
export function rowKeyOf(provider: LeadSourceProvider, externalId: string): string {
  return provider === LeadSourceProvider.AIRTABLE ? airtableRowKey(externalId) : crmRowKey(provider, 'contact', externalId);
}

/** What a provider failure means for the person, in one line. */
export function toAppError(e: unknown, name: string, logger?: Logger): unknown {
  if (!(e instanceof CrmApiError || e instanceof AirtableApiError)) return e;
  switch (e.kind) {
    case 'NOT_FOUND':
      return new AppError('NOT_FOUND', `${name} no longer has that record (deleted, archived or merged).`);
    case 'REAUTH':
    case 'SCOPE_MISSING':
      return new AppError('FORBIDDEN', `${name} needs to be reconnected to allow this. An owner can do it in Lead Integrations.`);
    case 'FORBIDDEN':
      return new AppError('FORBIDDEN', `${name} refused this: the connected account may not have access to that record.`);
    case 'RATE_LIMITED':
      return new AppError('RATE_LIMITED', `${name} is busy (rate limit). Try again in a minute.`);
    case 'UNAVAILABLE':
    case 'UNAUTHORIZED':
      return new AppError('UPSTREAM_ERROR', `${name} could not be reached. Try again shortly.`);
    default:
      logger?.warn(`${name} refused a request: ${e.kind} ${e.status}`);
      return new AppError('VALIDATION_ERROR', `${name} refused this: ${e.message.slice(0, 200)}`);
  }
}
