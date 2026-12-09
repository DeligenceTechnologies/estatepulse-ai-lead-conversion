import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { EXPORT_LEAD_SELECT, exportDef, type ExportKind, type ExportValue } from '../sync/lead-export';
import { normalize, type SyncField, type SyncValues } from '../sync/two-way';

/**
 * Primary sync: which lead fields go to the primary app, which way, and in
 * what form. Pure: no database, no HTTP.
 *
 * Two-way fields are the lead's contact facts; an edit made in the app comes
 * back to the lead (rules in sync/two-way.ts). Every other field belongs to
 * RealtyVA (status, score, AI summary...) and only goes out.
 */

export type PrimaryKind = ExportKind | 'email' | 'phone' | 'currency';

export const PRIMARY_FIELD_KEYS = [
  'realtyvaId',
  'fullName',
  'firstName',
  'lastName',
  'email',
  'phone',
  'location',
  'timeline',
  'minBudget',
  'maxBudget',
  'bedrooms',
  'motivation',
  'status',
  'temperature',
  'score',
  'aiSummary',
  'assignedTo',
  'source',
  'buyingIntent',
  'financingStatus',
  'lostReason',
  'lastContactAt',
  'callbackAt',
  'createdAt',
  'dnc',
  'utmSource',
  'utmMedium',
  'utmCampaign',
  'link',
  'otherDetails',
] as const;
export type PrimaryFieldKey = (typeof PRIMARY_FIELD_KEYS)[number];
export type PrimaryValues = Partial<Record<PrimaryFieldKey, ExportValue>>;

export interface PrimaryField {
  key: PrimaryFieldKey;
  /** The column / property / custom field name in the app, before any "RealtyVA" prefix. */
  label: string;
  kind: PrimaryKind;
  /** both: edits in the app come back to the lead. out: RealtyVA owns it. */
  direction: 'both' | 'out';
  /** Always sent: without it the copy cannot say who the lead is, or be found again. */
  required: boolean;
  /** Only the Airtable table has it (its first column). HubSpot and Follow Up Boss have their own name. */
  tableOnly?: boolean;
}

export const PRIMARY_FIELDS: readonly PrimaryField[] = [
  { key: 'realtyvaId', label: 'RealtyVA ID', kind: 'text', direction: 'out', required: true },
  { key: 'fullName', label: 'Name', kind: 'text', direction: 'out', required: true, tableOnly: true },
  { key: 'firstName', label: 'First name', kind: 'text', direction: 'both', required: true },
  { key: 'lastName', label: 'Last name', kind: 'text', direction: 'both', required: true },
  { key: 'email', label: 'Email', kind: 'email', direction: 'both', required: true },
  { key: 'phone', label: 'Phone', kind: 'phone', direction: 'both', required: true },
  { key: 'location', label: 'Location', kind: 'text', direction: 'both', required: false },
  { key: 'timeline', label: 'Timeline', kind: 'text', direction: 'both', required: false },
  { key: 'minBudget', label: 'Budget (min)', kind: 'currency', direction: 'both', required: false },
  { key: 'maxBudget', label: 'Budget (max)', kind: 'currency', direction: 'both', required: false },
  { key: 'bedrooms', label: 'Bedrooms', kind: 'number', direction: 'both', required: false },
  { key: 'motivation', label: 'Notes', kind: 'longText', direction: 'both', required: false },
  { key: 'status', label: 'Lead status', kind: 'select', direction: 'out', required: false },
  { key: 'temperature', label: 'Temperature', kind: 'select', direction: 'out', required: false },
  { key: 'score', label: 'Lead score', kind: 'number', direction: 'out', required: false },
  { key: 'aiSummary', label: 'AI summary', kind: 'longText', direction: 'out', required: false },
  { key: 'assignedTo', label: 'Assigned agent', kind: 'text', direction: 'out', required: false },
  { key: 'source', label: 'Lead source', kind: 'text', direction: 'out', required: false },
  { key: 'buyingIntent', label: 'Buying intent', kind: 'text', direction: 'out', required: false },
  { key: 'financingStatus', label: 'Financing', kind: 'text', direction: 'out', required: false },
  { key: 'lostReason', label: 'Lost reason', kind: 'text', direction: 'out', required: false },
  { key: 'lastContactAt', label: 'Last contacted', kind: 'dateTime', direction: 'out', required: false },
  { key: 'callbackAt', label: 'Callback at', kind: 'dateTime', direction: 'out', required: false },
  { key: 'createdAt', label: 'Added on', kind: 'dateTime', direction: 'out', required: false },
  { key: 'dnc', label: 'Do not contact', kind: 'checkbox', direction: 'out', required: false },
  { key: 'utmSource', label: 'UTM source', kind: 'text', direction: 'out', required: false },
  { key: 'utmMedium', label: 'UTM medium', kind: 'text', direction: 'out', required: false },
  { key: 'utmCampaign', label: 'UTM campaign', kind: 'text', direction: 'out', required: false },
  { key: 'link', label: 'RealtyVA link', kind: 'url', direction: 'out', required: false },
  { key: 'otherDetails', label: 'Other details', kind: 'longText', direction: 'out', required: false },
];

/** A field's name in HubSpot and Follow Up Boss: "Lead status" -> "RealtyVA Lead status"; "RealtyVA ID" stays. */
export const realtyVaLabel = (label: string) => (/^realtyva\b/i.test(label) ? label : `RealtyVA ${label}`);

const BY_KEY = new Map(PRIMARY_FIELDS.map((f) => [f.key, f]));
export const primaryField = (key: string): PrimaryField | undefined => BY_KEY.get(key as PrimaryFieldKey);
export const isPrimaryFieldKey = (key: unknown): key is PrimaryFieldKey => typeof key === 'string' && BY_KEY.has(key as PrimaryFieldKey);

/** The two-way fields, as two-way.ts names them (the keys are the same). */
export const TWO_WAY_KEYS = PRIMARY_FIELDS.filter((f) => f.direction === 'both').map((f) => f.key as SyncField);
export const isTwoWayKey = (key: PrimaryFieldKey): key is PrimaryFieldKey & SyncField => primaryField(key)?.direction === 'both';

/**
 * The fields an owner's choice resolves to: what they ticked plus every
 * required field, in the canonical order. Unknown keys are refused by the
 * caller before this; here they are dropped. `null` = every field.
 */
export function resolveKeys(chosen: readonly string[] | null | undefined): PrimaryFieldKey[] {
  const picked = chosen ? new Set(chosen.filter(isPrimaryFieldKey)) : null;
  return PRIMARY_FIELDS.filter((f) => f.required || !picked || picked.has(f.key)).map((f) => f.key);
}

export const PRIMARY_LEAD_SELECT = {
  ...EXPORT_LEAD_SELECT,
  orgId: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  normalizedEmail: true,
  normalizedPhone: true,
  location: true,
  timeline: true,
  motivation: true,
  minBudget: true,
  maxBudget: true,
  bedrooms: true,
  customFields: true,
  dncStatus: true,
  needsReview: true,
  mergedIntoId: true,
  updatedAt: true,
} satisfies Prisma.LeadSelect;
export type PrimaryLead = Prisma.LeadGetPayload<{ select: typeof PRIMARY_LEAD_SELECT }>;

const text = (v: string | null | undefined, max = 255): string | null => (v && v.trim() ? v.trim().slice(0, max) : null);

/** The lead's custom fields as "name: value" lines, sorted, so the text is stable. */
export function otherDetails(custom: unknown): string | null {
  if (!custom || typeof custom !== 'object' || Array.isArray(custom)) return null;
  const lines = Object.entries(custom as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== '')
    // RealtyVA's own copy fields, if an app ever handed them back: never sent out again (no feedback loop).
    .filter(([k]) => !/^\s*realtyva[\s_]/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k.trim()}: ${typeof v === 'object' ? JSON.stringify(v) : String(v).trim()}`.replace(/\s*\n\s*/g, ' '));
  return lines.length ? lines.join('\n').slice(0, 10_000) : null;
}

/**
 * The lead's current value of each two-way field, in the form both sides are
 * compared in. Phone is the E.164 form when it parsed and email the lower-case
 * form, so what we send and what we compare are the same value.
 */
export function localTwoWay(lead: PrimaryLead): SyncValues {
  const out: SyncValues = {};
  for (const f of TWO_WAY_KEYS) {
    let raw: unknown = lead[f as keyof PrimaryLead];
    if (f === 'phone') raw = lead.normalizedPhone ?? lead.phone;
    if (f === 'email') raw = lead.normalizedEmail ?? (lead.email ? lead.email.trim().toLowerCase() : null);
    out[f] = normalize(f, raw !== null && raw !== undefined && typeof raw === 'object' ? String(raw) : raw);
  }
  return out;
}

/** One lead's values of `keys`, ready to write. */
export function primaryValues(lead: PrimaryLead, keys: readonly PrimaryFieldKey[], appUrl: string | null): PrimaryValues {
  const twoWay = localTwoWay(lead);
  const out: PrimaryValues = {};
  for (const key of keys) {
    if (isTwoWayKey(key)) {
      out[key] = twoWay[key] ?? null;
      continue;
    }
    switch (key) {
      case 'realtyvaId':
        out.realtyvaId = lead.id;
        break;
      case 'fullName':
        out.fullName = text([lead.firstName, lead.lastName].map((p) => p?.trim()).filter(Boolean).join(' ')) ?? text(lead.email) ?? text(lead.phone, 50);
        break;
      case 'dnc':
        out.dnc = lead.dncStatus;
        break;
      case 'otherDetails':
        out.otherDetails = otherDetails(lead.customFields);
        break;
      default: {
        const def = exportDef(key);
        out[key] = def ? def.value(lead, appUrl) : null;
      }
    }
  }
  return out;
}

/** Only the RealtyVA-owned values, hashed: the copy needs a write when this changes. */
export function outHash(values: PrimaryValues): string {
  const own = Object.entries(values)
    .filter(([k]) => !isTwoWayKey(k as PrimaryFieldKey))
    .sort(([a], [b]) => a.localeCompare(b));
  return createHash('sha256').update(JSON.stringify(own)).digest('hex');
}

/** The two-way part of `values`, as two-way.ts compares it. */
export function twoWayPart(values: PrimaryValues): SyncValues {
  const out: SyncValues = {};
  for (const f of TWO_WAY_KEYS) if (f in values) out[f] = normalize(f, values[f as PrimaryFieldKey]);
  return out;
}

/** The RealtyVA-owned part of `values`. */
export function outPart(values: PrimaryValues): PrimaryValues {
  const out: PrimaryValues = {};
  for (const [k, v] of Object.entries(values) as [PrimaryFieldKey, ExportValue][]) if (!isTwoWayKey(k)) out[k] = v;
  return out;
}
