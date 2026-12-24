import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConsentStatus, LeadStatus, LeadTemperature, Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DUPLICATE_REASON } from '@/lead/duplicates/duplicate-reasons';
import { isSuppressed } from '@/lead/contact-suppression';
import { normalizeEmail, normalizePhone } from '@/lead/duplicates/identity';
import { resolveBareNumbers } from '@/lead/duplicates/bare-numbers';
import { LeadIntakeService, type SubmissionChannel } from '@/lead/duplicates/lead-intake.service';
import { NO_PHONE_REASON, PHONE_UNPARSED_REASON } from '@/lead/review-reasons';
import type { ImportedRecord } from '../adapters/adapter.interface';
import { heldRecordKey, type ArrivalPolicy } from '../call-plan';
import type { SyncField, SyncValues } from './two-way';

const DNC_REASON = 'This phone or email is on the do-not-contact list from an earlier lead';
/** The lead's extra field for what an adapter warned about (a budget in pounds): noted, never a reason to hold. */
export const IMPORT_NOTE_FIELD = 'Import note';

/**
 * On a lead held for the owner (the first import of an app, or a list app whose later contacts wait):
 * the owner chooses when to call it, on the connection or in Needs review. call-plan.ts matches it.
 */
export const importReviewReason = (providerName: string) => `Imported from ${providerName} — awaiting owner approval`;

export type ImportOutcome = 'created' | 'attached' | 'unchanged' | 'skipped';

export interface KnownRecord {
  hash: string;
  leadId: string | null;
}

export interface ImportResult {
  outcome: ImportOutcome;
  leadId: string | null;
}

const recordKey = (objectType: string, externalId: string) => `${objectType}\u0000${externalId.slice(0, 255)}`;

/**
 * The lead columns for values an app sent (two-way sync), with the identity
 * columns derived from them. Shared by the import and primary sync's read-back.
 */
export async function syncedLeadUpdate(tx: Prisma.TransactionClient, orgId: string, apply: SyncValues, dnc: boolean): Promise<Prisma.LeadUncheckedUpdateInput> {
  const data: Prisma.LeadUncheckedUpdateInput = {};
  for (const [field, value] of Object.entries(apply) as [SyncField, string | number | null][]) {
    if (field === 'minBudget' || field === 'maxBudget') data[field] = value === null ? null : new Prisma.Decimal(value);
    else if (field === 'bedrooms') data.bedrooms = value === null ? null : Math.round(Number(value));
    else data[field] = value === null ? null : String(value);
  }
  if ('email' in apply) {
    const normalizedEmail = normalizeEmail(apply.email === null ? null : String(apply.email));
    data.normalizedEmail = normalizedEmail;
    data.emailValid = Boolean(normalizedEmail);
  }
  if ('phone' in apply) {
    const normalizedPhone = normalizePhone(apply.phone === null ? null : String(apply.phone));
    data.normalizedPhone = normalizedPhone;
    data.phoneValid = Boolean(normalizedPhone);
    // A number that opted out stays out, whichever lead it arrives on.
    if (!dnc && normalizedPhone && (await isSuppressed(tx, orgId, normalizedPhone))) {
      data.dncStatus = true;
      data.automationPaused = true;
    }
  }
  return data;
}

export interface ImportTarget {
  orgId: string;
  connectionId: string;
  leadSourceId: string | null;
  /** "Airtable · Buyers", for the lead's history. */
  sourceName: string;
  /** "Airtable", for the review reason. */
  providerName: string;
  channel: SubmissionChannel;
  /**
   * What happens to a new lead (call-plan.ts arrivalPolicy): `hold` waits for the owner; `call` joins
   * outreach at once; `save` goes to Leads without outreach. Either way a lead with something to
   * check first waits in Needs review.
   */
  policy: ArrivalPolicy;
  /** Old records the first import could not read (call-plan.ts heldRecords): held even when the policy is `call`. */
  held?: ReadonlySet<string>;
}

/** The fields whose change means "import this record again". Order-stable, so the hash is too. */
function contentHash(record: ImportedRecord): string {
  // `meta` is bookkeeping for write-back, not content: it must not make every record look changed.
  const { objectType: _o, externalId: _e, customFields, meta: _m, warnings: _w, ...values } = record;
  const sortedCustom = Object.fromEntries(Object.entries(customFields ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  const sortedValues = Object.fromEntries(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
  return createHash('sha256').update(JSON.stringify([sortedValues, sortedCustom])).digest('hex');
}

const cap = (v: string | null | undefined, max: number) => (v ? v.slice(0, max) : null);

/**
 * Turns records read from a provider into leads, idempotently:
 * - a record already imported with the same content is skipped (`unchanged`),
 *   so re-running a sync costs reads, not writes;
 * - a new or changed record goes through LeadIntakeService, so a person who is
 *   already a lead (same phone or email, from any source) is attached to that
 *   lead with blanks filled — never duplicated, never overwritten;
 * - a new lead follows the connection's policy (call-plan.ts): held for the
 *   owner, or released to outreach at once. Something to check first (no phone
 *   that can be dialed, do-not-contact, a possible duplicate) holds it in
 *   Needs review either way. A value the adapter warns about (a budget it
 *   could not read) is noted on the lead, not held: it is not needed to call.
 */
@Injectable()
export class LeadImporterService {
  private readonly logger = new Logger(LeadImporterService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly intake: LeadIntakeService,
  ) {}

  /** Existing record hashes for one page, in one query. */
  async knownHashes(connectionId: string, records: ImportedRecord[]): Promise<Map<string, KnownRecord>> {
    if (!records.length) return new Map();
    const rows = await this.prisma.integrationRecord.findMany({
      where: { connectionId, OR: records.map((r) => ({ objectType: r.objectType, externalId: r.externalId.slice(0, 255) })) },
      select: { objectType: true, externalId: true, contentHash: true, leadId: true },
    });
    return new Map(
      rows.map((r) => [recordKey(r.objectType, r.externalId), { hash: r.contentHash, leadId: r.leadId }]),
    );
  }

  async importRecord(target: ImportTarget, record: ImportedRecord, known: Map<string, KnownRecord>): Promise<ImportResult> {
    const hash = contentHash(record);
    const prior = known.get(recordKey(record.objectType, record.externalId));
    // Same content as last time: nothing to write (a contact-less record stays skipped).
    if (prior && prior.hash === hash) {
      return { outcome: prior.leadId ? 'unchanged' : 'skipped', leadId: prior.leadId };
    }

    let rawPhone = record.phone?.trim() || null;
    let normalizedPhone = normalizePhone(rawPhone);
    // No country code: when the same digits are already one lead's number, it is that number (the
    // match says which country), so this row joins that lead instead of standing apart. Else unchanged.
    if (rawPhone && !normalizedPhone) {
      const resolved = (await resolveBareNumbers(this.prisma, target.orgId, [rawPhone])).get(rawPhone);
      if (resolved) {
        rawPhone = resolved;
        normalizedPhone = resolved;
      }
    }
    const normalizedEmail = normalizeEmail(record.email);
    // Nobody to contact and nothing to match on: not a lead.
    if (!rawPhone && !normalizedEmail) {
      await this.remember(target, record, hash, prior?.leadId ?? null);
      return { outcome: 'skipped', leadId: null };
    }

    const dnc =
      (await this.prisma.lead.count({
        where: {
          orgId: target.orgId,
          dncStatus: true,
          OR: [...(normalizedPhone ? [{ normalizedPhone }] : []), ...(normalizedEmail ? [{ normalizedEmail }] : [])],
        },
      })) > 0;

    // A record the first import could not read is old, whatever the policy says now.
    const policy: ArrivalPolicy = target.held?.has(heldRecordKey(record.objectType, record.externalId)) ? 'hold' : target.policy;
    const now = new Date();
    const values = {
      firstName: cap(record.firstName, 100),
      lastName: cap(record.lastName, 100),
      email: cap(record.email?.trim(), 255),
      phone: cap(rawPhone, 50),
      location: cap(record.location, 255),
      timeline: cap(record.timeline, 100),
      motivation: record.motivation ?? null,
      minBudget: record.minBudget ?? null,
      maxBudget: record.maxBudget ?? null,
      bedrooms: record.bedrooms ?? null,
    };

    const submission = {
      orgId: target.orgId,
      leadSourceId: target.leadSourceId,
      sourceName: target.sourceName,
      channel: target.channel,
      normalizedPhone,
      normalizedEmail,
      values,
      customFields: record.customFields,
      submittedAt: now,
      actor: { type: 'system' as const },
    };

    // The same row or record as before, now with a number that can be dialled where the old one
    // could not (the sheet fixed: "+1" added). It is that lead's phone, fixed: never a second lead,
    // even with no email to match on. Not when another lead already has the number (it is theirs).
    if (prior?.leadId && normalizedPhone && rawPhone) {
      const [linked, taken] = await Promise.all([
        this.prisma.lead.findFirst({
          where: { id: prior.leadId, orgId: target.orgId, mergedIntoId: null, normalizedPhone: null, NOT: { phone: null } },
          select: { id: true },
        }),
        this.prisma.lead.count({ where: { orgId: target.orgId, normalizedPhone, mergedIntoId: null } }),
      ]);
      if (linked && taken === 0) {
        await this.prisma.$transaction(
          async (tx) => {
            await this.intake.lock(tx, target.orgId, normalizedPhone, normalizedEmail);
            // A connection that calls new contacts calls this one too, now that it can be called.
            await this.intake.attach(tx, linked.id, 'record', { ...submission, releaseHeld: policy === 'call' });
          },
          { timeout: 20_000 },
        );
        await this.remember(target, record, hash, linked.id);
        return { outcome: 'attached', leadId: linked.id };
      }
    }

    const result = await this.intake.intake(
      {
        orgId: target.orgId,
        leadSourceId: target.leadSourceId,
        sourceName: target.sourceName,
        channel: target.channel,
        normalizedPhone,
        normalizedEmail,
        values,
        customFields: record.customFields,
        submittedAt: now,
        actor: { type: 'system' },
        // Only a record never seen before is a new arrival: an edit to an old one releases nothing.
        releaseHeld: policy === 'call' && !prior,
      },
      async (tx, conflictWith) => {
        const reasons = [
          ...(policy === 'hold' ? [importReviewReason(target.providerName)] : []),
          ...(!rawPhone ? [NO_PHONE_REASON] : []),
          ...(rawPhone && !normalizedPhone ? [PHONE_UNPARSED_REASON] : []),
          ...(dnc ? [DNC_REASON] : []),
          ...(conflictWith.length ? [DUPLICATE_REASON] : []),
        ];
        const note = record.warnings?.length ? { [IMPORT_NOTE_FIELD]: record.warnings.join('; ').slice(0, 1000) } : {};
        const created = await tx.lead.create({
          data: {
            orgId: target.orgId,
            leadSourceId: target.leadSourceId,
            externalLeadId: cap(record.externalId, 255),
            ...values,
            minBudget: values.minBudget === null ? null : new Prisma.Decimal(values.minBudget),
            maxBudget: values.maxBudget === null ? null : new Prisma.Decimal(values.maxBudget),
            normalizedEmail,
            emailValid: Boolean(normalizedEmail),
            normalizedPhone,
            phoneValid: Boolean(normalizedPhone),
            status: LeadStatus.new,
            temperature: LeadTemperature.cold,
            score: 0,
            customFields: { ...(record.customFields ?? {}), ...note } as Prisma.InputJsonValue,
            consentStatus: ConsentStatus.pending,
            dncStatus: dnc,
            // Released (policy `call`, nothing to check): the lead watcher starts its outreach on its next tick.
            // Saved (policy `save`): paused on purpose, in Leads → Saved only until someone starts it.
            automationPaused: reasons.length > 0 || policy === 'save',
            needsReview: reasons.length > 0,
            reviewReasons: reasons,
            lastSubmissionAt: now,
          },
          select: { id: true },
        });
        return created.id;
      },
    );

    await this.remember(target, record, hash, result.leadId);
    return { outcome: result.matchedBy ? 'attached' : 'created', leadId: result.leadId };
  }

  private async remember(
    target: ImportTarget,
    record: ImportedRecord,
    hash: string,
    leadId: string | null,
  ): Promise<void> {
    const now = new Date();
    await this.prisma.integrationRecord.upsert({
      where: {
        connectionId_objectType_externalId: {
          connectionId: target.connectionId,
          objectType: record.objectType,
          externalId: record.externalId.slice(0, 255),
        },
      },
      create: {
        orgId: target.orgId,
        connectionId: target.connectionId,
        objectType: record.objectType,
        externalId: record.externalId.slice(0, 255),
        leadId,
        contentHash: hash,
      },
      update: { contentHash: hash, lastSeenAt: now, ...(leadId ? { leadId } : {}) },
      select: { id: true },
    });
  }
}
