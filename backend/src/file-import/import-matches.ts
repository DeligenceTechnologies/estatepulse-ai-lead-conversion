import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { nationalNumber } from '@/lead/duplicates/identity';
import { OVERWRITABLE_FIELDS, type FillableValues, type OverwritableField, plainValue } from '@/lead/duplicates/merge-rules';
import type { ContactFlags } from './import-engine.service';
import type { BuiltRow, LeadFields } from './import-rows';

/**
 * "Matches with your leads" on an upload: for a row that is already a lead, which of the file's values
 * replace the lead's; for a row that may be a lead already (its phone is one lead's and its email
 * another's, or the same number under another country code), whether it is merged into one of them
 * instead of becoming a new lead. Chosen in the upload dialog, checked again here on commit.
 */

/** What importing does with one field of a lead a row matches. */
export interface CompareField {
  field: OverwritableField;
  /** What the lead says now, as a person reads it; null when blank. */
  lead: string | null;
  /** What the file says. */
  file: string;
  /** fill: the lead has none, so it is filled anyway. fixes: the lead's phone has no country code, so the file's replaces it anyway. differs: both have one, a person chooses. */
  change: 'fill' | 'fixes' | 'differs';
}

export interface MatchLead {
  leadId: string;
  name: string;
  phone: string | null;
  email: string | null;
  compare: CompareField[];
}

export interface PossibleMatch extends MatchLead {
  /** phone: has this row's phone (its email is another lead's). email: has its email. other_code: the same number under another country code. */
  why: 'phone' | 'email' | 'other_code';
}

/** The person's choices, as sent with the upload. */
export interface MatchPlanInput {
  /** fill: keep what the lead says, fill only blanks (the default). file: the file's value wins. */
  rule: 'fill' | 'file';
  rows: { row: number; leadId?: string | null; use?: Partial<Record<OverwritableField, 'file' | 'lead'>> }[];
}

/** The choices, checked: what each row overwrites, and which lead a possible duplicate is merged into. */
export interface MatchPlan {
  overwrite(row: number): OverwritableField[];
  mergeInto(row: number): { leadId: string; by: 'phone' | 'email' } | null;
  readonly merges: number;
}

const LEAD_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  phone: true,
  normalizedPhone: true,
  email: true,
  normalizedEmail: true,
  location: true,
  minBudget: true,
  maxBudget: true,
  bedrooms: true,
  motivation: true,
  timezone: true,
} as const;
type LeadRow = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  normalizedPhone: string | null;
  email: string | null;
  normalizedEmail: string | null;
  location: string | null;
  minBudget: unknown;
  maxBudget: unknown;
  bedrooms: number | null;
  motivation: string | null;
  timezone: string | null;
};

const CHUNK = 500;
const MAX_PLAN_ROWS = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A row's values under the lead's own field names, as attaching reads them. */
export function rowValues(l: LeadFields): FillableValues {
  return {
    firstName: l.first_name,
    lastName: l.last_name,
    email: l.email,
    phone: l.phone,
    timezone: l.timezone,
    location: l.location,
    minBudget: l.min_budget,
    maxBudget: l.max_budget,
    bedrooms: l.bedrooms,
    motivation: l.motivation,
  };
}

/**
 * The fields where importing the row changes the lead, or could: only what the file has and the lead
 * does not already say. A phone or email is compared on its normalized form, so "+1 (512) 555-0106"
 * and "+15125550106" are the same; a phone the file has with no country code never replaces one.
 */
export function compareFields(lead: LeadRow, l: LeadFields): CompareField[] {
  const out: CompareField[] = [];
  const file = rowValues(l);
  for (const field of OVERWRITABLE_FIELDS) {
    const to = plainValue(file[field]);
    if (to === null) continue;
    const from = plainValue(lead[field as keyof LeadRow]);
    if (field === 'phone') {
      if (!l.normalized_phone) continue;
      if (from !== null && !lead.normalizedPhone) {
        out.push({ field, lead: from, file: to, change: 'fixes' });
        continue;
      }
      if (from !== null && lead.normalizedPhone === l.normalized_phone) continue;
    } else if (field === 'email') {
      if (!l.normalized_email) continue;
      if (from !== null && lead.normalizedEmail === l.normalized_email) continue;
    } else if (from !== null && from.toLowerCase() === to.toLowerCase()) continue;
    out.push({ field, lead: from, file: to, change: from === null ? 'fill' : 'differs' });
  }
  return out;
}

const nameOf = (l: LeadRow) => [l.firstName, l.lastName].filter(Boolean).join(' ') || l.email || l.phone || 'Unnamed lead';
const summary = (lead: LeadRow, l: LeadFields): MatchLead => ({
  leadId: lead.id,
  name: nameOf(lead),
  phone: lead.phone,
  email: lead.email,
  compare: compareFields(lead, l),
});

/**
 * For each row: the lead it is already (with what importing would change), or the leads it may be.
 * One query per 500 leads or numbers, never one per row.
 */
export async function findMatches(
  prisma: PrismaService,
  orgId: string,
  candidates: BuiltRow[],
  flags: ContactFlags,
): Promise<{ existing: Map<number, MatchLead & { by: 'phone' | 'email' }>; possible: Map<number, PossibleMatch[]> }> {
  // The same number under another country code, for rows that matched nobody exactly.
  const nationals = new Map<string, number[]>();
  for (const b of candidates) {
    if (flags.matchOf.has(b.rowNumber) || flags.sameAsRow.has(b.rowNumber)) continue;
    const n = nationalNumber(b.lead!.normalized_phone);
    if (n) nationals.set(n, [...(nationals.get(n) ?? []), b.rowNumber]);
  }
  const rowOf = new Map(candidates.map((c) => [c.rowNumber, c]));
  const otherCode = new Map<number, string[]>();
  const leads = new Map<string, LeadRow>();
  const keys = [...nationals.keys()];
  for (let i = 0; i < keys.length; i += CHUNK) {
    const found = await prisma.lead.findMany({
      where: { orgId, mergedIntoId: null, OR: keys.slice(i, i + CHUNK).map((n) => ({ normalizedPhone: { endsWith: n } })) },
      select: LEAD_SELECT,
    });
    for (const f of found) {
      const n = nationalNumber(f.normalizedPhone);
      for (const row of (n && nationals.get(n)) || []) {
        if (f.normalizedPhone === rowOf.get(row)!.lead!.normalized_phone) continue;
        otherCode.set(row, [...(otherCode.get(row) ?? []), f.id]);
        leads.set(f.id, f as LeadRow);
      }
    }
  }

  const ids = new Set<string>();
  for (const m of flags.matchOf.values()) ids.add(m.leadId);
  for (const list of flags.conflictOf.values()) list.forEach((id) => ids.add(id));
  const missing = [...ids].filter((id) => !leads.has(id));
  for (let i = 0; i < missing.length; i += CHUNK) {
    const found = await prisma.lead.findMany({ where: { orgId, id: { in: missing.slice(i, i + CHUNK) } }, select: LEAD_SELECT });
    for (const f of found) leads.set(f.id, f as LeadRow);
  }

  const existing = new Map<number, MatchLead & { by: 'phone' | 'email' }>();
  const possible = new Map<number, PossibleMatch[]>();
  for (const b of candidates) {
    const m = flags.matchOf.get(b.rowNumber);
    const hit = m && leads.get(m.leadId);
    if (m && hit) {
      existing.set(b.rowNumber, { ...summary(hit, b.lead!), by: m.by });
      continue;
    }
    const list: PossibleMatch[] = [];
    for (const id of flags.conflictOf.get(b.rowNumber) ?? []) {
      const lead = leads.get(id);
      if (!lead) continue;
      const why = lead.normalizedPhone && lead.normalizedPhone === b.lead!.normalized_phone ? 'phone' : 'email';
      list.push({ ...summary(lead, b.lead!), why });
    }
    for (const id of otherCode.get(b.rowNumber) ?? []) {
      const lead = leads.get(id)!;
      if (!list.some((x) => x.leadId === id)) list.push({ ...summary(lead, b.lead!), why: 'other_code' });
    }
    if (list.length) possible.set(b.rowNumber, list);
  }
  return { existing, possible };
}

/** Reads the choices sent with an upload (a JSON form field). Throws a validation error a person can act on. */
export function parseMatchPlan(json: unknown): MatchPlanInput | null {
  if (json === null || json === undefined) return null;
  const bad = (message: string) => new AppError('VALIDATION_ERROR', 'Invalid matches', [{ path: 'matches', message }]);
  if (typeof json !== 'object' || Array.isArray(json)) throw bad('The matches must be an object');
  const { rule, rows } = json as { rule?: unknown; rows?: unknown };
  if (rule !== 'fill' && rule !== 'file') throw bad('The rule must be "fill" or "file"');
  if (rows !== undefined && (!Array.isArray(rows) || rows.length > MAX_PLAN_ROWS)) throw bad(`The rows must be a list of at most ${MAX_PLAN_ROWS}`);
  const out: MatchPlanInput['rows'] = [];
  for (const r of (rows as unknown[] | undefined) ?? []) {
    if (!r || typeof r !== 'object') throw bad('Each row must be an object');
    const { row, leadId, use } = r as { row?: unknown; leadId?: unknown; use?: unknown };
    if (!Number.isInteger(row) || (row as number) < 1) throw bad('Each row needs its row number');
    if (leadId !== undefined && leadId !== null && (typeof leadId !== 'string' || !UUID.test(leadId))) throw bad('A lead id is not valid');
    const choice: Partial<Record<OverwritableField, 'file' | 'lead'>> = {};
    if (use !== undefined) {
      if (!use || typeof use !== 'object' || Array.isArray(use)) throw bad('A row’s fields must be an object');
      for (const [k, v] of Object.entries(use)) {
        if (!(OVERWRITABLE_FIELDS as readonly string[]).includes(k)) throw bad(`The field "${k}" cannot be taken from a file`);
        if (v !== 'file' && v !== 'lead') throw bad(`The field "${k}" must be "file" or "lead"`);
        choice[k as OverwritableField] = v;
      }
    }
    out.push({ row: row as number, leadId: (leadId as string | null | undefined) ?? null, use: choice });
  }
  return { rule, rows: out };
}

/**
 * The choices, checked against the file as it is now: a merge only into a lead the row may really be
 * (one of its possible matches), so a stale or forged id never moves a row onto someone else.
 */
export async function resolveMatchPlan(
  prisma: PrismaService,
  orgId: string,
  candidates: BuiltRow[],
  flags: ContactFlags,
  input: MatchPlanInput | null,
): Promise<MatchPlan | null> {
  if (!input) return null;
  const byRow = new Map(input.rows.map((r) => [r.row, r]));
  const wantsMerge = input.rows.some((r) => r.leadId);
  const possible = wantsMerge ? (await findMatches(prisma, orgId, candidates, flags)).possible : new Map<number, PossibleMatch[]>();
  const merges = new Map<number, { leadId: string; by: 'phone' | 'email' }>();
  for (const r of input.rows) {
    if (!r.leadId) continue;
    const target = possible.get(r.row)?.find((p) => p.leadId === r.leadId);
    if (target) merges.set(r.row, { leadId: target.leadId, by: target.why === 'email' ? 'email' : 'phone' });
  }
  return {
    overwrite: (row) => {
      const use = byRow.get(row)?.use ?? {};
      return OVERWRITABLE_FIELDS.filter((f) => (use[f] ?? (input.rule === 'file' ? 'file' : 'lead')) === 'file');
    },
    mergeInto: (row) => merges.get(row) ?? null,
    merges: merges.size,
  };
}
