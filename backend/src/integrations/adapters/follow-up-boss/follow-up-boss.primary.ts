import { AppError } from '@/common/errors/app-error';
import type { AdapterContext } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import type { ExportValue } from '../../sync/lead-export';
import { PRIMARY_FIELDS, isPrimaryFieldKey, primaryField, realtyVaLabel, type PrimaryFieldKey, type PrimaryKind, type PrimaryValues } from '../../primary/primary-fields';
import type { AdapterPrimary, PrimaryCreated, PrimaryOption, PrimaryRecord, PrimaryRow } from '../../primary/primary.types';
import { RV_TAG, isRealtyVaCustomField } from './follow-up-boss.mapping';

/**
 * Follow Up Boss as the primary app. FUB has one People list and no tables,
 * so the copy lives on people, in custom fields RealtyVA owns (labels
 * "RealtyVA ...") and the tag "RealtyVA". The person's own fields (name,
 * emails, phones, stage, agent, other tags) are only filled when RealtyVA
 * creates the person, and never written after.
 *
 * Endpoints (FUB API v1), all on the people API, which runs no action plans
 * or automations (unlike POST /v1/events):
 *  - GET  /v1/customFields?limit=100&offset=      our custom fields made before
 *  - POST /v1/customFields                        make one (account owner only)
 *  - POST /v1/people?deduplicate=true             make a person; an existing one (same email or phone) is returned unchanged
 *  - PUT  /v1/people/{id}?mergeTags=true          our fields, and the tag added to the person's tags
 *  - GET  /v1/people?id=1,2,..&fields=allFields   read copies back, 100 at a time
 */

const PERSON_ID = /^\d{1,20}$/;
const FIELD_NAME = /^custom[A-Za-z0-9_]{1,100}$/;
/** FUB does not publish a limit for a text custom field: long text (AI summary, other details) is capped. */
const MAX_TEXT = 4_000;
const SOURCE = 'RealtyVA';

/** What primary sync stores for Follow Up Boss (`primary_target.app`). */
export interface FubPrimaryApp {
  /** Lead field -> our custom field's API name ("customRealtyVAStatus"). */
  fields: Partial<Record<PrimaryFieldKey, string>>;
}

interface FubCustomField {
  id?: number;
  label?: string;
  name?: string;
  type?: string;
}

interface FubPersonOut {
  id?: number | string;
  updated?: string;
  tags?: unknown;
  [key: string]: unknown;
}

/** The custom field type made for each kind of lead field. Dates stay text, so the time is kept. */
export const fubFieldType = (kind: PrimaryKind): 'number' | 'text' => (kind === 'number' || kind === 'currency' ? 'number' : 'text');

/** A lead value as a FUB custom field value. Null clears the field. */
export function fubValue(kind: PrimaryKind, value: ExportValue | undefined): string | number | null {
  if (value === null || value === undefined || value === '') return kind === 'checkbox' ? 'No' : null;
  if (kind === 'number' || kind === 'currency') {
    const n = typeof value === 'number' ? value : Number(String(value).replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (kind === 'checkbox') return value === true || value === 'Yes' ? 'Yes' : 'No';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value).slice(0, MAX_TEXT);
}

/** A FUB custom field value read back, in lead form. */
export function fubValueOf(kind: PrimaryKind, raw: unknown): ExportValue {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' ? String(raw) : '';
  if (kind === 'checkbox') return /^(yes|true|1)$/i.test(text);
  if (!text) return null;
  if (kind === 'number' || kind === 'currency') {
    const n = Number(text.replace(/[^\d.-]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return text;
}

export function readFubPrimaryApp(app: Record<string, unknown> | null | undefined): FubPrimaryApp | null {
  if (!app) return null;
  const fields: FubPrimaryApp['fields'] = {};
  for (const [k, v] of Object.entries((app as Partial<FubPrimaryApp>).fields ?? {})) {
    if (isPrimaryFieldKey(k) && typeof v === 'string' && FIELD_NAME.test(v) && isRealtyVaCustomField(v)) fields[k] = v;
  }
  return fields.realtyvaId ? { fields } : null;
}

const appOf = (app: Record<string, unknown>): FubPrimaryApp => {
  const a = readFubPrimaryApp(app);
  if (!a) throw new AppError('CONFLICT', 'Set up Follow Up Boss for primary sync again: RealtyVA cannot find its custom fields there.');
  return a;
};

const isStatus = (error: unknown, ...status: number[]) => error instanceof NangoError && status.includes(error.status);

export class FollowUpBossPrimary implements AdapterPrimary {
  readonly scopes: readonly string[] = [];
  readonly needs = null;
  readonly sameRecordBy = 'email or phone';
  readonly requirement = 'Follow Up Boss must be connected by the account owner, because only the owner can add custom fields.';
  /** FUB has no batch create or update. */
  readonly batchSize = 1;
  readonly readsByTime = false;

  async options(): Promise<PrimaryOption[]> {
    return [];
  }

  async prepare(ctx: AdapterContext, _input: { optionId: string | null; previous: Record<string, unknown> | null }, keys: readonly PrimaryFieldKey[]) {
    const existing: FubCustomField[] = [];
    // Bounded: 10 pages of 100 is more custom fields than an account has.
    for (let page = 0; page < 10; page++) {
      const res = await ctx.client.get<{ customfields?: FubCustomField[]; _metadata?: { total?: number } }>('/v1/customFields', {
        limit: 100,
        offset: page * 100,
      });
      existing.push(...(res.customfields ?? []));
      if ((res.customfields ?? []).length < 100) break;
    }
    const byLabel = new Map(existing.filter((f) => f.label && f.name).map((f) => [f.label!.trim().toLowerCase(), f.name!]));

    const fields: FubPrimaryApp['fields'] = {};
    for (const f of PRIMARY_FIELDS.filter((x) => !x.tableOnly && keys.includes(x.key))) {
      const label = realtyVaLabel(f.label);
      let name = byLabel.get(label.toLowerCase());
      if (!name) {
        try {
          const made = await ctx.client.post<FubCustomField>('/v1/customFields', { label, type: fubFieldType(f.kind) }, { retries: 0 });
          name = made.name;
        } catch (error) {
          if (isStatus(error, 403)) {
            throw new AppError('FORBIDDEN', `Only the Follow Up Boss account owner can add custom fields. Connect Follow Up Boss as the owner, then try again.`);
          }
          throw error;
        }
      }
      // A field must be one we can tell apart from the account's own (import skips them).
      if (!name || !FIELD_NAME.test(name) || !isRealtyVaCustomField(name)) {
        throw new AppError('CONFLICT', `Follow Up Boss gave the custom field "${label}" an unexpected name. Rename or remove that field in Follow Up Boss, then try again.`);
      }
      fields[f.key] = name;
    }
    const app: FubPrimaryApp = { fields };
    return { app: { ...app }, summary: `RealtyVA custom fields · "${RV_TAG}" tag` };
  }

  objectType(): string {
    return 'followupboss-primary:person';
  }

  /** Nothing to look up first: creating with deduplicate finds the person by email or phone. */
  async match(): Promise<Map<string, string>> {
    return new Map();
  }

  async create(ctx: AdapterContext, raw: Record<string, unknown>, rows: PrimaryRow[]): Promise<PrimaryCreated[]> {
    const app = appOf(raw);
    const out: PrimaryCreated[] = [];
    for (const row of rows) {
      const v = row.values;
      const email = (typeof v.email === 'string' && v.email) || row.email;
      const phone = (typeof v.phone === 'string' && v.phone) || row.phone;
      const body = {
        ...(typeof v.firstName === 'string' && v.firstName ? { firstName: v.firstName } : {}),
        ...(typeof v.lastName === 'string' && v.lastName ? { lastName: v.lastName } : {}),
        ...(email ? { emails: [{ value: email, type: 'home', isPrimary: true }] } : {}),
        ...(phone ? { phones: [{ value: phone, type: 'mobile', isPrimary: true }] } : {}),
        source: SOURCE,
        tags: [RV_TAG],
        ...this.customs(app, v),
      };
      // Never retried blindly; with deduplicate a repeat finds the person made the first time anyway.
      const person = await ctx.client.post<FubPersonOut>('/v1/people', body, { retries: 0, params: { deduplicate: 'true' } });
      const id = person?.id !== undefined && person?.id !== null ? String(person.id) : '';
      if (!PERSON_ID.test(id)) throw new AppError('UPSTREAM_ERROR', 'Follow Up Boss did not confirm the new person.');
      // Our copy (made now, or by an earlier try) carries this lead's RealtyVA ID. Any other person was found
      // by email or phone and returned unchanged: the engine checks it, then writes our fields to it.
      const ours = String(person[app.fields.realtyvaId!] ?? '').trim() === row.leadId;
      out.push({ externalId: id, existing: !ours });
    }
    return out;
  }

  /** Writes our custom fields and adds the tag; the person's other tags and fields stay. */
  async update(ctx: AdapterContext, raw: Record<string, unknown>, rows: { externalId: string; values: PrimaryValues }[]): Promise<void> {
    const app = appOf(raw);
    for (const r of rows) {
      if (!PERSON_ID.test(r.externalId)) continue;
      await ctx.client.put(`/v1/people/${r.externalId}`, { tags: [RV_TAG], ...this.customs(app, r.values) }, undefined, { mergeTags: 'true' });
    }
  }

  async read(ctx: AdapterContext, raw: Record<string, unknown>, req: { since: Date | null; externalIds: string[] }): Promise<PrimaryRecord[]> {
    const app = appOf(raw);
    const ids = req.externalIds.filter((id) => PERSON_ID.test(id));
    const entries = Object.entries(app.fields) as [PrimaryFieldKey, string][];
    const out: PrimaryRecord[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      const res = await ctx.client.get<{ people?: FubPersonOut[] }>('/v1/people', { id: ids.slice(i, i + 100).join(','), fields: 'allFields', limit: 100 });
      for (const p of res.people ?? []) {
        const updatedAt = typeof p.updated === 'string' && !Number.isNaN(Date.parse(p.updated)) ? new Date(p.updated) : null;
        if (req.since && updatedAt && updatedAt <= req.since) continue;
        const values: PrimaryValues = {};
        for (const [key, name] of entries) {
          const field = primaryField(key);
          if (field) values[key] = fubValueOf(field.kind, p[name]);
        }
        out.push({ externalId: String(p.id), leadId: typeof values.realtyvaId === 'string' ? values.realtyvaId : null, values, updatedAt });
      }
    }
    return out;
  }

  /** The lead left RealtyVA: our tag removed and our fields cleared. The person and everything else stay. */
  async release(ctx: AdapterContext, raw: Record<string, unknown>, externalId: string): Promise<void> {
    const app = appOf(raw);
    if (!PERSON_ID.test(externalId)) return;
    const person = await ctx.client.get<FubPersonOut>(`/v1/people/${externalId}`, { fields: 'allFields' });
    const tags = Array.isArray(person.tags) ? person.tags.filter((t): t is string => typeof t === 'string' && t.trim().toLowerCase() !== RV_TAG.toLowerCase()) : [];
    const cleared: Record<string, null> = {};
    for (const name of Object.values(app.fields)) cleared[name!] = null;
    // Without mergeTags the list sent replaces the person's tags: theirs, minus ours.
    await ctx.client.put(`/v1/people/${externalId}`, { tags, ...cleared });
  }

  private customs(app: FubPrimaryApp, values: PrimaryValues): Record<string, string | number | null> {
    const out: Record<string, string | number | null> = {};
    for (const [key, value] of Object.entries(values) as [PrimaryFieldKey, ExportValue][]) {
      const name = app.fields[key];
      const field = primaryField(key);
      if (name && field) out[name] = fubValue(field.kind, value);
    }
    return out;
  }
}
