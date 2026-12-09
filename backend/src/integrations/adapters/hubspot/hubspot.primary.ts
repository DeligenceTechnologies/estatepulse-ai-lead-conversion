import { AppError } from '@/common/errors/app-error';
import type { AdapterContext } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import type { ExportValue } from '../../sync/lead-export';
import { PRIMARY_FIELDS, isPrimaryFieldKey, primaryField, realtyVaLabel, type PrimaryFieldKey, type PrimaryKind, type PrimaryValues } from '../../primary/primary-fields';
import type { AdapterPrimary, PrimaryCreated, PrimaryOption, PrimaryRecord, PrimaryRow } from '../../primary/primary.types';

/**
 * HubSpot as the primary app. HubSpot allows one contact per email and a
 * separate object needs Enterprise, so the copy lives on contacts, in
 * properties RealtyVA owns (group "RealtyVA", names "realtyva_..."), and in a
 * static list "RealtyVA Leads". The contact's own properties (name, email,
 * phone, lifecycle stage, owner) are only filled when RealtyVA creates the
 * contact, and never written after.
 *
 * Endpoints (HubSpot CRM API v3):
 *  - GET/POST /crm/v3/properties/contacts/groups         the "RealtyVA" group (crm.schemas.contacts.write)
 *  - GET/POST /crm/v3/properties/contacts                our properties
 *  - GET /crm/v3/lists/object-type-id/0-1/name/{name}    find the list; POST /crm/v3/lists to make it (crm.lists.write)
 *  - PUT /crm/v3/lists/{id}/memberships/add|remove       body: an array of contact ids
 *  - POST /crm/v3/objects/contacts/search                find copies by RealtyVA ID
 *  - POST /crm/v3/objects/contacts/batch/read            by id, or by email (idProperty=email); 100 per call
 *  - POST /crm/v3/objects/contacts/batch/create|update   100 per call (crm.objects.contacts.write)
 *  - PATCH /crm/v3/objects/contacts/{id}                 clear our properties when a lead is merged away
 * HubSpot allows 100-190 requests per 10 s per app; Nango's proxy retries its 429s.
 */

export const HUBSPOT_PRIMARY_GROUP = 'realtyva';
export const HUBSPOT_PRIMARY_LIST = 'RealtyVA Leads';
const CONTACT_TYPE_ID = '0-1';
const ID_PROPERTY = 'realtyva_lead_id';
const CONTACT_ID = /^\d{1,30}$/;
const PROPERTY_NAME = /^realtyva_[a-z0-9_]{1,80}$/;
/** HubSpot keeps up to 65,536 characters in a string property. */
const MAX_TEXT = 65_000;
const GROUP_DESCRIPTION = 'Kept up to date by RealtyVA (primary sync).';
const TWO_WAY_DESCRIPTION = 'RealtyVA primary sync: kept in sync both ways with RealtyVA.';
const OUT_DESCRIPTION = 'RealtyVA primary sync: sent by RealtyVA. Change it in RealtyVA; edits made here are replaced.';

/** What primary sync stores for HubSpot (`primary_target.app`). */
export interface HubSpotPrimaryApp {
  listId: string;
  listName: string;
  /** Lead field -> our contact property name. */
  properties: Partial<Record<PrimaryFieldKey, string>>;
}

/** "minBudget" -> "realtyva_min_budget"; the RealtyVA ID is "realtyva_lead_id". */
export function hubspotPropertyName(key: PrimaryFieldKey): string {
  if (key === 'realtyvaId') return ID_PROPERTY;
  return `realtyva_${key.replace(/([A-Z])/g, '_$1').toLowerCase()}`;
}

/** The contact property made for each kind of lead field. */
export function hubspotPropertySpec(kind: PrimaryKind): { type: string; fieldType: string; options?: { label: string; value: string; displayOrder: number; hidden: boolean }[] } {
  switch (kind) {
    case 'number':
    case 'currency':
      return { type: 'number', fieldType: 'number' };
    case 'dateTime':
      return { type: 'datetime', fieldType: 'date' };
    case 'checkbox':
      return {
        type: 'bool',
        fieldType: 'booleancheckbox',
        options: [
          { label: 'Yes', value: 'true', displayOrder: 0, hidden: false },
          { label: 'No', value: 'false', displayOrder: 1, hidden: false },
        ],
      };
    case 'longText':
      return { type: 'string', fieldType: 'textarea' };
    default:
      return { type: 'string', fieldType: 'text' };
  }
}

/** A lead value as a HubSpot property value. An empty string clears the property. */
export function hubspotValue(kind: PrimaryKind, value: ExportValue | undefined): string {
  if (value === null || value === undefined || value === '') return kind === 'checkbox' ? 'false' : '';
  if (kind === 'checkbox') return value === true || value === 'Yes' ? 'true' : 'false';
  if (kind === 'number' || kind === 'currency') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? String(n) : '';
  }
  if (kind === 'dateTime') {
    const t = Date.parse(String(value));
    return Number.isNaN(t) ? '' : new Date(t).toISOString();
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value).slice(0, MAX_TEXT);
}

/** A HubSpot property value read back, in lead form. */
export function hubspotValueOf(kind: PrimaryKind, raw: unknown): ExportValue {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : '';
  if (kind === 'checkbox') return text === 'true';
  if (!text) return null;
  if (kind === 'number' || kind === 'currency') {
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }
  if (kind === 'dateTime') {
    // HubSpot answers a datetime as ISO, or as epoch milliseconds from older calls.
    const t = /^\d{10,}$/.test(text) ? Number(text) : Date.parse(text);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
  }
  return text;
}

export function readHubSpotPrimaryApp(app: Record<string, unknown> | null | undefined): HubSpotPrimaryApp | null {
  if (!app) return null;
  const a = app as Partial<HubSpotPrimaryApp>;
  if (typeof a.listId !== 'string' || !/^\d{1,30}$/.test(a.listId)) return null;
  const properties: HubSpotPrimaryApp['properties'] = {};
  for (const [k, v] of Object.entries(a.properties ?? {})) if (isPrimaryFieldKey(k) && typeof v === 'string' && PROPERTY_NAME.test(v)) properties[k] = v;
  if (!properties.realtyvaId) return null;
  return { listId: a.listId, listName: String(a.listName ?? HUBSPOT_PRIMARY_LIST), properties };
}

const appOf = (app: Record<string, unknown>): HubSpotPrimaryApp => {
  const a = readHubSpotPrimaryApp(app);
  if (!a) throw new AppError('CONFLICT', 'Set up HubSpot for primary sync again: RealtyVA cannot find its fields there.');
  return a;
};

const isStatus = (error: unknown, ...status: number[]) => error instanceof NangoError && status.includes(error.status);

interface HubSpotContact {
  id: string;
  properties?: Record<string, string | null | undefined>;
  updatedAt?: string;
}

/** The fields HubSpot holds: every lead field but the table's name column. */
const fieldsFor = (keys: readonly PrimaryFieldKey[]) => PRIMARY_FIELDS.filter((f) => !f.tableOnly && keys.includes(f.key));

export class HubSpotPrimary implements AdapterPrimary {
  readonly scopes = ['crm.objects.contacts.write', 'crm.schemas.contacts.write', 'crm.lists.read', 'crm.lists.write'];
  readonly needs = null;
  readonly sameRecordBy = 'email';
  readonly requirement =
    'RealtyVA needs permission to add its own fields and a list in HubSpot. If HubSpot was connected before primary sync was available, reconnect it once to give that permission.';
  readonly batchSize = 100;
  readonly readsByTime = false;

  async options(): Promise<PrimaryOption[]> {
    return [];
  }

  async prepare(ctx: AdapterContext, input: { optionId: string | null; previous: Record<string, unknown> | null }, keys: readonly PrimaryFieldKey[]) {
    const previous = readHubSpotPrimaryApp(input.previous);
    try {
      // 1. The "RealtyVA" property group.
      const groups = await ctx.client.get<{ results?: { name: string }[] }>('/crm/v3/properties/contacts/groups');
      if (!(groups.results ?? []).some((g) => g.name === HUBSPOT_PRIMARY_GROUP)) {
        try {
          await ctx.client.post('/crm/v3/properties/contacts/groups', { name: HUBSPOT_PRIMARY_GROUP, label: 'RealtyVA', displayOrder: -1 });
        } catch (error) {
          if (!isStatus(error, 409)) throw error; // Made meanwhile: fine.
        }
      }

      // 2. One property per lead field; ones made before (by an earlier primary period) are reused.
      const existing = await ctx.client.get<{ results?: { name: string }[] }>('/crm/v3/properties/contacts', { archived: 'false' });
      const have = new Set((existing.results ?? []).map((p) => p.name));
      const properties: HubSpotPrimaryApp['properties'] = {};
      for (const f of fieldsFor(keys)) {
        const name = hubspotPropertyName(f.key);
        if (!have.has(name)) {
          const spec = hubspotPropertySpec(f.kind);
          try {
            await ctx.client.post('/crm/v3/properties/contacts', {
              name,
              label: realtyVaLabel(f.label),
              groupName: HUBSPOT_PRIMARY_GROUP,
              description: f.direction === 'both' ? TWO_WAY_DESCRIPTION : OUT_DESCRIPTION,
              type: spec.type,
              fieldType: spec.fieldType,
              ...(spec.options ? { options: spec.options } : {}),
            });
          } catch (error) {
            if (!isStatus(error, 409)) throw error;
          }
        }
        properties[f.key] = name;
      }

      // 3. The static list "RealtyVA Leads": the one stored, else one by that name, else a new one.
      let listId: string | null = null;
      if (previous) {
        try {
          const res = await ctx.client.get<{ list?: { listId?: string | number } }>(`/crm/v3/lists/${encodeURIComponent(previous.listId)}`);
          if (res.list?.listId !== undefined) listId = String(res.list.listId);
        } catch (error) {
          if (!isStatus(error, 404)) throw error;
        }
      }
      if (!listId) {
        try {
          const res = await ctx.client.get<{ list?: { listId?: string | number; processingType?: string } }>(
            `/crm/v3/lists/object-type-id/${CONTACT_TYPE_ID}/name/${encodeURIComponent(HUBSPOT_PRIMARY_LIST)}`,
          );
          // A list of that name RealtyVA can add to (a static one); an active list someone made is not ours.
          if (res.list?.listId !== undefined && (res.list.processingType ?? 'MANUAL') !== 'DYNAMIC') listId = String(res.list.listId);
        } catch (error) {
          if (!isStatus(error, 404)) throw error;
        }
      }
      if (!listId) {
        const made = await ctx.client.post<{ list?: { listId?: string | number } }>(
          '/crm/v3/lists',
          { name: HUBSPOT_PRIMARY_LIST, objectTypeId: CONTACT_TYPE_ID, processingType: 'MANUAL' },
          { retries: 0 },
        );
        if (made.list?.listId === undefined) throw new AppError('UPSTREAM_ERROR', 'HubSpot did not confirm the "RealtyVA Leads" list. Refresh and try again.');
        listId = String(made.list.listId);
      }

      const app: HubSpotPrimaryApp = { listId, listName: HUBSPOT_PRIMARY_LIST, properties };
      return { app: { ...app }, summary: `RealtyVA properties · "${HUBSPOT_PRIMARY_LIST}" list` };
    } catch (error) {
      if (isStatus(error, 403)) {
        throw new AppError(
          'FORBIDDEN',
          'HubSpot did not let RealtyVA add its properties or list. Reconnect HubSpot so it asks for the new permissions, then try again.',
        );
      }
      throw error;
    }
  }

  objectType(): string {
    return 'hubspot-primary:contact';
  }

  /** Contacts already in HubSpot for these leads: by RealtyVA ID first, then by email (HubSpot's own unique key). */
  async match(ctx: AdapterContext, raw: Record<string, unknown>, rows: PrimaryRow[]): Promise<Map<string, string>> {
    appOf(raw);
    const found = new Map<string, string>();
    if (!rows.length) return found;
    const wanted = new Set(rows.map((r) => r.leadId));
    const res = await ctx.client.post<{ results?: HubSpotContact[] }>('/crm/v3/objects/contacts/search', {
      filterGroups: [{ filters: [{ propertyName: ID_PROPERTY, operator: 'IN', values: [...wanted].map((id) => id.toLowerCase()) }] }],
      properties: [ID_PROPERTY],
      limit: 200,
    });
    for (const c of res.results ?? []) {
      const leadId = c.properties?.[ID_PROPERTY]?.trim();
      if (leadId && wanted.has(leadId) && !found.has(leadId)) found.set(leadId, c.id);
    }

    const byEmail = rows.filter((r) => !found.has(r.leadId) && r.email);
    for (let i = 0; i < byEmail.length; i += 100) {
      const chunk = byEmail.slice(i, i + 100);
      const read = await ctx.client.post<{ results?: HubSpotContact[] }>('/crm/v3/objects/contacts/batch/read', {
        idProperty: 'email',
        inputs: chunk.map((r) => ({ id: r.email })),
        properties: ['email'],
      });
      const idByEmail = new Map((read.results ?? []).map((c) => [String(c.properties?.email ?? '').trim().toLowerCase(), c.id]));
      for (const r of chunk) {
        const id = idByEmail.get(r.email!);
        if (id) found.set(r.leadId, id);
      }
    }
    return found;
  }

  async create(ctx: AdapterContext, raw: Record<string, unknown>, rows: PrimaryRow[]): Promise<PrimaryCreated[]> {
    const app = appOf(raw);
    const inputs = rows.map((r) => ({ properties: { ...this.ownOnCreate(r), ...this.props(app, r.values) } }));
    let res: { results?: HubSpotContact[] };
    try {
      // Never retried blindly: a lost answer would make a second contact. The next run finds it by RealtyVA ID.
      res = await ctx.client.post('/crm/v3/objects/contacts/batch/create', { inputs }, { retries: 0 });
    } catch (error) {
      if (rows.length !== 1) throw error; // The engine retries one by one to find the row.
      // Someone added this email in HubSpot since we looked: that contact is the copy (nothing written to it yet).
      const existing = isStatus(error, 409) ? /Existing ID:\s*(\d+)/i.exec((error as NangoError).detail ?? (error as Error).message)?.[1] : undefined;
      if (existing) return [{ externalId: existing, existing: true }];
      // An email HubSpot does not accept as one: the contact is made without it (it is still in "RealtyVA Email").
      if (isStatus(error, 400) && /email/i.test((error as NangoError).detail ?? '') && inputs[0].properties.email) {
        const { email: _dropped, ...rest } = inputs[0].properties;
        res = await ctx.client.post('/crm/v3/objects/contacts/batch/create', { inputs: [{ properties: rest }] }, { retries: 0 });
      } else throw error;
    }
    const byLead = new Map((res.results ?? []).map((c) => [String(c.properties?.[ID_PROPERTY] ?? '').trim(), c.id]));
    const out = rows.map((r) => byLead.get(r.leadId));
    if (out.some((id) => !id)) {
      // Made, but not all confirmed: an outage for the queue to retry. The retry finds them by RealtyVA ID.
      throw new NangoError('UNAVAILABLE', 'HubSpot did not confirm every new contact', 503);
    }
    await this.addToList(ctx, app, out as string[]);
    return (out as string[]).map((id) => ({ externalId: id, existing: false }));
  }

  /** Writes our properties only, and keeps the contact in the list. */
  async update(ctx: AdapterContext, raw: Record<string, unknown>, rows: { externalId: string; values: PrimaryValues }[]): Promise<void> {
    const app = appOf(raw);
    const valid = rows.filter((r) => CONTACT_ID.test(r.externalId));
    if (!valid.length) return;
    await ctx.client.post('/crm/v3/objects/contacts/batch/update', {
      inputs: valid.map((r) => ({ id: r.externalId, properties: this.props(app, r.values) })),
    });
    await this.addToList(ctx, app, valid.map((r) => r.externalId));
  }

  async read(ctx: AdapterContext, raw: Record<string, unknown>, req: { since: Date | null; externalIds: string[] }): Promise<PrimaryRecord[]> {
    const app = appOf(raw);
    const ids = req.externalIds.filter((id) => CONTACT_ID.test(id));
    const out: PrimaryRecord[] = [];
    const entries = Object.entries(app.properties) as [PrimaryFieldKey, string][];
    for (let i = 0; i < ids.length; i += 100) {
      const res = await ctx.client.post<{ results?: HubSpotContact[] }>('/crm/v3/objects/contacts/batch/read', {
        inputs: ids.slice(i, i + 100).map((id) => ({ id })),
        properties: entries.map(([, name]) => name),
      });
      for (const c of res.results ?? []) {
        const updatedAt = c.updatedAt && !Number.isNaN(Date.parse(c.updatedAt)) ? new Date(c.updatedAt) : null;
        // Unchanged since the last read: nothing to merge.
        if (req.since && updatedAt && updatedAt <= req.since) continue;
        const values: PrimaryValues = {};
        for (const [key, name] of entries) {
          const field = primaryField(key);
          if (field) values[key] = hubspotValueOf(field.kind, c.properties?.[name]);
        }
        out.push({ externalId: c.id, leadId: typeof values.realtyvaId === 'string' ? values.realtyvaId : null, values, updatedAt });
      }
    }
    return out;
  }

  /** The lead left RealtyVA: out of the list and our properties cleared. The contact and its own fields stay. */
  async release(ctx: AdapterContext, raw: Record<string, unknown>, externalId: string): Promise<void> {
    const app = appOf(raw);
    if (!CONTACT_ID.test(externalId)) return;
    try {
      await ctx.client.put(`/crm/v3/lists/${encodeURIComponent(app.listId)}/memberships/remove`, [externalId]);
    } catch (error) {
      if (!isStatus(error, 404)) throw error;
    }
    const cleared: Record<string, string> = {};
    for (const name of Object.values(app.properties)) cleared[name!] = '';
    await ctx.client.patch(`/crm/v3/objects/contacts/${externalId}`, { properties: cleared });
  }

  /** The contact's own name, email and phone: set once, when RealtyVA makes the contact. */
  private ownOnCreate(row: PrimaryRow): Record<string, string> {
    const own: Record<string, string> = {};
    const v = row.values;
    if (typeof v.firstName === 'string' && v.firstName) own.firstname = v.firstName;
    if (typeof v.lastName === 'string' && v.lastName) own.lastname = v.lastName;
    const email = (typeof v.email === 'string' && v.email) || row.email;
    if (email) own.email = email;
    const phone = (typeof v.phone === 'string' && v.phone) || row.phone;
    if (phone) own.phone = phone;
    return own;
  }

  private props(app: HubSpotPrimaryApp, values: PrimaryValues): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(values) as [PrimaryFieldKey, ExportValue][]) {
      const name = app.properties[key];
      const field = primaryField(key);
      if (name && field) out[name] = hubspotValue(field.kind, value);
    }
    return out;
  }

  private async addToList(ctx: AdapterContext, app: HubSpotPrimaryApp, ids: string[]): Promise<void> {
    if (!ids.length) return;
    try {
      await ctx.client.put(`/crm/v3/lists/${encodeURIComponent(app.listId)}/memberships/add`, ids);
    } catch (error) {
      // The list was deleted in HubSpot: the copy itself is saved. Choosing HubSpot again makes a new list.
      if (!isStatus(error, 404)) throw error;
    }
  }
}
