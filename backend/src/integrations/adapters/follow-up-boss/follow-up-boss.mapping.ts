import type { ImportedRecord } from '../adapter.interface';

/**
 * Pure Follow Up Boss ⇄ lead mapping. No HTTP here.
 *
 * A FUB person (GET /v1/people?fields=allFields) looks like:
 *   { id, firstName, lastName, name, stage, source, price, background, tags[],
 *     assignedTo, emails[{ value, type, status, isPrimary }],
 *     phones[{ value, type, status, isPrimary }], addresses[{ city, state, code, country }],
 *     customXxx: … }
 */

export interface FubContactPoint {
  value?: string | null;
  type?: string | null;
  status?: string | null;
  isPrimary?: boolean | number | null;
}

export interface FubAddress {
  type?: string | null;
  street?: string | null;
  city?: string | null;
  state?: string | null;
  code?: string | null;
  country?: string | null;
}

export interface FubPerson {
  id: number | string;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  stage?: string | null;
  source?: string | null;
  price?: number | string | null;
  background?: string | null;
  timeframe?: string | null;
  tags?: string[] | null;
  assignedTo?: string | null;
  emails?: FubContactPoint[] | null;
  phones?: FubContactPoint[] | null;
  addresses?: FubAddress[] | null;
  [custom: string]: unknown;
}

/** Stages never imported: the person was binned in Follow Up Boss. */
export const SKIPPED_STAGES: ReadonlySet<string> = new Set(['trash']);

/**
 * What primary sync puts on a person (follow-up-boss.primary.ts): its custom
 * fields (labels "RealtyVA ...", so FUB names them "customRealtyVA...") and
 * its tag. They are RealtyVA's own values: never imported back onto a lead,
 * or each copy would feed the lead's "Other details" and grow on every sync.
 */
export const RV_CUSTOM_PREFIX = 'customRealtyVA';
export const RV_TAG = 'RealtyVA';
export const isRealtyVaCustomField = (key: string) => key.toLowerCase().startsWith(RV_CUSTOM_PREFIX.toLowerCase());

/** Statuses FUB puts on an email or phone it knows is dead. */
const DEAD = /^(bad|not valid|invalid|bounced|unsubscribed|wrong)/i;

const clean = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : null);

const toNumber = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : null;
  const text = clean(v);
  if (!text) return null;
  const n = Number(text.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

const isPrimary = (p: FubContactPoint) => p.isPrimary === true || p.isPrimary === 1;
const usable = (p: FubContactPoint) => Boolean(clean(p.value)) && !DEAD.test(p.status ?? '');

/** The primary usable email, else the first usable one. */
export function pickEmail(emails: FubContactPoint[] | null | undefined): string | null {
  const list = (emails ?? []).filter(usable);
  const hit = list.find(isPrimary) ?? list[0];
  return hit ? clean(hit.value)!.toLowerCase() : null;
}

/**
 * The number the AI should call and text: a usable mobile first (primary
 * mobile before any mobile), then the primary number, then any usable one.
 */
export function pickPhone(phones: FubContactPoint[] | null | undefined): string | null {
  const list = (phones ?? []).filter(usable);
  const mobile = (p: FubContactPoint) => /mobile|cell/i.test(p.type ?? '');
  const hit = list.find((p) => mobile(p) && isPrimary(p)) ?? list.find(mobile) ?? list.find(isPrimary) ?? list[0];
  return hit ? clean(hit.value) : null;
}

export function pickLocation(addresses: FubAddress[] | null | undefined): string | null {
  const a = (addresses ?? []).find((x) => clean(x.city) || clean(x.state) || clean(x.code));
  if (!a) return null;
  return [clean(a.city), clean(a.state), clean(a.code), clean(a.country)].filter(Boolean).join(', ') || null;
}

/** "customBudgetMax" -> "Budget Max". */
const customLabel = (key: string) =>
  key
    .replace(/^custom/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim() || key;

export function personToRecord(p: FubPerson): ImportedRecord {
  const customFields: Record<string, string> = {};
  const add = (label: string, value: unknown) => {
    const v = clean(value);
    if (v) customFields[label] = v.slice(0, 1000);
  };
  add('Follow Up Boss stage', p.stage);
  add('Follow Up Boss source', p.source);
  add('Follow Up Boss agent', p.assignedTo);
  const tags = Array.isArray(p.tags) ? p.tags.filter((t) => typeof t === 'string' && t.trim().toLowerCase() !== RV_TAG.toLowerCase()) : [];
  if (tags.length) add('Follow Up Boss tags', tags.join(', '));
  for (const [key, value] of Object.entries(p)) {
    if (isRealtyVaCustomField(key)) continue;
    if (/^custom[A-Z0-9]/.test(key) && (typeof value === 'string' || typeof value === 'number')) add(customLabel(key), value);
  }

  // Older accounts only fill `name`: split it when the parts are empty.
  let firstName = clean(p.firstName);
  let lastName = clean(p.lastName);
  if (!firstName && !lastName && clean(p.name)) {
    const [first, ...rest] = clean(p.name)!.split(/\s+/);
    firstName = first ?? null;
    lastName = rest.join(' ') || null;
  }

  const phone = pickPhone(p.phones);
  return {
    objectType: 'followupboss:person',
    externalId: String(p.id),
    firstName,
    lastName,
    email: pickEmail(p.emails),
    phone,
    location: pickLocation(p.addresses),
    timeline: clean(p.timeframe),
    motivation: clean(p.background),
    maxBudget: toNumber(p.price),
    customFields,
    // The exact numbers synced, so a write-back replaces the right entry and keeps the others.
    meta: { ...(phone ? { phone } : {}), ...(pickEmail(p.emails) ? { email: pickEmail(p.emails)! } : {}) },
  };
}

/**
 * The person's email or phone list with the synced entry replaced by `next`
 * (made primary), every other entry kept. FUB replaces the whole list on PUT,
 * so the list sent must be complete.
 */
export function replacePoint(list: FubContactPoint[] | null | undefined, previous: string | undefined, next: string, kind: 'email' | 'phone'): FubContactPoint[] {
  const same = (a: string | null | undefined, b: string | null | undefined) =>
    Boolean(a && b) && (kind === 'email' ? a!.trim().toLowerCase() === b!.trim().toLowerCase() : a!.replace(/\D/g, '') === b!.replace(/\D/g, ''));
  const kept = (list ?? [])
    .filter((p) => clean(p.value) && !same(p.value, next) && !same(p.value, previous))
    .map((p) => ({ value: clean(p.value)!, type: p.type ?? 'other', isPrimary: false }));
  const replaced = (list ?? []).find((p) => same(p.value, previous));
  return [{ value: next, type: replaced?.type ?? (kind === 'phone' ? 'mobile' : 'home'), isPrimary: true }, ...kept];
}
