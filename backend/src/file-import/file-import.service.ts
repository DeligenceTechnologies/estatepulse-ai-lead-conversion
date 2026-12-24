import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectionMethod, ConsentStatus, LeadSourceProvider, Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import { AppError, httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { FileImportEnv } from '@/common/utils/interface';
import { EventsBus } from '@/events/events.bus';
import { fromSource, outreachRequest, savesOnly, type OutreachChoice } from '@/outreach/batches';
import { summaryOf } from '@/outreach/schedule';
import type { ApprovalResult } from './approval';
import { ImportEngineService, RunStats, contactFlags, type Approval } from './import-engine.service';
import { ImportReviewService, type ReviewIdentity } from './import-review.service';
import {
  FILE_IMPORT_REVIEW_REASON,
  MAX_DATA_ROWS,
  analyzeHeaders,
  buildRow,
  expandMapping,
  suggestColumns,
  validateMapping,
  type BuiltRow,
  type ColumnMapping,
  type Identity,
  type RowIssue,
} from './import-rows';
import { FileParseError, detectKind, parseFile, type FileKind, type ParsedFile } from './file-parsers';
import { resolveBareNumbers } from '@/lead/duplicates/bare-numbers';
import { DuplicateScannerService } from '@/lead/duplicates/duplicate-scanner.service';
import { type MatchPlanInput, findMatches, resolveMatchPlan } from './import-matches';

export interface UploadedFileLike {
  originalname: string;
  size: number;
  buffer: Buffer;
}

export type ImportKind = 'file_upload';

/** Recorded when a file's rows are in: it marks the upload done, so a retried commit imports nothing twice. */
const COMPLETED = 'file_import.completed';

const ERROR_SAMPLE_LIMIT = 100;
const REJECT_BATCH = 500;

interface Analysis {
  kind: FileKind;
  sheets: string[];
  sheet: string | null;
  headers: ReturnType<typeof analyzeHeaders>;
  columns: ColumnMapping[];
  problems: { path: string; message: string }[];
  dataRows: number;
  blank: number;
  candidates: BuiltRow[];
  rows: { built: BuiltRow; issue: RowIssue | null }[];
  skipped: Partial<Record<RowIssue, number>>;
  errorSample: { row: number; code: RowIssue }[];
}

/**
 * CSV and Excel uploads. Each upload is its own lead source; its rows are
 * tracked, checked for duplicates and do-not-contact, and held in Import
 * Review. The client's token makes a retried commit a no-op.
 */
@Injectable()
export class FileImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly importer: ImportEngineService,
    private readonly reviews: ImportReviewService,
    private readonly events: EventsBus,
    private readonly audit: AuditService,
    private readonly config: ConfigService<FileImportEnv, true>,
    private readonly scanner: DuplicateScannerService,
  ) {}

  get maxBytes(): number {
    return this.config.get('FILE_IMPORT_MAX_BYTES', { infer: true });
  }

  limits() {
    return { maxBytes: this.maxBytes, maxRows: MAX_DATA_ROWS, accept: ['.csv', '.xlsx'] };
  }

  async preview(orgId: string, file: UploadedFileLike | undefined, columns: ColumnMapping[] | null, sheet: string | null) {
    const a = await this.analyze(orgId, file, columns, sheet);
    const dup = await contactFlags(this.prisma, orgId, a.candidates);
    // Who each row already is, or may be, with what importing would change: "Matches with your leads".
    const matches = await findMatches(this.prisma, orgId, a.candidates, dup);
    return {
      file: { name: file!.originalname, size: file!.size, kind: a.kind, rows: a.dataRows, sheets: a.sheets, sheet: a.sheet },
      headers: a.headers.map((h) => ({ fieldKey: h.fieldKey, label: h.label, column: columnLetter(h.index), duplicate: h.duplicate, samples: [] as string[] })),
      mapping: { columns: a.columns, problems: a.problems },
      counts: {
        total: a.dataRows,
        blank: a.blank,
        importable: a.candidates.length,
        withWarnings: a.candidates.filter((b) => b.reviewReasons.length > 0).length,
        errors: Object.values(a.skipped).reduce((n, x) => n + (x ?? 0), 0),
        skipped: a.skipped,
        possibleDuplicates: dup.possible,
        /** Rows whose phone or email is already a lead's: added to that lead, not imported as new ones. */
        alreadyLeads: dup.existing,
        /** Rows with the same phone or email as an earlier row: added to the lead that row makes. */
        repeats: dup.repeats,
        optedOut: dup.optedOut,
      },
      errorSample: a.errorSample,
      rows: a.rows.map(({ built, issue }) => ({
        rowNumber: built.rowNumber,
        issue,
        /** Its phone or email is already a lead's: importing adds to that lead (blanks filled) instead of making a new one. */
        alreadyLead: dup.existingRows.has(built.rowNumber),
        /** The earlier row of this file with the same phone or email: this row is added to the lead that row makes. */
        sameAsRow: dup.sameAsRow.get(built.rowNumber) ?? null,
        /** The lead it is already, and what importing would change on it (fill, fix, or a value to choose). */
        match: matches.existing.get(built.rowNumber) ?? null,
        /** Leads it may already be: importing makes it new unless the person merges it into one of these. */
        possibleMatches: matches.possible.get(built.rowNumber) ?? [],
        lead: built.lead
          ? {
              first_name: built.lead.first_name,
              last_name: built.lead.last_name,
              phone: built.lead.phone,
              normalized_phone: built.lead.normalized_phone,
              email: built.lead.email,
              email_valid: built.lead.email_valid,
              location: built.lead.location,
              min_budget: built.lead.min_budget,
              max_budget: built.lead.max_budget,
              bedrooms: built.lead.bedrooms,
            }
          : null,
        reviewReasons: [...(dup.reasons.get(built.rowNumber) ?? []), ...built.reviewReasons],
      })),
    };
  }

  async commit(
    who: ReviewIdentity,
    file: UploadedFileLike | undefined,
    columns: ColumnMapping[],
    clientToken: string,
    sheet: string | null,
    /** The ticked rows, approved as they land. Null: none sent (with onlyClean, every clean row is approved). */
    approveRows: number[] | null,
    onlyClean = false,
    choice?: OutreachChoice,
    /** "Matches with your leads": which file values replace a lead's, and possible duplicates merged. */
    matchInput: MatchPlanInput | null = null,
  ) {
    const orgId = who.organizationId;
    const a = await this.analyze(orgId, file, columns, sheet);
    if (a.problems.length > 0) throw new AppError('VALIDATION_ERROR', 'The column mapping does not fit this file', a.problems);
    if (a.candidates.length === 0) {
      throw httpError(400, 'NO_IMPORTABLE_ROWS', 'No row in this file has a name and a usable phone or email, so there is nothing to import.');
    }

    let toImport = a.candidates;
    let flaggedLeftOut = 0;
    const flags = matchInput || onlyClean ? await contactFlags(this.prisma, orgId, a.candidates) : null;
    const plan = matchInput && flags ? await resolveMatchPlan(this.prisma, orgId, a.candidates, flags, matchInput) : null;
    if (onlyClean) {
      const dup = flags!;
      // A row that is already a lead is not a problem (it only adds to that lead), so it is not in `reasons`.
      // A row repeating an earlier one goes where that row goes: left out with it, so it never becomes a lead of its own.
      const kept = new Set<number>();
      for (const b of a.candidates) {
        const earlier = dup.sameAsRow.get(b.rowNumber);
        // A possible duplicate the owner merged into a lead is settled: its duplicate flag no longer holds it back.
        const settled = Boolean(plan?.mergeInto(b.rowNumber));
        const clean = b.reviewReasons.length === 0 && (settled || (dup.reasons.get(b.rowNumber) ?? []).length === 0);
        if (clean && (earlier === undefined || kept.has(earlier))) kept.add(b.rowNumber);
      }
      toImport = a.candidates.filter((b) => kept.has(b.rowNumber));
      flaggedLeftOut = a.candidates.length - toImport.length;
      if (toImport.length === 0) throw httpError(400, 'NO_CLEAN_ROWS', 'Every importable row in this file is flagged, so there is nothing to import this way.');
    }
    const ticked = new Set(approveRows ?? []);
    const by = { userId: who.userId };
    // The owner's ticks decide what is approved, also for "only the ready": a row they unticked is never
    // approved (it waits in Import Review). Only a client that sends no ticks gets every clean row approved.
    const approveAll = onlyClean && approveRows === null;
    // Only rows approved on import launch; with none, there is no schedule to check.
    const approving = approveAll || toImport.some((b) => ticked.has(b.rowNumber));
    // Save without calling: the approved rows go to Leads and nobody is called, so there is no launch to check.
    const saveOnly = savesOnly(choice);
    const outreach = fromSource(
      approving && !saveOnly ? await outreachRequest(this.prisma, this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true }), orgId, by, choice) : undefined,
      { kind: 'file', name: a.sheets.length > 1 ? `${file!.originalname} › ${a.sheet}` : file!.originalname },
    );
    const approvalRule: Approval = { by, rule: approveAll ? () => true : (b) => ticked.has(b.rowNumber), outreach, saveOnly };

    const code = `upload-${clientToken}`.slice(0, 50);
    const select = { id: true } as const;
    let source = await this.prisma.leadSource.findFirst({ where: { orgId, code }, select });
    if (!source) {
      const name = a.sheets.length > 1 ? `${file!.originalname} › ${a.sheet}` : file!.originalname;
      try {
        source = await this.prisma.leadSource.create({
          data: {
            orgId,
            name: name.slice(0, 100),
            code,
            provider: LeadSourceProvider.FILE_UPLOAD,
            connectionMethod: ConnectionMethod.UPLOAD,
          },
          select,
        });
      } catch (error) {
        // The same upload sent twice at once: the other request made the source.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')) throw error;
        source = await this.prisma.leadSource.findFirst({ where: { orgId, code }, select });
      }
      if (!source) throw httpError(500, 'INTERNAL', 'The import could not be recorded. It is safe to try again.');
    }
    const done = await this.prisma.auditLog.count({ where: { orgId, action: COMPLETED, entityType: 'lead_source', entityId: source.id } });

    let approval: ApprovalResult | null = null;
    if (done === 0) {
      const stats = new RunStats();
      await this.importer.importRows(orgId, source.id, ConsentStatus.pending, toImport, stats, FILE_IMPORT_REVIEW_REASON, approvalRule, plan);
      approval = {
        approved: stats.autoApproved,
        released: stats.autoReleased,
        ...(saveOnly ? { saved: stats.autoSaved } : {}),
        held: stats.autoHeld as ApprovalResult['held'],
        skipped: [],
        ...(outreach?.batchId ? { outreach: summaryOf(outreach) } : {}),
      };
      await this.audit.record({
        orgId,
        actorType: 'user',
        actorId: who.userId,
        action: COMPLETED,
        entityType: 'lead_source',
        entityId: source.id,
        payload: {
          fileName: file!.originalname.slice(0, 255),
          fileSize: file!.size,
          kind: a.kind,
          sheet: a.sheet,
          rows: {
            total: a.dataRows,
            blank: a.blank,
            imported: stats.inserted,
            withWarnings: toImport.filter((b) => b.reviewReasons.length > 0).length,
            flaggedLeftOut,
            approved: stats.autoApproved,
            skipped: a.skipped,
            possibleDuplicates: stats.possibleDuplicates,
            attached: stats.attached,
            repeated: stats.repeated,
            phonesFixed: stats.phonesFixed,
            leadsUpdated: stats.leadsUpdated,
            mergedByChoice: stats.mergedByChoice,
            keptTaken: stats.keptTaken,
            dncInherited: stats.dncInherited,
          },
          errorSample: a.errorSample,
        } as Prisma.InputJsonValue,
      });
      if (stats.inserted > 0) {
        this.events.publish({ organizationId: orgId, type: 'lead.created', leadSourceId: source.id });
        // New leads may be the same person as a lead already here (same inbox, other country code):
        // look now, so the Duplicates page agrees with the warnings instead of waiting for the night.
        this.scanner.scanOrgSoon(orgId);
      }
    }

    const batch = (await this.history(orgId, source.id))[0];
    if (!batch) throw httpError(500, 'INTERNAL', 'The import finished but could not be read back.');
    return { ...batch, approval };
  }

  /** Rejects whatever is still pending review; approved leads stay. */
  async remove(who: ReviewIdentity, batchId: string) {
    const orgId = who.organizationId;
    const source = await this.prisma.leadSource.findFirst({
      where: { id: batchId, orgId, provider: LeadSourceProvider.FILE_UPLOAD, archivedAt: null },
      select: { id: true },
    });
    if (!source) throw httpError(404, 'IMPORT_NOT_FOUND', 'No such file import.');
    const pending = await this.prisma.importRow.findMany({
      where: { orgId, leadSourceId: batchId, reviewState: 'pending' },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    let rejected = 0;
    for (let i = 0; i < pending.length; i += REJECT_BATCH) {
      rejected += (await this.reviews.reject(who, pending.slice(i, i + REJECT_BATCH).map((p) => p.id))).rejected;
    }
    await this.prisma.leadSource.updateMany({
      where: { id: batchId, orgId },
      data: { archivedAt: new Date(), isActive: false },
    });
    const approvedKept = await this.prisma.importRow.count({ where: { orgId, leadSourceId: batchId, reviewState: 'approved' } });
    await this.audit.record({
      orgId,
      actorType: 'user',
      actorId: who.userId,
      action: 'file_import.removed',
      entityType: 'lead_source',
      entityId: batchId,
      payload: { rejected, approvedKept },
    });
    return { removed: true as const, rejected, approvedKept };
  }

  async history(orgId: string, onlyId?: string) {
    const sources = await this.prisma.leadSource.findMany({
      where: {
        orgId,
        ...(onlyId ? { id: onlyId } : {}),
        provider: LeadSourceProvider.FILE_UPLOAD,
        archivedAt: null,
      },
      select: { id: true, name: true, createdAt: true },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
    if (sources.length === 0) return [];
    const ids = sources.map((s) => s.id);
    const [counts, audits] = await Promise.all([
      this.prisma.importRow.groupBy({
        by: ['leadSourceId', 'reviewState'],
        where: { orgId, leadSourceId: { in: ids }, leadId: { not: null } },
        _count: { _all: true },
      }),
      this.prisma.auditLog.findMany({
        where: { orgId, action: COMPLETED, entityType: 'lead_source', entityId: { in: ids } },
        orderBy: { createdAt: 'desc' },
        select: { entityId: true, actorId: true, payload: true, createdAt: true },
      }),
    ]);
    const actorIds = [...new Set(audits.map((a) => a.actorId).filter((x): x is string => !!x))];
    const users = actorIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: actorIds }, orgId }, select: { id: true, firstName: true, lastName: true, email: true } })
      : [];
    const userById = new Map(users.map((u) => [u.id, u]));
    const auditOf = new Map<string, (typeof audits)[number]>();
    for (const a of audits) if (a.entityId && !auditOf.has(a.entityId)) auditOf.set(a.entityId, a);
    const review = new Map<string, { pending: number; approved: number; rejected: number }>();
    for (const c of counts) {
      const r = review.get(c.leadSourceId) ?? { pending: 0, approved: 0, rejected: 0 };
      r[c.reviewState] = c._count._all;
      review.set(c.leadSourceId, r);
    }

    return sources.map((s) => {
      const audit = auditOf.get(s.id);
      const payload = (audit?.payload ?? null) as {
        fileSize?: number;
        kind?: string;
        sheet?: string | null;
        rows?: Record<string, unknown>;
        errorSample?: unknown;
      } | null;
      const by = audit?.actorId ? userById.get(audit.actorId) : undefined;
      return {
        id: s.id,
        kind: 'file_upload' as ImportKind,
        name: s.name,
        status: audit ? 'COMPLETED' : 'IMPORTING',
        createdAt: s.createdAt,
        completedAt: audit?.createdAt ?? null,
        importedBy: by ? { id: by.id, name: [by.firstName, by.lastName].filter(Boolean).join(' ') || by.email } : null,
        file: payload ? { size: payload.fileSize ?? null, kind: payload.kind ?? null, sheet: payload.sheet ?? null } : null,
        rows: payload?.rows ?? null,
        errorSample: payload?.errorSample ?? [],
        review: review.get(s.id) ?? { pending: 0, approved: 0, rejected: 0 },
      };
    });
  }

  private async analyze(orgId: string, file: UploadedFileLike | undefined, columns: ColumnMapping[] | null, sheet: string | null): Promise<Analysis> {
    if (!file?.buffer) throw httpError(400, 'NO_FILE', 'Choose a CSV or Excel file to upload.');
    if (file.size > this.maxBytes) {
      throw httpError(400, 'FILE_TOO_LARGE', `The file is larger than ${Math.round(this.maxBytes / 1_048_576)} MB. Split it and upload the parts.`);
    }
    let kind: FileKind;
    let parsed: ParsedFile;
    try {
      kind = detectKind(file.originalname, file.buffer);
      parsed = await parseFile(kind, file.buffer, sheet);
    } catch (error) {
      if (error instanceof FileParseError) throw httpError(400, error.code, error.message);
      throw error;
    }

    const { grid } = parsed;
    const headers = analyzeHeaders(grid[0]);
    if (!headers.some((h) => h.fieldKey)) throw httpError(400, 'NO_HEADER_ROW', 'The first row must hold the column headings.');
    const data = grid.slice(1);
    if (data.filter((r) => r.some((c) => c)).length > MAX_DATA_ROWS) {
      throw httpError(400, 'FILE_TOO_MANY_ROWS', `This file has more than ${MAX_DATA_ROWS.toLocaleString('en-US')} rows. Split it and upload the parts.`);
    }

    const mapping = columns ?? suggestColumns(headers, data.slice(0, 20));
    const identity: Identity = { mode: 'fallback' };
    const problems = validateMapping(mapping, identity, headers);
    const usable = mapping.filter((c) => headers.some((h) => h.fieldKey === c.fieldKey && !h.duplicate));
    const ctx = {
      headerIndex: new Map(headers.filter((h) => h.fieldKey).map((h) => [h.fieldKey, h.index])),
      labels: new Map(headers.filter((h) => h.fieldKey).map((h) => [h.fieldKey, h.label])),
      mappings: expandMapping(usable),
      identity,
    };

    const read = (phones?: ReadonlyMap<string, string>) => {
      const seen = new Set<string>();
      const rows: Analysis['rows'] = [];
      const candidates: BuiltRow[] = [];
      const skipped: Partial<Record<RowIssue, number>> = {};
      const errorSample: { row: number; code: RowIssue }[] = [];
      let blank = 0;
      const skip = (built: BuiltRow, code: RowIssue) => {
        skipped[code] = (skipped[code] ?? 0) + 1;
        if (errorSample.length < ERROR_SAMPLE_LIMIT) errorSample.push({ row: built.rowNumber, code });
        rows.push({ built, issue: code });
      };
      data.forEach((cells, i) => {
        const built = buildRow(cells, i + 2, { ...ctx, phones });
        if (built.blank) {
          blank += 1;
          return;
        }
        if (built.issue) return skip(built, built.issue);
        if (seen.has(built.key!)) return skip(built, 'DUPLICATE_IN_FILE');
        seen.add(built.key!);
        candidates.push(built);
        rows.push({ built, issue: null });
      });
      return { rows, candidates, skipped, errorSample, blank };
    };

    let out = read();
    // Numbers with no country code: one that matches a number elsewhere in this file, or a lead's, is
    // that number (the match says which country). Read again with those; the rest stay as they are.
    const bare = out.rows.map((r) => r.built.bareNumber).filter((b): b is string => Boolean(b));
    if (bare.length) {
      const known = out.candidates.map((b) => b.lead!.normalized_phone).filter((p): p is string => Boolean(p));
      const phones = await resolveBareNumbers(this.prisma, orgId, bare, known);
      if (phones.size) out = read(phones);
    }

    return { kind, sheets: parsed.sheets, sheet: parsed.sheet, headers, columns: mapping, problems, dataRows: data.length, ...out };
  }
}

function columnLetter(index: number): string {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}
