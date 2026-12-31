import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ConnectionMethod, ConsentStatus, IntegrationProvider, IntegrationStatus, LeadSourceProvider, type Prisma } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError, httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { searchWhere } from '@/common/pagination/paginate';
import type { IntegrationEnv } from '@/common/utils/interface';
import { leadZone } from '@/common/utils/lead-timezone';
import { consentPolicyOf, consentRequired, type ConsentPolicy } from '@/compliance/outbound-gate';
import { leadOrigin } from '@/compliance/consent-standing';
import { enqueueOutreach, fromSource, outreachRequest, type OutreachChoice } from '@/outreach/batches';
import { summaryOf, type OutreachSummary } from '@/outreach/schedule';
import { EngineService } from '@/telnyx/engine.service';
import { contactCountries, countryHeldReview, countryRefusal, numberCountry } from '@/telnyx/destinations';
import { NOT_CALLED_YET, NOT_CALLED_YET_SQL, OUTSIDE_CONSENT_REVIEW, RELEASABLE_LEAD, canReadAllLeads, visibleLeads } from './lead-scope';

/** Leads started in one go, at most: a bigger list is started in parts (a source, an agent or a search narrows it). */
export const MAX_START = 20_000;
/** Leads per transaction: one transaction per chunk keeps each short on a remote database. */
const CHUNK = 500;
const TX = { maxWait: 10_000, timeout: 30_000 };

/** Which leads: these ids, or every lead in Leads → Saved only that matches the list's filters. */
export interface StartSelection {
  leadIds?: string[];
  filter?: { search?: string; sourceId?: string; agentId?: string; unassigned?: boolean };
}

/** What starting would do, counted, before anyone confirms. */
export interface StartPreview {
  /** Of the selection, the leads still in Saved only. */
  selected: number;
  /** Would be called (queued on the batch, or released when scheduling is off). */
  ready: number;
  /** Not started, and why. `gone`: picked, but no longer waiting (started, scheduled or changed meanwhile). */
  skipped: { noPhone: number; agentTexting: number; gone: number };
  /** Their number is in a country the office does not contact: they move to Needs review, saying so. */
  heldForCountry: number;
  /**
   * For saying that plainly: the countries the office contacts, and the countries of the numbers held
   * back (ISO codes, most leads first, at most 5).
   */
  countries: { contacted: string[]; refused: string[] };
  /** Started, but held up later, said before confirming. */
  warnings: { consentNeeded: number; timezoneUnknown: number };
  /** A number to call from is connected. Without one, Start now is refused; a schedule is allowed. */
  phoneLine: boolean;
  /**
   * AI calls can go out: a number, and an AI assistant attached to talk to the lead. Without the
   * assistant, call steps wait (they would ring into silence) while texts go; said before starting.
   */
  aiCalls: boolean;
  /** Scheduling is switched on for this server (OUTREACH_SCHEDULING_ENABLED). */
  scheduling: boolean;
  max: number;
}

export interface StartResult {
  /** Queued on the outreach batch (scheduling on) or released at once (off). */
  started: number;
  skipped: StartPreview['skipped'];
  heldForCountry: number;
  outreach?: OutreachSummary;
}

interface Candidate {
  id: string;
  phone: string | null;
  normalizedPhone: string | null;
  takenOverById: string | null;
  consentStatus: ConsentStatus;
  timezone: string | null;
  leadSource: { provider: LeadSourceProvider; connectionMethod: ConnectionMethod } | null;
}

type Verdict = 'ready' | 'noPhone' | 'agentTexting' | 'country';

/**
 * Starting outreach for leads that were saved without calling (Leads → Saved only), many at
 * once or one from its page: now, or from a chosen time. Like an approved import, the leads go
 * through an outreach batch, paced by the office's call limits and kept inside each lead's calling
 * hours. A lead that cannot be called is left where it is, and the preview says so before anyone
 * confirms: no phone, an agent texting them, or a country the office does not contact (that one
 * moves to Needs review, as everywhere else).
 */
@Injectable()
export class LeadOutreachStartService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly engine: EngineService,
    private readonly config: ConfigService<IntegrationEnv, true>,
  ) {}

  async preview(auth: AuthContext, selection: StartSelection): Promise<StartPreview> {
    const orgId = auth.organizationId;
    const { leads, gone } = await this.resolve(auth, selection);
    const [settings, policy, phoneLine, aiCalls] = await Promise.all([
      this.contactCountries(orgId),
      this.consentPolicy(orgId),
      this.phoneLine(orgId),
      this.engine.canReachLeads(orgId, 'voice'),
    ]);
    const out: StartPreview = {
      selected: leads.length,
      ready: 0,
      skipped: { noPhone: 0, agentTexting: 0, gone },
      heldForCountry: 0,
      countries: { contacted: contactCountries(settings), refused: [] },
      warnings: { consentNeeded: 0, timezoneUnknown: 0 },
      phoneLine,
      aiCalls,
      scheduling: this.schedulingOn(),
      max: MAX_START,
    };
    const refused = new Map<string, number>();
    for (const lead of leads) {
      const verdict = this.verdict(lead, settings);
      if (verdict === 'country') {
        out.heldForCountry += 1;
        const country = numberCountry(lead.phone);
        if (country) refused.set(country, (refused.get(country) ?? 0) + 1);
      } else if (verdict !== 'ready') out.skipped[verdict] += 1;
      else {
        out.ready += 1;
        if (this.needsConsent(lead, policy)) out.warnings.consentNeeded += 1;
        const zone = leadZone(lead);
        if (zone.hasPhone && (zone.status === 'needs_review' || zone.status === 'unknown')) out.warnings.timezoneUnknown += 1;
      }
    }
    out.countries.refused = [...refused.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([code]) => code);
    return out;
  }

  async start(auth: AuthContext, selection: StartSelection, choice: OutreachChoice): Promise<StartResult> {
    const orgId = auth.organizationId;
    if (choice.mode === 'save') throw new AppError('VALIDATION_ERROR', 'These leads are already saved. Choose Start now or Schedule.');
    const enabled = this.schedulingOn();
    if (!enabled && choice.mode === 'scheduled') throw new AppError('VALIDATION_ERROR', 'Scheduling calls is not switched on for this server. Choose Start now.');
    // Released with no number to call from, they would sit as "starting" for ever.
    if (choice.mode === 'now' && !(await this.phoneLine(orgId))) {
      throw httpError(409, 'NO_PHONE_LINE', 'No phone number is connected to call from. Connect one in Call Assistant first, or schedule the start for later.');
    }
    const { leads, gone } = await this.resolve(auth, selection);
    if (leads.length === 0) throw httpError(409, 'NOTHING_TO_START', 'None of these leads is waiting to be called any more. Refresh the page.');
    const outreach = fromSource(await outreachRequest(this.prisma, enabled, orgId, { userId: auth.userId }, choice), { kind: 'saved', name: null });
    const countries = await this.contactCountries(orgId);
    const result: StartResult = { started: 0, skipped: { noPhone: 0, agentTexting: 0, gone }, heldForCountry: 0 };
    const ownOnly = canReadAllLeads(auth) ? null : auth.userId;

    for (let i = 0; i < leads.length; i += CHUNK) {
      const chunk = leads.slice(i, i + CHUNK).map((l) => l.id);
      const done = await this.prisma.$transaction(async (tx) => {
        // One start at a time per office: two people starting the same leads at once never queue them twice.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`outreach-start:${orgId}`}))`;
        // Checked again under the lock: a lead started, scheduled, edited or merged meanwhile is left alone.
        const fresh = await tx.$queryRaw<{ id: string; phone: string | null; normalized_phone: string | null; taken_over_by_id: string | null }[]>`
          SELECT l.id, l.phone, l.normalized_phone, l.taken_over_by_id FROM leads AS l
           WHERE l.organization_id = ${orgId}::uuid AND l.id = ANY(${chunk}::uuid[]) AND l.merged_into_id IS NULL
             AND (${ownOnly}::uuid IS NULL OR l.assigned_to_id = ${ownOnly}::uuid)
             AND ${NOT_CALLED_YET_SQL}
           ORDER BY l.created_at, l.id
           FOR UPDATE OF l`;
        const counts = { started: 0, noPhone: 0, agentTexting: 0, country: 0, gone: chunk.length - fresh.length };
        const ready: string[] = [];
        for (const row of fresh) {
          const verdict = this.verdict({ phone: row.phone, normalizedPhone: row.normalized_phone, takenOverById: row.taken_over_by_id }, countries);
          if (verdict === 'ready') ready.push(row.id);
          else if (verdict === 'country') {
            counts.country += 1;
            // Queued, it would only be held at its first step: it goes to Needs review, saying why, still paused.
            const refused = countryRefusal(row.phone!, countries)!;
            await tx.lead.update({ where: { id: row.id }, data: { needsReview: true, reviewReasons: [countryHeldReview(refused)] } });
          } else counts[verdict] += 1;
        }
        let started: string[] = ready;
        if (outreach) await enqueueOutreach(tx, this.audit, orgId, outreach, ready, fresh.length - ready.length);
        else if (ready.length) {
          started = (
            await tx.$queryRaw<{ id: string }[]>`
              UPDATE leads AS l SET automation_paused = false, updated_at = now()
               WHERE l.organization_id = ${orgId}::uuid AND l.id = ANY(${ready}::uuid[]) AND ${RELEASABLE_LEAD}
              RETURNING l.id`
          ).map((r) => r.id);
        }
        if (started.length) {
          const when = outreach?.mode === 'scheduled' ? `scheduled for ${outreach.startAt.toISOString()}` : 'started';
          await tx.leadEvent.createMany({
            data: started.map((leadId) => ({
              orgId,
              leadId,
              type: outreach?.mode === 'scheduled' ? 'outreach_scheduled' : 'outreach_started',
              source: 'user',
              actorType: 'user' as const,
              actorId: auth.userId,
              reason: `Outreach ${when} from Leads → Saved only`,
              payload: { outreachBatchId: outreach?.batchId ?? null } as Prisma.InputJsonValue,
            })),
          });
        }
        counts.started = started.length;
        return counts;
      }, TX);
      result.started += done.started;
      result.skipped.noPhone += done.noPhone;
      result.skipped.agentTexting += done.agentTexting;
      result.skipped.gone += done.gone;
      result.heldForCountry += done.country;
    }

    await this.audit.record({
      orgId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'lead.outreach_started',
      entityType: 'organization',
      entityId: orgId,
      payload: {
        mode: choice.mode,
        selected: leads.length,
        started: result.started,
        skipped: result.skipped,
        heldForCountry: result.heldForCountry,
        outreachBatchId: outreach?.batchId ?? null,
      } as Prisma.InputJsonValue,
    });
    const summary = summaryOf(outreach);
    return summary ? { ...result, outreach: summary } : result;
  }

  /** The selection as leads still in Saved only that this person may see, oldest first; `gone`: picked ids that are not. */
  private async resolve(auth: AuthContext, selection: StartSelection): Promise<{ leads: Candidate[]; gone: number }> {
    const ids = selection.leadIds ? [...new Set(selection.leadIds)] : null;
    if (!ids && !selection.filter) throw new AppError('VALIDATION_ERROR', 'Pick the leads to start.');
    if (ids && ids.length > MAX_START) throw this.tooMany();
    const f = selection.filter ?? {};
    const search = f.search?.trim();
    const where: Prisma.LeadWhereInput = {
      AND: [
        { ...visibleLeads(auth), ...OUTSIDE_CONSENT_REVIEW },
        NOT_CALLED_YET,
        ids
          ? { id: { in: ids } }
          : {
              ...(f.sourceId ? { leadSourceId: f.sourceId } : {}),
              ...(f.agentId ? { assignedToId: f.agentId } : {}),
              ...(f.unassigned ? { assignedToId: null } : {}),
              // The same fields and match as the Leads list's search box (leads.controller searchFields).
              ...(search
                ? (searchWhere(search, ['firstName', 'lastName', 'phone', 'email', 'location']) as Prisma.LeadWhereInput)
                : {}),
            },
      ],
    };
    const leads = await this.prisma.lead.findMany({
      where,
      select: { id: true, phone: true, normalizedPhone: true, takenOverById: true, consentStatus: true, timezone: true, leadSource: { select: { provider: true, connectionMethod: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: MAX_START + 1,
    });
    if (leads.length > MAX_START) throw this.tooMany();
    return { leads, gone: ids ? ids.length - leads.length : 0 };
  }

  private tooMany(): Error {
    return httpError(400, 'TOO_MANY_LEADS', `That is more than ${MAX_START.toLocaleString('en-US')} leads. Narrow the list (a source, an agent or a search) and start them in parts.`);
  }

  private verdict(lead: Pick<Candidate, 'phone' | 'normalizedPhone' | 'takenOverById'>, countries: string[] | null): Verdict {
    if (!lead.normalizedPhone || !lead.phone) return 'noPhone';
    if (lead.takenOverById) return 'agentTexting';
    if (countryRefusal(lead.phone, countries)) return 'country';
    return 'ready';
  }

  /** Under the office's consent rule, this lead is held back from a call or a text until consent is on record. */
  private needsConsent(lead: Candidate, policy: ConsentPolicy): boolean {
    if (lead.consentStatus === ConsentStatus.granted) return false;
    const origin = leadOrigin(lead.leadSource);
    return consentRequired(policy, 'voice', origin) || consentRequired(policy, 'sms', origin);
  }

  private schedulingOn(): boolean {
    return this.config.get('OUTREACH_SCHEDULING_ENABLED', { infer: true });
  }

  private async contactCountries(orgId: string): Promise<string[] | null> {
    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { contactCountries: true } });
    return settings?.contactCountries ?? null;
  }

  private async consentPolicy(orgId: string): Promise<ConsentPolicy> {
    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { outreachStrategy: true } });
    const strategy = settings?.outreachStrategy as { guardrails?: { consent?: unknown } } | null;
    return consentPolicyOf(strategy?.guardrails?.consent);
  }

  /** The same test the lead watcher makes (an active Telnyx account) and the engine's (a number to send from). */
  private async phoneLine(orgId: string): Promise<boolean> {
    const telnyx = await this.prisma.integration.count({ where: { orgId, provider: IntegrationProvider.telnyx, status: IntegrationStatus.active } });
    return telnyx > 0 && (await this.engine.canReachLeads(orgId));
  }
}
