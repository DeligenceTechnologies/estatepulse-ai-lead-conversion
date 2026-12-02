import type { Prisma } from '@prisma/client';
import { EXPORT_LEAD_SELECT, LEAD_EXPORTS, type ExportKind, type ExportLead, type ExportValue } from './lead-export';

/**
 * "Send leads to <provider>": every EstatePulse lead, from any source, becomes
 * a row in a table the owner picked, and the row follows the lead. One way
 * (EstatePulse -> provider). Pure definitions here; the job is LeadMirrorService.
 */

export type PushKind = ExportKind | 'email' | 'phone' | 'currency';

export const MIRROR_LEAD_SELECT = {
  ...EXPORT_LEAD_SELECT,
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
  updatedAt: true,
  mergedIntoId: true,
} satisfies Prisma.LeadSelect;
export type MirrorLead = Prisma.LeadGetPayload<{ select: typeof MIRROR_LEAD_SELECT }>;

export interface PushField {
  key: string;
  label: string;
  kind: PushKind;
  /** Core contact fields, shown first and picked by default. */
  core: boolean;
  value: (lead: MirrorLead, appUrl: string | null) => ExportValue;
}

const text = (v: string | null | undefined, max = 255) => (v && v.trim() ? v.trim().slice(0, max) : null);
const num = (v: Prisma.Decimal | number | null) => (v === null ? null : Number(v));

const CORE: PushField[] = [
  {
    key: 'fullName',
    label: 'Full name',
    kind: 'text',
    core: true,
    value: (l) => text([l.firstName, l.lastName].filter((p) => p && p.trim()).join(' ')),
  },
  { key: 'firstName', label: 'First name', kind: 'text', core: false, value: (l) => text(l.firstName) },
  { key: 'lastName', label: 'Last name', kind: 'text', core: false, value: (l) => text(l.lastName) },
  { key: 'email', label: 'Email', kind: 'email', core: true, value: (l) => text(l.email) },
  { key: 'phone', label: 'Phone', kind: 'phone', core: true, value: (l) => text(l.phone, 50) },
  { key: 'location', label: 'Location', kind: 'text', core: true, value: (l) => text(l.location) },
  { key: 'timeline', label: 'Timeline', kind: 'text', core: false, value: (l) => text(l.timeline) },
  { key: 'minBudget', label: 'Budget (min)', kind: 'currency', core: false, value: (l) => num(l.minBudget) },
  { key: 'maxBudget', label: 'Budget (max)', kind: 'currency', core: true, value: (l) => num(l.maxBudget) },
  { key: 'bedrooms', label: 'Bedrooms', kind: 'number', core: false, value: (l) => l.bedrooms },
  { key: 'motivation', label: 'Notes', kind: 'longText', core: false, value: (l) => text(l.motivation, 10_000) },
];

/** Picked by default among the extra fields. */
const DEFAULT_EXTRAS = new Set(['status', 'source', 'createdAt']);

export const PUSH_FIELDS: readonly PushField[] = [
  ...CORE,
  ...LEAD_EXPORTS.map((d) => ({ key: d.key, label: d.label, kind: d.kind, core: DEFAULT_EXTRAS.has(d.key), value: d.value as (l: ExportLead, appUrl: string | null) => ExportValue })),
];
const BY_KEY = new Map(PUSH_FIELDS.map((f) => [f.key, f]));
export const pushField = (key: string): PushField | undefined => BY_KEY.get(key);

/** Where and what to send, as stored in `settings.leadPush`. */
export interface LeadPushSettings {
  enabled: boolean;
  /** Provider-specific (Airtable: baseId, baseName, tableId, tableName, columns). */
  target: Record<string, unknown> & { columns: Record<string, string> };
  /** Human summary of the target ("Leads · All leads"). */
  summary: string;
  /** Null = every source. */
  sourceIds: string[] | null;
  /** Only leads created from this moment; null = existing leads too. */
  since: string | null;
  /** Why sending stopped (no write access...). Cleared when the owner saves again. */
  error: string | null;
  errorAt: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function readLeadPush(settings: Record<string, unknown>): LeadPushSettings | null {
  const p = settings.leadPush as Partial<LeadPushSettings> | undefined;
  if (!p || typeof p !== 'object' || !p.target || typeof p.target !== 'object') return null;
  const columns = (p.target as { columns?: unknown }).columns;
  if (!columns || typeof columns !== 'object') return null;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(columns as Record<string, unknown>)) if (pushField(k) && typeof v === 'string') clean[k] = v;
  return {
    enabled: p.enabled === true,
    target: { ...(p.target as Record<string, unknown>), columns: clean },
    summary: typeof p.summary === 'string' ? p.summary : '',
    sourceIds: Array.isArray(p.sourceIds) ? p.sourceIds.filter((s): s is string => typeof s === 'string' && UUID.test(s)) : null,
    since: typeof p.since === 'string' && !Number.isNaN(Date.parse(p.since)) ? p.since : null,
    error: typeof p.error === 'string' ? p.error : null,
    errorAt: typeof p.errorAt === 'string' ? p.errorAt : null,
  };
}

/** The values of `columns`' keys for one lead. */
export function pushValues(lead: MirrorLead, keys: string[], appUrl: string | null): Record<string, ExportValue> {
  const out: Record<string, ExportValue> = {};
  for (const key of keys) {
    const field = pushField(key);
    if (field) out[key] = field.value(lead, appUrl);
  }
  return out;
}
