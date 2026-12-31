import { BadRequestException, Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { AssignmentType, LeadStatus, LeadTemperature, Prisma, type OutreachBatchStatus, type OutreachItemState } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { paginate } from '@/common/pagination/paginate';
import type { ListQuery } from '@/common/pagination/pagination.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { leadZone } from '@/common/utils/lead-timezone';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AssignLeadDto } from './dto/assign-lead.dto';
import { CreateLeadDto } from './dto/create-lead.dto';
import { SetLeadTimezoneDto } from './dto/set-lead-timezone.dto';
import { RecordConsentDto } from './dto/record-consent.dto';
import { ApproveReviewsDto } from './dto/consent-review.dto';
import { StartOutreachDto, StartOutreachSelectionDto } from './dto/start-outreach.dto';
import { LeadOutreachStartService } from './lead-outreach-start.service';
import { CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_REVIEW_REASON } from './consent';
import { originOf, recordConsent, smsConsentFor, CONSENT_LEAD_FIELDS } from './consent-records';
import { consentPolicyOf } from '@/compliance/outbound-gate';
import { UpdateLeadDto } from './dto/update-lead.dto';
import { LeadAssignmentService } from './lead-assignment.service';
import { LeadEditService } from './lead-edit.service';
import { LeadReviewService } from './lead-review.service';
import { LeadTimezoneService } from './lead-timezone.service';
import { NOT_CALLED_YET, OUTSIDE_CONSENT_REVIEW, UP_NEXT, canReadAllLeads, fullName, visibleLeads } from './lead-scope';
import { IN_STRATEGY_STATUSES } from './lead-status';
import { type AttachedConsent, ManualLeadService } from './manual-lead.service';
import { liveReviewReasons } from './review-reasons';

interface OutreachEntry {
  lead_id: string;
  state: OutreachItemState;
  skip_reason: string | null;
  batch_status: OutreachBatchStatus;
  start_at: Date;
  timezone: string;
}

/** Where a lead stands with outreach, for the line under its status; null when the status says it all. */
export type LeadOutreach =
  | { state: 'scheduled'; startAt: Date; timeZone: string }
  | { state: 'waiting' | 'released' | 'paused' | 'not_called' | 'up_next' }
  | { state: 'skipped'; reason: string | null };

type OutreachFacts = { status: LeadStatus; automationPaused: boolean; dncStatus: boolean; needsReview: boolean; firstContactAt: Date | null; consentStatus: string };

/** Leads → Saved only (lead-scope NOT_CALLED_YET), for a lead whose latest batch entry is not queued. */
const notCalledYet = (l: OutreachFacts) =>
  l.status === LeadStatus.new && !l.firstContactAt && l.automationPaused && !l.needsReview && !l.dncStatus && l.consentStatus !== 'revoked';

function outreachOf(lead: OutreachFacts, entry?: OutreachEntry): LeadOutreach | null {
  if (entry?.state === 'queued' && entry.batch_status !== 'cancelled' && entry.batch_status !== 'completed') {
    return entry.batch_status === 'pending' ? { state: 'scheduled', startAt: entry.start_at, timeZone: entry.timezone } : { state: 'waiting' };
  }
  // Saved without calling, a cancelled schedule, or paused before its first call: waiting for someone to start it.
  if (notCalledYet(lead)) return { state: 'not_called' };
  if (entry?.state === 'skipped') return { state: 'skipped', reason: entry.skip_reason };
  if (entry?.state === 'released' && lead.status === LeadStatus.new && !lead.automationPaused) return { state: 'released' };
  // Outreach on and nothing queued (lead-scope UP_NEXT): the strategy reaches it in its calling hours.
  if (lead.status === LeadStatus.new && !lead.automationPaused && !lead.firstContactAt && !lead.needsReview && !lead.dncStatus && lead.consentStatus !== 'revoked') {
    return { state: 'up_next' };
  }
  if (lead.automationPaused && !lead.dncStatus && IN_STRATEGY_STATUSES.includes(lead.status)) return { state: 'paused' };
  return null;
}

const LEAD_FIELDS = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  phone: true,
  phoneValid: true,
  emailValid: true,
  needsReview: true,
  reviewReasons: true,
  status: true,
  followUpReason: true,
  dncStatus: true,
  automationPaused: true,
  firstContactAt: true,
  aiSummary: true,
  temperature: true,
  score: true,
  location: true,
  timeline: true,
  buyingIntent: true,
  financingStatus: true,
  minBudget: true,
  maxBudget: true,
  bedrooms: true,
  motivation: true,
  consentStatus: true,
  customFields: true,
  submissionCount: true,
  normalizedPhone: true,
  normalizedEmail: true,
  timezone: true,
  assignmentType: true,
  assignedAt: true,
  createdAt: true,
  updatedAt: true,
  leadSource: { select: { id: true, name: true, provider: true, connectionMethod: true } },
  assignedTo: { select: { id: true, firstName: true, lastName: true } },
} as const;

type LeadListRow = Prisma.LeadGetPayload<{ select: typeof LEAD_FIELDS }>;

/** One row of the lead list, as the Leads screen reads it. */
const toLeadRow = (l: LeadListRow, openDuplicates: number, outreach?: OutreachEntry) => ({
  id: l.id,
  firstName: l.firstName,
  lastName: l.lastName,
  email: l.email,
  phone: l.phone,
  phoneValid: l.phoneValid,
  emailValid: l.emailValid,
  // Filtered, not raw: a reason written at import stays on the lead even after the source was
  // corrected, and a warning that is no longer true is worse than none.
  needsReview: l.needsReview && liveReviewReasons(l).length > 0,
  reviewReasons: liveReviewReasons(l),
  status: l.status,
  followUpReason: l.status === LeadStatus.follow_up ? (l.followUpReason ?? 'other') : null,
  statusReason: l.aiSummary,
  temperature: l.temperature,
  score: l.score ? Number(l.score) : 0,
  location: l.location,
  timeline: l.timeline,
  buyingIntent: l.buyingIntent,
  financingStatus: l.financingStatus,
  minBudget: l.minBudget ? Number(l.minBudget) : null,
  maxBudget: l.maxBudget ? Number(l.maxBudget) : null,
  bedrooms: l.bedrooms,
  motivation: l.motivation,
  consentStatus: l.consentStatus,
  dncStatus: l.dncStatus,
  automationPaused: l.automationPaused,
  outreach: outreachOf(l, outreach),
  /** Worked out on every read: the provided zone, else the phone number's; see common/utils/lead-timezone.ts. */
  timezone: leadZone(l),
  customFields: l.customFields,
  submissionCount: l.submissionCount,
  /**
   * Open pairs on the Duplicates screen this lead is in. Not "leads sharing its phone or email": a
   * pair answered "Not the same person" (a couple on one phone) must stop warning, or the lead
   * would point at an empty Duplicates screen for ever.
   */
  openDuplicates,
  source: l.leadSource
    ? {
        id: l.leadSource.id,
        name: l.leadSource.name,
        type: l.leadSource.provider.toLowerCase(),
        provider: l.leadSource.provider,
        connectionMethod: l.leadSource.connectionMethod,
      }
    : null,
  assignedAgent: l.assignedTo
    ? {
        id: l.assignedTo.id,
        name: fullName(l.assignedTo.firstName, l.assignedTo.lastName),
        assignmentType: l.assignmentType ?? AssignmentType.manual,
        assignedAt: l.assignedAt,
      }
    : null,
  createdAt: l.createdAt,
  updatedAt: l.updatedAt,
});

@Controller('v1/leads')
export class LeadsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly assignments: LeadAssignmentService,
    private readonly manualLeads: ManualLeadService,
    private readonly timezones: LeadTimezoneService,
    private readonly reviews: LeadReviewService,
    private readonly edits: LeadEditService,
    private readonly starts: LeadOutreachStartService,
  ) {}

  /** One lead added by hand. Same pipeline as a form submission, without a lead source. */
  @Post()
  @RequirePermissions(PERMISSIONS.LEAD_CREATE)
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreateLeadDto,
  ): Promise<{ id: string | null; matchedBy: 'phone' | 'email' | null; consent?: AttachedConsent }> {
    const result = await this.manualLeads.create(auth.organizationId, auth.userId, body);
    // Already another agent's lead: the details went onto it, but the caller learns no more than that.
    if (result.matchedBy && !canReadAllLeads(auth)) {
      const theirs = await this.prisma.lead.count({ where: { id: result.id, ...visibleLeads(auth) } });
      if (!theirs) return { id: null, matchedBy: result.matchedBy, ...(result.consent ? { consent: result.consent } : {}) };
    }
    return result;
  }

  @Get()
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async list(@CurrentAuth() auth: AuthContext, @Query() query: ListQuery) {
    const orgId = auth.organizationId;
    // "Unassigned" is an absence, which the shared filters cannot express: it is read here and folded into the base where.
    // So is Leads → Saved only (notCalled, lead-scope NOT_CALLED_YET).
    const { unassigned, notCalled, ...rest } = query;
    if (unassigned !== undefined && unassigned !== 'true' && unassigned !== 'false') {
      throw new BadRequestException(['unassigned must be true or false']);
    }
    if (notCalled !== undefined && notCalled !== 'true' && notCalled !== 'false') {
      throw new BadRequestException(['notCalled must be true or false']);
    }
    const stage: Prisma.LeadWhereInput[] = [];
    if (notCalled === 'true') stage.push(NOT_CALLED_YET);
    if (notCalled === 'false') stage.push({ NOT: NOT_CALLED_YET });
    const page = await paginate(rest, {
      where: {
        // Only the caller's own leads without lead.view_all; a merged lead lives on in the lead it was
        // merged into (visibleLeads leaves it out), listing it too showed the person twice.
        ...visibleLeads(auth),
        ...OUTSIDE_CONSENT_REVIEW,
        ...(unassigned === 'true' ? { assignedToId: null } : {}),
        ...(stage.length ? { AND: stage } : {}),
      } as Prisma.LeadWhereInput,
      searchFields: ['firstName', 'lastName', 'phone', 'email', 'location'],
      filters: {
        status: { type: 'enum', values: Object.values(LeadStatus) },
        temperature: { type: 'enum', values: Object.values(LeadTemperature) },
        sourceId: { type: 'uuid', field: 'leadSourceId' },
        agentId: { type: 'uuid', field: 'assignedToId' },
        // All Leads → Needs review, and the Dashboard's "Flagged for review": the same flag both count.
        needsReview: { type: 'boolean' },
      },
      sortableFields: ['createdAt'] as const,
      defaultSort: [{ createdAt: 'desc' }],
      findMany: (args) => this.prisma.lead.findMany({ ...args, select: LEAD_FIELDS }),
      count: (args) => this.prisma.lead.count(args),
    });
    const ids = page.data.map((l) => l.id);
    const [duplicates, outreach] = await Promise.all([this.openDuplicateCounts(auth, ids), this.outreachEntries(orgId, ids)]);

    return { data: page.data.map((l) => toLeadRow(l, duplicates.get(l.id) ?? 0, outreach.get(l.id))), meta: page.meta };
  }

  /** Each listed lead's latest outreach batch entry, if it was ever launched in one. */
  private async outreachEntries(orgId: string, leadIds: string[]): Promise<Map<string, OutreachEntry>> {
    if (leadIds.length === 0) return new Map();
    const entries = await this.prisma.$queryRaw<OutreachEntry[]>`
      SELECT DISTINCT ON (i.lead_id) i.lead_id, i.state, i.skip_reason, b.status AS batch_status, b.start_at, b.timezone
        FROM outreach_batch_leads AS i
        JOIN outreach_batches AS b ON b.id = i.batch_id
       WHERE i.organization_id = ${orgId}::uuid AND i.lead_id = ANY(${leadIds}::uuid[])
       ORDER BY i.lead_id, i.created_at DESC`;
    return new Map(entries.map((e) => [e.lead_id, e]));
  }

  /**
   * Tab counts and the filter options, over every lead in the list, not just the page on screen.
   * The same leads the list shows: someone without lead.view_all counts only the leads assigned to them.
   */
  /**
   * Leads → Saved only: what starting these leads would do, counted (who is called, who is
   * skipped and why, what holds some up), so the dialog says it before anyone confirms.
   */
  @Post('outreach/start/preview')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.LEAD_OUTREACH)
  startPreview(@CurrentAuth() auth: AuthContext, @Body() body: StartOutreachSelectionDto) {
    if (!body.leadIds === !body.filter) throw new BadRequestException(['Send either leadIds or filter']);
    return this.starts.preview(auth, body);
  }

  /** Starts outreach for leads saved without calling, now or from a chosen time (paced like an approved import). */
  @Post('outreach/start')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.LEAD_OUTREACH)
  startOutreach(@CurrentAuth() auth: AuthContext, @Body() body: StartOutreachDto) {
    if (!body.leadIds === !body.filter) throw new BadRequestException(['Send either leadIds or filter']);
    return this.starts.start(auth, { leadIds: body.leadIds, filter: body.filter }, body.choice);
  }

  @Get('stats')
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async stats(@CurrentAuth() auth: AuthContext) {
    const orgId = auth.organizationId;
    // The same leads as the list: the caller's own without lead.view_all, so the counts and the
    // source and agent options never show another agent's leads.
    const where = { ...visibleLeads(auth), ...OUTSIDE_CONSENT_REVIEW } satisfies Prisma.LeadWhereInput;
    const [byStatusRows, byTemperatureRows, needsReview, notCalled, upNext, sources, agents] = await Promise.all([
      this.prisma.lead.groupBy({ by: ['status'], where, _count: { _all: true } }),
      this.prisma.lead.groupBy({ by: ['temperature'], where, _count: { _all: true } }),
      this.prisma.lead.count({ where: { ...where, needsReview: true } }),
      // Leads → Saved only, and the new leads outreach reaches next by itself (the sidebar badge).
      this.prisma.lead.count({ where: { AND: [where, NOT_CALLED_YET] } }),
      this.prisma.lead.count({ where: { AND: [where, UP_NEXT] } }),
      // A source or an agent is an option once it holds a lead, as before pagination.
      // `code` comes too: names are not unique, so two sources can read the same in a dropdown
      // and only the code tells them apart.
      this.prisma.leadSource.findMany({
        where: { orgId, leads: { some: where } },
        select: { id: true, name: true, code: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.user.findMany({
        where: { orgId, assignedLeads: { some: where } },
        select: { id: true, firstName: true, lastName: true },
        orderBy: { firstName: 'asc' },
      }),
    ]);
    const byStatus = Object.fromEntries(byStatusRows.map((g) => [g.status, g._count._all]));
    const byTemperature = Object.fromEntries(
      byTemperatureRows.filter((g) => g.temperature !== null).map((g) => [g.temperature, g._count._all]),
    );
    return {
      byStatus,
      byTemperature,
      total: byStatusRows.reduce((sum, g) => sum + g._count._all, 0),
      needsReview,
      notCalled,
      upNext,
      sources,
      agents: agents.map((a) => ({ id: a.id, name: fullName(a.firstName, a.lastName, 'Unnamed agent') })),
    };
  }

  /**
   * One lead as a row of the list, fresh from the database: what the edit form starts from.
   * Same visibility as the edit itself, and like the list, nothing still in import review.
   */
  @Get(':leadId')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  one(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.row(auth, leadId);
  }

  /**
   * A correction to the lead's own details; only the fields sent change and null clears one.
   * Answers the lead as a row of the list, plus what changed and whether it is now do-not-contact.
   */
  @Patch(':leadId')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async update(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string, @Body() body: UpdateLeadDto) {
    const { changed, becameDoNotContact } = await this.edits.update(auth, leadId, body);
    return { lead: await this.row(auth, leadId), changed: Object.keys(changed), becameDoNotContact };
  }

  private async row(auth: AuthContext, leadId: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, ...visibleLeads(auth), ...OUTSIDE_CONSENT_REVIEW } as Prisma.LeadWhereInput,
      select: LEAD_FIELDS,
    });
    if (!lead) {
      // Merged into another lead: say where the person lives now, so an open screen can follow them.
      const merged = await this.prisma.lead.findFirst({
        where: { id: leadId, orgId: auth.organizationId, mergedIntoId: { not: null }, ...(canReadAllLeads(auth) ? {} : { assignedToId: auth.userId }) },
        select: { mergedIntoId: true },
      });
      if (merged?.mergedIntoId) {
        throw new AppError('LEAD_MERGED', 'This lead was merged into another lead.', [{ path: 'mergedIntoId', message: merged.mergedIntoId }], 409);
      }
      throw new AppError('NOT_FOUND', 'No such lead');
    }
    const [duplicates, outreach] = await Promise.all([
      this.openDuplicateCounts(auth, [lead.id]),
      this.outreachEntries(auth.organizationId, [lead.id]),
    ]);
    return toLeadRow(lead, duplicates.get(lead.id) ?? 0, outreach.get(lead.id));
  }

  /** PUT: the body is the whole desired state, so repeating it changes nothing. */
  @Put(':leadId/assignment')
  @RequirePermissions(PERMISSIONS.LEAD_ASSIGN)
  assign(
    @CurrentAuth() auth: AuthContext,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @Body() body: AssignLeadDto,
  ) {
    return this.assignments.assign(auth.organizationId, leadId, body.agentId, {
      actorType: 'user',
      actorId: auth.userId,
      assignmentType: AssignmentType.manual,
      reason: 'Assigned manually',
    });
  }

  /**
   * All Leads → Needs review, many at once: each lead is approved as on its own page. Leads this
   * person cannot see are skipped, the same rule as one lead.
   */
  @Post('review/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  async approveReviews(@CurrentAuth() auth: AuthContext, @Body() body: ApproveReviewsDto) {
    const visible = await this.prisma.lead.findMany({ where: { id: { in: body.leadIds }, ...visibleLeads(auth) }, select: { id: true } });
    const ids = new Set(visible.map((l) => l.id));
    const result = await this.reviews.approveMany(auth.organizationId, auth.userId, body.leadIds.filter((id) => ids.has(id)), body.outreach);
    return { ...result, skipped: result.skipped + (body.leadIds.length - ids.size) };
  }

  /** A person has looked at a lead flagged for review: its reasons clear and, if it can be contacted, outreach starts. */
  @Post(':leadId/review/approve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  async approveReview(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    // An agent only on their own leads, an admin on any: the same rule as viewing the lead.
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...visibleLeads(auth) }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead');
    return this.reviews.approve(auth.organizationId, auth.userId, leadId);
  }

  /**
   * The lead's consent evidence, newest first, with where the lead came from and whether a commercial
   * text may go to it now under CASL (only asked for a Canadian number). Same visibility as the lead.
   */
  @Get(':leadId/consent')
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async consent(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...visibleLeads(auth) }, select: CONSENT_LEAD_FIELDS });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead');
    const [records, policy] = await Promise.all([
      this.prisma.consentRecord.findMany({
        where: { orgId: auth.organizationId, OR: [{ leadId }, ...(lead.normalizedPhone ? [{ phone: lead.normalizedPhone }] : [])] },
        orderBy: { createdAt: 'desc' },
        take: 100,
        select: { id: true, channel: true, purpose: true, basis: true, source: true, evidence: true, obtainedAt: true, expiresAt: true, revokedAt: true, revokedReason: true, createdAt: true },
      }),
      this.consentPolicy(auth.organizationId),
    ]);
    const casl = await smsConsentFor(this.prisma, auth.organizationId, leadId, policy);
    return { status: lead.consentStatus, origin: originOf(lead), records, texts: casl.applies ? casl.standing : null };
  }

  /**
   * A person records consent evidence for the lead. Express consent also marks the lead's consent as
   * given, as consent review does. A lead who withdrew consent cannot be given it back this way: only
   * the lead can (START by text), so a person cannot override an opt-out.
   */
  @Post(':leadId/consent')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async recordConsent(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string, @Body() body: RecordConsentDto) {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...visibleLeads(auth) }, select: { id: true, consentStatus: true, dncStatus: true, normalizedPhone: true, reviewReasons: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'No such lead');
    if (lead.consentStatus === 'revoked' || lead.dncStatus) {
      throw new AppError('CONFLICT', 'This lead asked not to be contacted. Only the lead can take that back (by texting START).', [], 409);
    }
    // A hand-entered lead held for consent is released only by Consent Review, which also starts its outreach.
    if (lead.reviewReasons.includes(CONSENT_REVIEW_REASON)) {
      throw new AppError('CONFLICT', 'This lead is waiting in Consent Review. Record its consent there.', [], 409);
    }
    if (body.obtainedAt.getTime() > Date.now() + 60_000) throw new AppError('VALIDATION_ERROR', 'The date it was given cannot be in the future.');
    await this.prisma.$transaction(async (tx) => {
      await recordConsent(tx, {
        orgId: auth.organizationId,
        leadId,
        phone: lead.normalizedPhone,
        channel: body.channel,
        purpose: 'marketing',
        basis: body.basis,
        source: 'agent',
        evidence: { note: body.evidence, recordedBy: auth.userId },
        obtainedAt: body.obtainedAt,
        expiresAt: body.expiresAt ?? null,
        recordedBy: auth.userId,
      });
      if (body.basis === 'express') {
        await tx.lead.update({ where: { id: leadId }, data: { consentStatus: 'granted', consentAt: body.obtainedAt, consentSource: 'agent_recorded' } });
      }
    });
    // Texts CASL skipped may go again once consent is in force: the flag comes off then, not before.
    // Express consent marks the lead as consenting, which is what the office's "consent on record" rule
    // waits for: its steps go at their next look, so the lead leaves Consent Review now too.
    const casl = await smsConsentFor(this.prisma, auth.organizationId, leadId, await this.consentPolicy(auth.organizationId));
    const settled = [...(!casl.applies || casl.standing.ok ? [CASL_CONSENT_REVIEW] : []), ...(body.basis === 'express' ? [CONSENT_POLICY_REVIEW] : [])];
    for (const flag of settled) {
      await this.prisma.$executeRaw`UPDATE leads SET review_reasons = array_remove(review_reasons, ${flag}), needs_review = cardinality(array_remove(review_reasons, ${flag})) > 0, updated_at = now() WHERE id = ${leadId}::uuid AND ${flag} = ANY(review_reasons)`;
    }
    return this.consent(auth, leadId);
  }

  private async consentPolicy(orgId: string) {
    const settings = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { outreachStrategy: true } });
    const strategy = settings?.outreachStrategy as { guardrails?: { consent?: unknown } } | null;
    return consentPolicyOf(strategy?.guardrails?.consent);
  }

  /** PUT: the lead's own time zone, or null to let their phone number decide again. Answers the zone as the list shows it. */
  @Put(':leadId/timezone')
  @RequirePermissions(PERMISSIONS.LEAD_EDIT)
  async setTimezone(
    @CurrentAuth() auth: AuthContext,
    @Param('leadId', ParseUUIDPipe) leadId: string,
    @Body() body: SetLeadTimezoneDto,
  ) {
    return { timezone: await this.timezones.set(auth, leadId, body.timezone) };
  }

  /**
   * How many open pairs each lead is in on the Duplicates screen, counted the way that screen lists
   * them for the caller (both leads still live; without lead.view_all, only pairs of two of their own
   * leads), so it never tells an agent another agent works the same person. A lead in none is left out.
   */
  private async openDuplicateCounts(auth: AuthContext, ids: string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    if (!ids.length) return counts;
    const pairs = await this.prisma.duplicateCandidate.findMany({
      where: {
        orgId: auth.organizationId,
        status: 'open',
        leadA: { mergedIntoId: null },
        leadB: { mergedIntoId: null },
        OR: [{ leadAId: { in: ids } }, { leadBId: { in: ids } }],
        ...(canReadAllLeads(auth) ? {} : { AND: [{ leadA: { assignedToId: auth.userId } }, { leadB: { assignedToId: auth.userId } }] }),
      },
      select: { leadAId: true, leadBId: true },
    });
    const wanted = new Set(ids);
    for (const p of pairs) {
      for (const id of [p.leadAId, p.leadBId]) if (wanted.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }
}
