import { Injectable, Logger } from '@nestjs/common';
import { LeadStatus, LeadTemperature, Prisma, type ConsentStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { suppressedPhones } from '@/lead/contact-suppression';
import { DUPLICATE_REASON } from '@/lead/duplicates/duplicate-reasons';
import { canonicalEmail, nationalNumber } from '@/lead/duplicates/identity';
import { DUPLICATE_REASON_PREFIX, type OverwritableField } from '@/lead/duplicates/merge-rules';
import { type ExactMatch, LeadIntakeService, decideMatch } from '@/lead/duplicates/lead-intake.service';
import { withSurvivors } from '@/lead/duplicates/merged-redirect';
import type { OutreachRequest } from '@/outreach/schedule';
import { approveImportRows } from './approval';
import type { BuiltRow, LeadFields, RowIssue } from './import-rows';
import type { MatchPlan } from './import-matches';

export const DNC_REASON = 'This contact previously opted out — imported as do-not-contact';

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
  /** Save without calling: approved leads stay paused, nobody released or queued. */
  saveOnly?: boolean;
}

export class RunStats {
  inserted = 0;
  unchanged = 0;
  updated = 0;
  dncInherited = 0;
  possibleDuplicates = 0;
  /** Rows whose phone or email was already a lead's: attached to that lead, no new lead made. */
  attached = 0;
  /** Of those, rows that repeated an earlier row of the same import: added to the lead that row made. */
  repeated = 0;
  /** Of those, leads whose phone nobody could dial (no country code) and that this file gave a dialable one. */
  phonesFixed = 0;
  /** Of those, leads where the file's values replaced theirs ("Update my leads from the file"). */
  leadsUpdated = 0;
  /** Chosen phone or email changes not made: that number or address is another lead's. */
  keptTaken = 0;
  autoApproved = 0;
  autoReleased = 0;
  autoSaved = 0;
  autoHeld: { rowId: string; leadId: string; reason: string }[] = [];
  relinked = 0;
  skipped: Partial<Record<RowIssue, number>> = {};
  errorSample: { row: number; code: RowIssue }[] = [];

  skip(row: number, code: RowIssue): void {
    this.skipped[code] = (this.skipped[code] ?? 0) + 1;
    if (this.errorSample.length < ERROR_SAMPLE_LIMIT) this.errorSample.push({ row, code });
  }
}

/**
 * What this import has done so far, across its batches: a later row with the same phone or email
 * joins the lead an earlier row made (or was added to), and one close to an earlier row is flagged.
 */
interface RunIndex {
  phones: Set<string>;
  emails: Set<string>;
  /** Newest first: leads this import made or added to, under the keys its rows brought. */
  leads: { id: string; normalizedPhone: string | null; normalizedEmail: string | null; dncStatus: boolean }[];
  /** Leads this import made. */
  created: Set<string>;
  inboxes: Set<string>;
  nationals: Set<string>;
}

const newRun = (): RunIndex => ({ phones: new Set(), emails: new Set(), leads: [], created: new Set(), inboxes: new Set(), nationals: new Set() });
const copyRun = (r: RunIndex): RunIndex => ({
  phones: new Set(r.phones),
  emails: new Set(r.emails),
  leads: [...r.leads],
  created: new Set(r.created),
  inboxes: new Set(r.inboxes),
  nationals: new Set(r.nationals),
});
/** Puts `run` back as `saved` was, in place: the caller's later batches share the same object. */
const restoreRun = (run: RunIndex, saved: RunIndex): void => {
  Object.assign(run, copyRun(saved));
};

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
    /** What the person chose for rows that are leads already. Null: fill blanks only. */
    plan: MatchPlan | null = null,
  ): Promise<void> {
    const tracked = await this.prisma.importRow.findMany({ where: { orgId, leadSourceId: sourceId }, select: TRACKED_FIELDS });
    const known = new Map(tracked.map((t) => [t.rowKey, t]));
    const run = newRun();
    for (let i = 0; i < rows.length; i += DB_BATCH) {
      await this.persistBatch(orgId, sourceId, defaultConsent, rows.slice(i, i + DB_BATCH), known, run, stats, importReason, approve, false, plan);
    }
  }

  private async persistBatch(
    orgId: string,
    sourceId: string,
    defaultConsent: ConsentStatus,
    batch: BuiltRow[],
    known: Map<string, Tracked>,
    run: RunIndex,
    stats: RunStats,
    importReason: string,
    approve: Approval | null,
    retried = false,
    plan: MatchPlan | null = null,
  ): Promise<void> {
    // A batch redone after a lost race must start from the run as it was, not from what the failed try added.
    const before = copyRun(run);
    const runPhones = run.phones;
    const runEmails = run.emails;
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
      // Close to a row this import already took: the same inbox written with dots or a +tag, or the
      // same number under another country code. Not the same key, so not joined: flagged for a person.
      const inbox = canonicalEmail(e);
      const national = nationalNumber(p);
      const near = Boolean((inbox && run.inboxes.has(inbox)) || (national && run.nationals.has(national)));
      const duplicate = others.length > 0 || near || Boolean((p && runPhones.has(p)) || (e && runEmails.has(e)));
      if (p) runPhones.add(p);
      if (e) runEmails.add(e);
      if (inbox) run.inboxes.add(inbox);
      if (national) run.nationals.add(national);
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
    const attach: { row: BuiltRow; trackingId: string; leadId: string; by: 'phone' | 'email'; overwrite: OverwritableField[] }[] = [];
    const conflicts: { leadId: string; others: string[] }[] = [];
    let dncCount = 0;
    let dupCount = 0;
    let repeatCount = 0;
    for (const b of fresh) {
      const p = b.lead!.normalized_phone;
      const e = b.lead!.normalized_email;
      // The leads this import made or added to come first: a row repeating an earlier row's phone or
      // email joins that row's lead (folded in after the batch commits, when the lead exists), whether
      // the earlier row was in this batch or an earlier one.
      let match = decideMatch(p, e, [...run.leads, ...contacts]);
      // "Add them as new leads": a row that is a lead already (one here before this import) is made a
      // second lead, flagged and paired with that lead in Duplicates. A row repeating an earlier row still joins it.
      if (plan?.addAsNew && match.kind === 'match' && !run.created.has(match.leadId)) match = { kind: 'conflict', leadIds: [match.leadId] };
      if (match.kind === 'match') {
        if (p) runPhones.add(p);
        if (e) runEmails.add(e);
        const inbox = canonicalEmail(e);
        const national = nationalNumber(p);
        if (inbox) run.inboxes.add(inbox);
        if (national) run.nationals.add(national);
        if (run.created.has(match.leadId)) repeatCount += 1;
        const target = run.leads.find((l) => l.id === match.leadId) ?? contacts.find((c) => c.id === match.leadId);
        run.leads.unshift({ id: match.leadId, normalizedPhone: p, normalizedEmail: e, dncStatus: Boolean(target?.dncStatus) });
        const existing = relink.get(b.key!);
        const trackingId = existing ?? randomUUID();
        // The file's values replace a lead's only on a lead that was here before this import, as chosen;
        // a row repeating an earlier row of the file only fills what that row left blank.
        const overwrite = run.created.has(match.leadId) ? [] : (plan?.overwrite ?? []);
        attach.push({ row: b, trackingId, leadId: match.leadId, by: match.by, overwrite });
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
      if (match.kind === 'conflict') conflicts.push({ leadId, others: [...new Set(match.leadIds)] });
      run.leads.unshift({ id: leadId, normalizedPhone: p, normalizedEmail: e, dncStatus: dnc });
      run.created.add(leadId);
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
        restoreRun(run, before);
        return this.persistBatch(orgId, sourceId, defaultConsent, batch, known, run, stats, importReason, approve, true, plan);
      }
      throw error;
    }
    stats.inserted += fresh.length - attach.length;
    stats.attached += attach.length;
    stats.repeated += repeatCount;
    stats.relinked += relinks.length;
    stats.updated += refreshValues.length;
    stats.dncInherited += dncCount;
    stats.possibleDuplicates += dupCount;

    for (const c of conflicts) {
      await this.intake.openCandidates(this.prisma, orgId, c.leadId, c.others, ['Same phone or email as another lead']);
    }
    for (const a of attach) {
      try {
        // Counted once the change is committed, not inside a transaction that could still roll back.
        const done = await this.prisma.$transaction(async (tx) => {
          const l = a.row.lead!;
          await this.intake.lock(tx, orgId, l.normalized_phone, l.normalized_email);
          return this.intake.attach(tx, a.leadId, a.by, {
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
            overwrite: a.overwrite,
          });
        });
        if (done.phoneFixed) stats.phonesFixed += 1;
        if (done.overwritten.length) stats.leadsUpdated += 1;
        if (done.kept.length) stats.keptTaken += 1;
      } catch (error) {
        // The row is tracked against the lead either way; only the fill-in and history line are missing.
        this.logger.warn(`row ${a.trackingId}: could not attach to lead ${a.leadId}: ${(error as Error).message}`);
      }
    }

    if (toApprove.length > 0 && approve) {
      const result = await this.prisma.$transaction((tx) => approveImportRows(tx, this.audit, orgId, toApprove, approve.by, approve.outreach, approve.saveOnly));
      stats.autoApproved += result.approved;
      stats.autoReleased += result.released;
      stats.autoSaved += result.saved ?? 0;
      stats.autoHeld.push(...result.held);
    }
  }
}

/** Reasons a preview row is a possible duplicate (all start with "Possible duplicate", like the one stored on the lead). */
export const SAME_INBOX_AS_ROW = (row: number) => `${DUPLICATE_REASON_PREFIX}: same email inbox as row ${row} (only dots or a +tag differ)`;
export const SAME_NUMBER_AS_ROW = (row: number) => `${DUPLICATE_REASON_PREFIX}: same number as row ${row}, with a different country code`;
export const SPLIT_CONTACT = `${DUPLICATE_REASON_PREFIX}: its phone belongs to one lead and its email to another`;

export interface ContactFlags {
  /** Rows that are possible duplicates (a split match, or close to an earlier row): imported as new leads, flagged. */
  possible: number;
  existing: number;
  repeats: number;
  optedOut: number;
  /** What is worth a look before approving, per row. Being a lead already, or repeating a row, is not in here. */
  reasons: Map<number, string[]>;
  /** Rows whose phone or email is a lead's: added to that lead, no new lead. */
  existingRows: Set<number>;
  /** Rows with the same phone or email as an earlier row of the file: added to that row's lead. Row -> earlier row. */
  sameAsRow: Map<number, number>;
  /** Row -> the lead it is added to, for rows in existingRows. */
  matchOf: Map<number, { leadId: string; by: 'phone' | 'email' }>;
  /** Row -> the leads its phone and its email belong to, when those are different leads (a split match). */
  conflictOf: Map<number, string[]>;
}

/**
 * What importing will do with each candidate row, worked out the way the import does it
 * (decideMatch, one lead per person) so the preview says what will happen:
 * - same phone or email as a lead: added to that lead (existingRows);
 * - same phone or email as an earlier row: added to the lead that row makes (sameAsRow);
 * - phone one lead's and email another's, or close to an earlier row (same inbox written with dots or
 *   a +tag, same number under another country code): a new lead, flagged as a possible duplicate;
 * - opted out before: flagged.
 */
export async function contactFlags(
  prisma: PrismaService,
  orgId: string,
  candidates: BuiltRow[],
  /** "Add them as new leads": a row that is already a lead is a new lead, flagged as a possible duplicate. */
  addAsNew = false,
): Promise<ContactFlags> {
  const phones = [...new Set(candidates.map((b) => b.lead!.normalized_phone).filter((p): p is string => !!p))];
  const emails = [...new Set(candidates.map((b) => b.lead!.normalized_email).filter((e): e is string => !!e))];
  const select = { id: true, normalizedPhone: true, normalizedEmail: true, dncStatus: true } as const;
  const found = new Map<string, { id: string; normalizedPhone: string | null; normalizedEmail: string | null; dncStatus: boolean; createdAt?: Date }>();
  for (let i = 0; i < phones.length; i += CONTACT_CHUNK) {
    const rows = await prisma.lead.findMany({
      where: { orgId, mergedIntoId: null, normalizedPhone: { in: phones.slice(i, i + CONTACT_CHUNK) } },
      select: { ...select, createdAt: true },
    });
    for (const r of rows) found.set(r.id, r);
  }
  for (let i = 0; i < emails.length; i += CONTACT_CHUNK) {
    const rows = await prisma.lead.findMany({
      where: { orgId, mergedIntoId: null, normalizedEmail: { in: emails.slice(i, i + CONTACT_CHUNK) } },
      select: { ...select, createdAt: true },
    });
    for (const r of rows) found.set(r.id, r);
  }
  // Newest first, as the import reads them: old duplicates sharing a key resolve to the newest.
  const known = [...found.values()].sort((a, b) => (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0));
  const suppressed = await suppressedPhones(prisma, orgId, phones);

  const out: ContactFlags = {
    possible: 0,
    existing: 0,
    repeats: 0,
    optedOut: 0,
    reasons: new Map(),
    existingRows: new Set(),
    sameAsRow: new Map(),
    matchOf: new Map(),
    conflictOf: new Map(),
  };
  const dncOf = new Map(known.map((l) => [l.id, l.dncStatus]));
  /** Leads this import makes or adds to, as it goes: "row:<n>" for a row's new lead, a lead id otherwise. */
  const run: { id: string; normalizedPhone: string | null; normalizedEmail: string | null }[] = [];
  const firstInbox = new Map<string, number>();
  const firstNational = new Map<string, number>();

  for (const b of candidates) {
    const p = b.lead!.normalized_phone;
    const e = b.lead!.normalized_email;
    const why: string[] = [];
    let dnc = Boolean(p && suppressed.has(p));
    const found = decideMatch(p, e, [...run, ...known]);
    const forced = addAsNew && found.kind === 'match' && !found.leadId.startsWith('row:');
    const match: ExactMatch = forced ? { kind: 'conflict', leadIds: [found.leadId] } : found;
    if (match.kind === 'match') {
      if (match.leadId.startsWith('row:')) {
        out.sameAsRow.set(b.rowNumber, Number(match.leadId.slice(4)));
        out.repeats += 1;
      } else {
        out.existingRows.add(b.rowNumber);
        out.matchOf.set(b.rowNumber, { leadId: match.leadId, by: match.by });
        out.existing += 1;
      }
      dnc ||= Boolean(dncOf.get(match.leadId));
      // Later rows with this row's other key find the same lead (the import fills it in).
      run.unshift({ id: match.leadId, normalizedPhone: p, normalizedEmail: e });
    } else {
      if (match.kind === 'conflict') {
        why.push(forced ? DUPLICATE_REASON : SPLIT_CONTACT);
        // Only leads already here: a split with a row of this file is settled by that row.
        const here = match.leadIds.filter((id) => !id.startsWith('row:'));
        if (here.length) out.conflictOf.set(b.rowNumber, [...new Set(here)]);
        dnc ||= match.leadIds.some((id) => dncOf.get(id));
      }
      const inbox = canonicalEmail(e);
      const national = nationalNumber(p);
      const inboxRow = inbox ? firstInbox.get(inbox) : undefined;
      const nationalRow = national ? firstNational.get(national) : undefined;
      if (inboxRow !== undefined) why.push(SAME_INBOX_AS_ROW(inboxRow));
      else if (nationalRow !== undefined) why.push(SAME_NUMBER_AS_ROW(nationalRow));
      if (why.length) out.possible += 1;
      const id = `row:${b.rowNumber}`;
      dncOf.set(id, dnc);
      run.unshift({ id, normalizedPhone: p, normalizedEmail: e });
    }
    const inbox = canonicalEmail(e);
    const national = nationalNumber(p);
    if (inbox && !firstInbox.has(inbox)) firstInbox.set(inbox, b.rowNumber);
    if (national && !firstNational.has(national)) firstNational.set(national, b.rowNumber);
    if (dnc) {
      out.optedOut += 1;
      why.unshift(DNC_REASON);
    }
    if (why.length) out.reasons.set(b.rowNumber, why);
  }
  return out;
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
