import { Injectable, Logger } from '@nestjs/common';
import { LeadStatus, LeadTemperature, Prisma, type ConsentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { suppressedPhones } from '@/lead/contact-suppression';
import { DUPLICATE_REASON } from '@/lead/duplicates/duplicate-reasons';
import { LeadIntakeService, decideMatch } from '@/lead/duplicates/lead-intake.service';
import { withSurvivors } from '@/lead/duplicates/merged-redirect';
import type { OutreachRequest } from '@/outreach/schedule';
import { approveImportRows } from './approval';
import type { BuiltRow, LeadFields, RowIssue } from './import-rows';

export const DNC_REASON = 'This contact previously opted out — imported as do-not-contact';
/** Preview note on a row whose phone or email is already a lead's. */
export const ALREADY_A_LEAD_NOTE = 'Already a lead — this row will be added to that lead\'s history, not imported as a new lead';

const DB_BATCH = 500;
const CONTACT_CHUNK = 2_000;
const ERROR_SAMPLE_LIMIT = 50;

export interface Approval {
  /**
   * Whether this row may be approved as it lands, without a person looking at it.
   * `flags` carries what only the engine knows: whether the row collides with
   * another lead, and whether it inherited do-not-contact.
   */
  rule: (row: BuiltRow, flags: { dnc: boolean; duplicate: boolean }) => boolean;
  by: { userId: string | null };
  /** Scheduling on: approved leads join this outreach batch instead of being released at once. */
  outreach?: OutreachRequest;
}

export class RunStats {
  inserted = 0;
  unchanged = 0;
  updated = 0;
  dncInherited = 0;
  possibleDuplicates = 0;
  /** Rows whose phone or email was already a lead's: attached to that lead, no new lead made. */
  attached = 0;
  autoApproved = 0;
  autoReleased = 0;
  autoHeld: { rowId: string; leadId: string; reason: string }[] = [];
  relinked = 0;
  skipped: Partial<Record<RowIssue, number>> = {};
  errorSample: { row: number; code: RowIssue }[] = [];

  skip(row: number, code: RowIssue): void {
    this.skipped[code] = (this.skipped[code] ?? 0) + 1;
    if (this.errorSample.length < ERROR_SAMPLE_LIMIT) this.errorSample.push({ row, code });
  }
}

interface Tracked {
  id: string;
  rowKey: string;
  contentHash: string;
  reviewState: string;
  leadId: string | null;
  rowNumber: number;
}

const TRACKED_FIELDS = {
  id: true,
  rowKey: true,
  contentHash: true,
  reviewState: true,
  leadId: true,
  rowNumber: true,
} satisfies Prisma.ImportRowSelect;

/**
 * Turns the rows of an uploaded file into leads held for the owner's review.
 * Every row is tracked by a stable key, so a retried import never makes a
 * second lead; a row whose phone or email is already a lead's is added to
 * that lead's history instead of becoming a duplicate.
 */
@Injectable()
export class ImportEngineService {
  private readonly logger = new Logger('FileImport');

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly intake: LeadIntakeService,
  ) {}

  async importRows(
    orgId: string,
    sourceId: string,
    defaultConsent: ConsentStatus,
    rows: BuiltRow[],
    stats: RunStats,
    importReason: string,
    approve: Approval | null,
  ): Promise<void> {
    const tracked = await this.prisma.importRow.findMany({ where: { orgId, leadSourceId: sourceId }, select: TRACKED_FIELDS });
    const known = new Map(tracked.map((t) => [t.rowKey, t]));
    const runPhones = new Set<string>();
    const runEmails = new Set<string>();
    for (let i = 0; i < rows.length; i += DB_BATCH) {
      await this.persistBatch(orgId, sourceId, defaultConsent, rows.slice(i, i + DB_BATCH), known, runPhones, runEmails, stats, importReason, approve);
    }
  }

  private async persistBatch(
    orgId: string,
    sourceId: string,
    defaultConsent: ConsentStatus,
    batch: BuiltRow[],
    known: Map<string, Tracked>,
    runPhones: Set<string>,
    runEmails: Set<string>,
    stats: RunStats,
    importReason: string,
    approve: Approval | null,
    retried = false,
  ): Promise<void> {
    const fresh: BuiltRow[] = [];
    const refresh: { row: BuiltRow; tracked: Tracked }[] = [];
    const relink = new Map<string, string>();

    for (const b of batch) {
      const t = known.get(b.key!);
      if (!t || t.leadId === null) {
        if (t) relink.set(b.key!, t.id);
        fresh.push(b);
      } else if (t.contentHash !== b.hash && t.reviewState === 'pending') {
        // Still waiting for the owner: the lead follows what the file now says.
        refresh.push({ row: b, tracked: t });
      } else {
        stats.unchanged += 1;
      }
    }

    const needContact = [...fresh, ...refresh.map((r) => r.row)];
    const phones = [...new Set(needContact.map((b) => b.lead!.normalized_phone).filter((p): p is string => !!p))];
    const emails = [...new Set(needContact.map((b) => b.lead!.normalized_email).filter((e): e is string => !!e))];
    const ownLeadIds = refresh.map((r) => r.tracked.leadId).filter((id): id is string => !!id);
    let contacts: { id: string; normalizedPhone: string | null; normalizedEmail: string | null; dncStatus: boolean; mergedIntoId: string | null }[] = [];
    if (phones.length || emails.length || ownLeadIds.length) {
      contacts = await this.prisma.lead.findMany({
        where: {
          orgId,
          OR: [
            ...(phones.length ? [{ normalizedPhone: { in: phones } }] : []),
            ...(emails.length ? [{ normalizedEmail: { in: emails } }] : []),
            ...(ownLeadIds.length ? [{ id: { in: ownLeadIds } }] : []),
          ],
        },
        orderBy: [{ mergedAt: { sort: 'desc', nulls: 'first' } }, { createdAt: 'desc' }],
        select: { id: true, normalizedPhone: true, normalizedEmail: true, dncStatus: true, mergedIntoId: true },
      });
      // A merged lead's other number or address stands for its survivor.
      contacts = await withSurvivors(this.prisma, contacts);
    }
    const ownDnc = new Map(contacts.map((c) => [c.id, c.dncStatus]));
    const optedOut = await suppressedPhones(this.prisma, orgId, phones);
    const assess = (l: LeadFields, self: string | null) => {
      const p = l.normalized_phone;
      const e = l.normalized_email;
      const others = contacts.filter((c) => c.id !== self && ((p && c.normalizedPhone === p) || (e && c.normalizedEmail === e)));
      const dnc = others.some((c) => c.dncStatus) || Boolean(self && ownDnc.get(self)) || Boolean(p && optedOut.has(p));
      const duplicate = others.length > 0 || Boolean((p && runPhones.has(p)) || (e && runEmails.has(e)));
      if (p) runPhones.add(p);
      if (e) runEmails.add(e);
      return { dnc, duplicate };
    };
    const reasons = (dnc: boolean, duplicate: boolean, rest: string[]) => [
      importReason,
      ...(dnc ? [DNC_REASON] : []),
      ...(duplicate ? [DUPLICATE_REASON] : []),
      ...rest,
    ];

    const now = new Date();
    const leads: Prisma.LeadCreateManyInput[] = [];
    const tracking: Prisma.ImportRowCreateManyInput[] = [];
    const relinks: Prisma.Sql[] = [];
    const attachRelinks: Prisma.Sql[] = [];
    const toApprove: string[] = [];
    // One lead per person: a new row whose phone or email is already a lead's is tracked against that
    // lead (decided, so it neither hides nor closes it) and folded into it after the batch commits.
    const attach: { row: BuiltRow; trackingId: string; leadId: string; by: 'phone' | 'email' }[] = [];
    const conflicts: { leadId: string; others: string[] }[] = [];
    let dncCount = 0;
    let dupCount = 0;
    for (const b of fresh) {
      const p = b.lead!.normalized_phone;
      const e = b.lead!.normalized_email;
      // `contacts` holds leads already in the database only, so a repeat of a row this run is creating
      // still comes out as a flagged possible duplicate (assess) rather than attaching to an unsaved lead.
      const match = decideMatch(p, e, contacts);
      if (match.kind === 'match') {
        if (p) runPhones.add(p);
        if (e) runEmails.add(e);
        const existing = relink.get(b.key!);
        const trackingId = existing ?? randomUUID();
        attach.push({ row: b, trackingId, leadId: match.leadId, by: match.by });
        if (existing) {
          attachRelinks.push(Prisma.sql`(${existing}::uuid, ${match.leadId}::uuid, ${b.hash!}::varchar, ${b.rowNumber}::int)`);
        } else {
          tracking.push({
            id: trackingId,
            orgId,
            leadSourceId: sourceId,
            rowKey: b.key!,
            leadId: match.leadId,
            contentHash: b.hash!,
            rowNumber: b.rowNumber,
            reviewState: 'approved',
            reviewedAt: now,
          });
        }
        continue;
      }
      const { dnc, duplicate } = assess(b.lead!, null);
      if (dnc) dncCount += 1;
      if (duplicate) dupCount += 1;
      const leadId = randomUUID();
      if (match.kind === 'conflict') conflicts.push({ leadId, others: match.leadIds });
      leads.push({
        id: leadId,
        orgId,
        leadSourceId: sourceId,
        ...leadColumns(b.lead!, b.externalId ?? null),
        status: LeadStatus.new,
        temperature: LeadTemperature.cold,
        score: 0,
        automationPaused: true,
        needsReview: true,
        reviewReasons: reasons(dnc, duplicate, b.reviewReasons),
        dncStatus: dnc,
        consentStatus: defaultConsent,
        lastSubmissionAt: now,
      });
      const existing = relink.get(b.key!);
      const trackingId = existing ?? randomUUID();
      if (approve?.rule(b, { dnc, duplicate })) toApprove.push(trackingId);
      if (existing) {
        relinks.push(Prisma.sql`(${existing}::uuid, ${leadId}::uuid, ${b.hash!}::varchar, ${b.rowNumber}::int)`);
        continue;
      }
      tracking.push({ id: trackingId, orgId, leadSourceId: sourceId, rowKey: b.key!, leadId, contentHash: b.hash!, rowNumber: b.rowNumber });
    }

    const refreshValues: Prisma.Sql[] = [];
    const refreshRows: Prisma.Sql[] = [];
    for (const { row, tracked } of refresh) {
      if (!tracked.leadId) continue;
      const { dnc, duplicate } = assess(row.lead!, tracked.leadId);
      refreshValues.push(leadValuesRow(tracked.leadId, row.lead!, row.externalId ?? null, reasons(dnc, duplicate, row.reviewReasons), dnc));
      refreshRows.push(Prisma.sql`(${tracked.id}::uuid, ${row.hash!}::varchar, ${row.rowNumber}::int)`);
    }

    const statements: Prisma.PrismaPromise<unknown>[] = [];
    if (leads.length) statements.push(this.prisma.lead.createMany({ data: leads }));
    if (tracking.length) statements.push(this.prisma.importRow.createMany({ data: tracking }));
    if (relinks.length) {
      statements.push(this.prisma.$executeRaw`
        UPDATE import_rows AS r
           SET lead_id = v.lead_id, content_hash = v.hash, row_number = v.row_number,
               review_state = 'pending', reviewed_by = NULL, reviewed_at = NULL, updated_at = now()
          FROM (VALUES ${Prisma.join(relinks)}) AS v(id, lead_id, hash, row_number)
         WHERE r.id = v.id AND r.organization_id = ${orgId}::uuid AND r.lead_id IS NULL`);
    }
    if (attachRelinks.length) {
      statements.push(this.prisma.$executeRaw`
        UPDATE import_rows AS r
           SET lead_id = v.lead_id, content_hash = v.hash, row_number = v.row_number,
               review_state = 'approved', reviewed_by = NULL, reviewed_at = now(), updated_at = now()
          FROM (VALUES ${Prisma.join(attachRelinks)}) AS v(id, lead_id, hash, row_number)
         WHERE r.id = v.id AND r.organization_id = ${orgId}::uuid AND r.lead_id IS NULL`);
    }
    if (refreshValues.length) {
      statements.push(this.prisma.$executeRaw`
        UPDATE leads AS l
           SET first_name = v.first_name, last_name = v.last_name,
               email = v.email, normalized_email = v.normalized_email, email_valid = v.email_valid,
               phone = v.phone, normalized_phone = v.normalized_phone, phone_valid = v.phone_valid,
               timezone = COALESCE(v.timezone, l.timezone), location = v.location, min_budget = v.min_budget, max_budget = v.max_budget,
               bedrooms = v.bedrooms, motivation = v.motivation, custom_fields = v.custom_fields,
               external_lead_id = v.external_lead_id, review_reasons = v.review_reasons,
               needs_review = true, dnc_status = l.dnc_status OR v.dnc, updated_at = now()
          FROM (VALUES ${Prisma.join(refreshValues)}) AS v(${LEAD_VALUES_COLUMNS}),
               import_rows AS r
         WHERE l.id = v.id AND l.organization_id = ${orgId}::uuid
           AND r.lead_id = l.id AND r.organization_id = ${orgId}::uuid AND r.review_state = 'pending'`);
      statements.push(this.prisma.$executeRaw`
        UPDATE import_rows AS r
           SET content_hash = v.hash, row_number = v.row_number, updated_at = now()
          FROM (VALUES ${Prisma.join(refreshRows)}) AS v(id, hash, row_number)
         WHERE r.id = v.id AND r.organization_id = ${orgId}::uuid AND r.review_state = 'pending'`);
    }
    if (statements.length === 0) return;

    try {
      await this.prisma.$transaction(statements);
    } catch (error) {
      // Another request inserted one of these row keys first: re-read and redo the batch once.
      if (!retried && error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const again = await this.prisma.importRow.findMany({
          where: { orgId, leadSourceId: sourceId, rowKey: { in: batch.map((b) => b.key!) } },
          select: TRACKED_FIELDS,
        });
        for (const t of again) known.set(t.rowKey, t);
        return this.persistBatch(orgId, sourceId, defaultConsent, batch, known, runPhones, runEmails, stats, importReason, approve, true);
      }
      throw error;
    }
    stats.inserted += fresh.length - attach.length;
    stats.attached += attach.length;
    stats.relinked += relinks.length;
    stats.updated += refreshValues.length;
    stats.dncInherited += dncCount;
    stats.possibleDuplicates += dupCount;

    for (const c of conflicts) {
      await this.intake.openCandidates(this.prisma, orgId, c.leadId, c.others, ['Same phone or email as another lead']);
    }
    for (const a of attach) {
      try {
        await this.prisma.$transaction(async (tx) => {
          const l = a.row.lead!;
          await this.intake.lock(tx, orgId, l.normalized_phone, l.normalized_email);
          await this.intake.attach(tx, a.leadId, a.by, {
            orgId,
            leadSourceId: sourceId,
            channel: 'import',
            normalizedPhone: l.normalized_phone,
            normalizedEmail: l.normalized_email,
            values: {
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
            },
            customFields: l.custom_fields,
            submittedAt: now,
          });
        });
      } catch (error) {
        // The row is tracked against the lead either way; only the fill-in and history line are missing.
        this.logger.warn(`row ${a.trackingId}: could not attach to lead ${a.leadId}: ${(error as Error).message}`);
      }
    }

    if (toApprove.length > 0 && approve) {
      const result = await this.prisma.$transaction((tx) => approveImportRows(tx, this.audit, orgId, toApprove, approve.by, approve.outreach));
      stats.autoApproved += result.approved;
      stats.autoReleased += result.released;
      stats.autoHeld.push(...result.held);
    }
  }
}

/** Which of the candidates' phones and emails already belong to a lead, and whether that lead opted out. */
export async function contactFlags(prisma: PrismaService, orgId: string, candidates: BuiltRow[]) {
  const phones = [...new Set(candidates.map((b) => b.lead!.normalized_phone).filter((p): p is string => !!p))];
  const emails = [...new Set(candidates.map((b) => b.lead!.normalized_email).filter((e): e is string => !!e))];
  const known = { phones: new Map<string, boolean>(), emails: new Map<string, boolean>() };
  for (let i = 0; i < phones.length; i += CONTACT_CHUNK) {
    const found = await prisma.lead.findMany({
      where: { orgId, mergedIntoId: null, normalizedPhone: { in: phones.slice(i, i + CONTACT_CHUNK) } },
      select: { normalizedPhone: true, dncStatus: true },
    });
    for (const f of found) if (f.normalizedPhone) known.phones.set(f.normalizedPhone, (known.phones.get(f.normalizedPhone) ?? false) || f.dncStatus);
  }
  for (let i = 0; i < emails.length; i += CONTACT_CHUNK) {
    const found = await prisma.lead.findMany({
      where: { orgId, mergedIntoId: null, normalizedEmail: { in: emails.slice(i, i + CONTACT_CHUNK) } },
      select: { normalizedEmail: true, dncStatus: true },
    });
    for (const f of found) if (f.normalizedEmail) known.emails.set(f.normalizedEmail, (known.emails.get(f.normalizedEmail) ?? false) || f.dncStatus);
  }

  const suppressed = await suppressedPhones(prisma, orgId, phones);

  const inFile = { phones: new Set<string>(), emails: new Set<string>() };
  const reasons = new Map<number, string[]>();
  let possible = 0;
  let existing = 0;
  let optedOut = 0;
  for (const b of candidates) {
    const p = b.lead!.normalized_phone;
    const e = b.lead!.normalized_email;
    const dnc = Boolean((p && (known.phones.get(p) || suppressed.has(p))) || (e && known.emails.get(e)));
    // Already a lead: the import attaches the row to it (LeadIntakeService) instead of making another.
    const isLead = Boolean((p && known.phones.has(p)) || (e && known.emails.has(e)));
    const duplicate = !isLead && Boolean((p && inFile.phones.has(p)) || (e && inFile.emails.has(e)));
    if (p) inFile.phones.add(p);
    if (e) inFile.emails.add(e);
    if (dnc) optedOut += 1;
    if (isLead) existing += 1;
    if (duplicate) possible += 1;
    const why = [...(dnc ? [DNC_REASON] : []), ...(isLead ? [ALREADY_A_LEAD_NOTE] : []), ...(duplicate ? [DUPLICATE_REASON] : [])];
    if (why.length) reasons.set(b.rowNumber, why);
  }
  return { possible, existing, optedOut, reasons };
}

export function leadColumns(l: LeadFields, externalId: string | null) {
  return {
    firstName: l.first_name,
    lastName: l.last_name,
    email: l.email,
    normalizedEmail: l.normalized_email,
    emailValid: l.email_valid,
    phone: l.phone,
    normalizedPhone: l.normalized_phone,
    phoneValid: l.phone_valid,
    timezone: l.timezone,
    location: l.location,
    minBudget: l.min_budget,
    maxBudget: l.max_budget,
    bedrooms: l.bedrooms,
    motivation: l.motivation,
    customFields: l.custom_fields as Prisma.InputJsonValue,
    externalLeadId: externalId ? externalId.slice(0, 255) : null,
  };
}

function leadValuesRow(leadId: string, l: LeadFields, externalId: string | null, reviewReasons: string[], dnc: boolean): Prisma.Sql {
  return Prisma.sql`(${leadId}::uuid, ${l.first_name}::varchar, ${l.last_name}::varchar, ${l.email}::varchar,
    ${l.normalized_email}::varchar, ${l.email_valid}::boolean, ${l.phone}::varchar, ${l.normalized_phone}::varchar,
    ${l.phone_valid}::boolean, ${l.timezone}::varchar, ${l.location}::varchar, ${l.min_budget}::numeric, ${l.max_budget}::numeric,
    ${l.bedrooms}::int, ${l.motivation}::text, ${JSON.stringify(l.custom_fields)}::jsonb,
    ${externalId ? externalId.slice(0, 255) : null}::varchar, ${reviewReasons}::text[], ${dnc}::boolean)`;
}

/** The columns of a `leadValuesRow`, for the UPDATE ... FROM (VALUES ...) AS v(...) statement that consumes one. */
const LEAD_VALUES_COLUMNS = Prisma.raw(
  'id, first_name, last_name, email, normalized_email, email_valid, phone, normalized_phone, phone_valid, timezone, location, min_budget, max_budget, bedrooms, motivation, custom_fields, external_lead_id, review_reasons, dnc',
);
