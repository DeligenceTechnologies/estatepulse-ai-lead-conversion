import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { AdminDashboardService } from './admin-dashboard.service';

export const LEAD_STAGES = ['all', 'new', 'working', 'booked', 'lost', 'review'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const LEAD_TEMPS = ['all', 'hot', 'warm', 'cold'] as const;
export type LeadTempFilter = (typeof LEAD_TEMPS)[number];
export const LEAD_FLAGS = ['all', 'not_contacted', 'opted_out', 'paused', 'taken_over', 'callback'] as const;
export type LeadFlag = (typeof LEAD_FLAGS)[number];
export const LEAD_SORTS = ['newest', 'oldest', 'last_contact', 'score'] as const;
export type LeadSort = (typeof LEAD_SORTS)[number];
export const LEAD_PAGE_SIZES = [10, 25, 50, 100] as const;
/** Source filter: a lead source provider code, or MANUAL for leads added by hand (no source). */
export const LEAD_SOURCE_RE = /^[A-Z_]{2,40}$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORKING = ['contacting', 'engaged', 'follow_up', 'interested', 'appointment_requested'];
const LOST = ['not_interested', 'unresponsive', 'closed', 'invalid'];

/** A lead as the customer sees one: not merged away, not waiting in (or rejected from) a file-import review. */
const COUNTED_LEAD = Prisma.sql`l.merged_into_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM import_rows r WHERE r.lead_id = l.id AND r.review_state IN ('pending','rejected'))`;

const STAGE: Record<LeadStage, Prisma.Sql> = {
  all: Prisma.empty,
  new: Prisma.sql`AND l.status = 'new'`,
  working: Prisma.sql`AND l.status::text = ANY(${WORKING}::text[])`,
  booked: Prisma.sql`AND l.status = 'appointment_booked'`,
  lost: Prisma.sql`AND l.status::text = ANY(${LOST}::text[])`,
  review: Prisma.sql`AND l.needs_review`,
};

const FLAG: Record<LeadFlag, Prisma.Sql> = {
  all: Prisma.empty,
  not_contacted: Prisma.sql`AND l.first_contact_at IS NULL AND l.status::text <> ALL(${LOST}::text[])`,
  opted_out: Prisma.sql`AND (l.dnc_status OR l.consent_status = 'revoked')`,
  paused: Prisma.sql`AND l.automation_paused`,
  taken_over: Prisma.sql`AND l.taken_over_by_id IS NOT NULL`,
  callback: Prisma.sql`AND l.callback_at IS NOT NULL AND l.callback_at > now()`,
};

const ORDER: Record<LeadSort, Prisma.Sql> = {
  newest: Prisma.sql`l.created_at DESC, l.id DESC`,
  oldest: Prisma.sql`l.created_at ASC, l.id ASC`,
  last_contact: Prisma.sql`l.last_contact_at DESC NULLS LAST, l.created_at DESC`,
  score: Prisma.sql`l.score DESC NULLS LAST, l.created_at DESC`,
};

export interface LeadListQuery {
  page: number;
  pageSize: number;
  stage: LeadStage;
  temperature: LeadTempFilter;
  flag: LeadFlag;
  /** Provider code, MANUAL, or null for any. */
  source: string | null;
  /** Only this organization's leads. */
  orgId: string | null;
  /** Leads created in the last N days; null for all time. */
  days: number | null;
  sort: LeadSort;
  /** A name, an email, phone digits, an organization name, or a lead id. */
  q: string;
}

interface ListRow {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  status: string;
  temperature: string | null;
  score: number | null;
  needs_review: boolean;
  dnc: boolean;
  paused: boolean;
  taken_over: boolean;
  callback_at: Date | null;
  first_contact_at: Date | null;
  last_contact_at: Date | null;
  created_at: Date;
  org_id: string;
  org_name: string;
  source_name: string | null;
  source_provider: string | null;
  agent_name: string | null;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const fullName = (first: string | null, last: string | null) => [first, last].filter(Boolean).join(' ').trim() || null;
/** "•••• 0123": enough to tell numbers apart, without putting a customer's lead's number on screen. Same as search. */
const maskPhone = (phone: string | null) => (phone ? `•••• ${phone.replace(/\D/g, '').slice(-4)}` : null);
const toNum = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * Leads across every customer organization for the admin console: the list, and one lead's full
 * story (calls, texts, follow-ups, status changes) for support. Read-only. A lead's phone number is
 * masked, as in search; RealtyVA Staff's own organization is left out.
 */
@Injectable()
export class AdminLeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly dashboard: AdminDashboardService,
  ) {}

  async list(query: LeadListQuery) {
    const staff = await this.dashboard.staffOrgIds();
    const q = query.q.trim().replace(/\s+/g, ' ').slice(0, 100);
    const digits = q.replace(/\D/g, '');
    const isPhone = digits.length >= 4 && /^[\d\s()+.-]+$/.test(q);
    const words = q ? q.split(' ').slice(0, 5) : [];

    // Every word must match a name, the email or the organization's name: "sarah harbor" finds Sarah at Harbor Point.
    const search = !q
      ? Prisma.empty
      : UUID.test(q)
        ? Prisma.sql`AND (l.id = ${q}::uuid OR l.organization_id = ${q}::uuid)`
        : isPhone
          ? Prisma.sql`AND l.normalized_phone LIKE ${`%${digits}%`}`
          : Prisma.join(
              words.map((w) => {
                const p = `%${likeEscape(w)}%`;
                return Prisma.sql`AND (l.first_name ILIKE ${p} OR l.last_name ILIKE ${p} OR l.email ILIKE ${p} OR o.name ILIKE ${p})`;
              }),
              ' ',
            );
    const filters = Prisma.sql`
      ${query.orgId ? Prisma.sql`AND l.organization_id = ${query.orgId}::uuid` : Prisma.empty}
      ${query.days ? Prisma.sql`AND l.created_at >= now() - make_interval(days => ${query.days}::int)` : Prisma.empty}
      ${query.temperature === 'all' ? Prisma.empty : Prisma.sql`AND l.temperature = ${query.temperature}::lead_temperature`}
      ${
        query.source === null
          ? Prisma.empty
          : query.source === 'MANUAL'
            ? Prisma.sql`AND l.lead_source_id IS NULL`
            : Prisma.sql`AND src.provider::text = ${query.source}`
      }
      ${FLAG[query.flag]}
      ${search}`;
    const from = Prisma.sql`
      FROM leads l
      JOIN organizations o ON o.id = l.organization_id
      LEFT JOIN lead_sources src ON src.id = l.lead_source_id
     WHERE l.organization_id <> ALL(${staff}::uuid[]) AND ${COUNTED_LEAD} ${filters}`;
    const offset = (query.page - 1) * query.pageSize;

    const [rows, [counts], org] = await Promise.all([
      this.prisma.$queryRaw<ListRow[]>(Prisma.sql`
        SELECT l.id, l.first_name, l.last_name, l.email, l.phone, l.status::text AS status, l.temperature::text AS temperature,
               l.score::float8 AS score, l.needs_review, l.dnc_status AS dnc, l.automation_paused AS paused,
               (l.taken_over_by_id IS NOT NULL) AS taken_over, l.callback_at, l.first_contact_at, l.last_contact_at, l.created_at,
               o.id AS org_id, o.name AS org_name, src.name AS source_name, src.provider::text AS source_provider,
               (SELECT nullif(trim(a.first_name || ' ' || a.last_name), '') FROM users a WHERE a.id = l.assigned_to_id) AS agent_name
          ${from} ${STAGE[query.stage]}
         ORDER BY ${ORDER[query.sort]}
         LIMIT ${query.pageSize} OFFSET ${offset}`),

      // Tab counts follow every other filter, so each tab says what clicking it shows.
      this.prisma.$queryRaw<Record<LeadStage, number>[]>(Prisma.sql`
        SELECT count(*)::int AS "all",
               count(*) FILTER (WHERE true ${STAGE.new})::int AS new,
               count(*) FILTER (WHERE true ${STAGE.working})::int AS working,
               count(*) FILTER (WHERE true ${STAGE.booked})::int AS booked,
               count(*) FILTER (WHERE true ${STAGE.lost})::int AS lost,
               count(*) FILTER (WHERE true ${STAGE.review})::int AS review
          ${from}`),

      query.orgId ? this.prisma.organization.findUnique({ where: { id: query.orgId }, select: { id: true, name: true } }) : null,
    ]);

    const total = counts[query.stage];
    return {
      items: rows.map((r) => ({
        id: r.id,
        name: fullName(r.first_name, r.last_name),
        email: r.email,
        phone: maskPhone(r.phone),
        status: r.status,
        temperature: r.temperature,
        score: r.score,
        flags: {
          needsReview: r.needs_review,
          optedOut: r.dnc,
          paused: r.paused,
          takenOver: r.taken_over,
          callbackAt: r.callback_at && r.callback_at > new Date() ? r.callback_at.toISOString() : null,
        },
        organization: { id: r.org_id, name: r.org_name },
        source: r.source_provider ? { name: r.source_name, provider: r.source_provider } : null,
        agent: r.agent_name,
        firstContactAt: r.first_contact_at?.toISOString() ?? null,
        lastContactAt: r.last_contact_at?.toISOString() ?? null,
        createdAt: r.created_at.toISOString(),
      })),
      page: query.page,
      pageSize: query.pageSize,
      total,
      pages: Math.max(1, Math.ceil(total / query.pageSize)),
      counts,
      organization: org && !staff.includes(org.id) ? org : null,
    };
  }

  /**
   * The cards above the list for the last `days`: new leads (and the change on the period before),
   * how many were reached and how fast, and how many booked. Follows only the organization filter.
   */
  async summary(days: number, orgId: string | null) {
    const staff = await this.dashboard.staffOrgIds();
    const orgWhere = orgId ? Prisma.sql`AND l.organization_id = ${orgId}::uuid` : Prisma.empty;
    const [r] = await this.prisma.$queryRaw<
      {
        leads: number;
        prev_leads: number;
        contacted: number;
        within_60: number;
        median_seconds: number | null;
        booked: number;
        hot_open: number;
        review: number;
        opted_out: number;
      }[]
    >(Prisma.sql`
      WITH l AS (
        SELECT l.* FROM leads l
         WHERE l.organization_id <> ALL(${staff}::uuid[]) AND ${COUNTED_LEAD} ${orgWhere}
      ),
      cur AS (SELECT * FROM l WHERE l.created_at >= now() - make_interval(days => ${days}::int))
      SELECT (SELECT count(*) FROM cur)::int AS leads,
             (SELECT count(*) FROM l WHERE l.created_at >= now() - make_interval(days => ${days * 2}::int)
                                       AND l.created_at < now() - make_interval(days => ${days}::int))::int AS prev_leads,
             (SELECT count(*) FROM cur WHERE first_contact_at IS NOT NULL)::int AS contacted,
             (SELECT count(*) FROM cur WHERE first_contact_at IS NOT NULL AND first_contact_at - created_at <= interval '60 seconds')::int AS within_60,
             (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_contact_at - created_at))
                FROM cur WHERE first_contact_at IS NOT NULL AND first_contact_at >= created_at)::float8 AS median_seconds,
             (SELECT count(*) FROM cur WHERE status = 'appointment_booked')::int AS booked,
             (SELECT count(*) FROM l WHERE temperature = 'hot' AND status::text <> ALL(${[...LOST, 'appointment_booked']}::text[]))::int AS hot_open,
             (SELECT count(*) FROM l WHERE needs_review)::int AS review,
             (SELECT count(*) FROM cur WHERE dnc_status OR consent_status = 'revoked')::int AS opted_out`);

    const pct = (n: number, of: number) => (of ? Math.round((n / of) * 1000) / 10 : null);
    return {
      days,
      leads: r.leads,
      changePct: r.prev_leads ? Math.round(((r.leads - r.prev_leads) / r.prev_leads) * 1000) / 10 : null,
      contacted: r.contacted,
      contactedPct: pct(r.contacted, r.leads),
      within60Pct: pct(r.within_60, r.contacted),
      medianSecondsToContact: r.median_seconds === null ? null : Math.round(r.median_seconds),
      booked: r.booked,
      bookedPct: pct(r.booked, r.leads),
      hotOpen: r.hot_open,
      needsReview: r.review,
      optedOut: r.opted_out,
    };
  }

  async detail(id: string) {
    if (!UUID.test(id)) throw new NotFoundException('Lead not found.');
    const lead = await this.prisma.lead.findUnique({
      where: { id },
      include: {
        organization: { select: { id: true, name: true, status: true } },
        leadSource: { select: { id: true, name: true, provider: true } },
        assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
        takenOverBy: { select: { id: true, firstName: true, lastName: true } },
        mergedInto: { select: { id: true, firstName: true, lastName: true } },
      },
    });
    if (!lead) throw new NotFoundException('Lead not found.');
    const staff = await this.dashboard.staffOrgIds();
    if (staff.includes(lead.orgId)) throw new NotFoundException('Lead not found.');

    const [calls, messages, enrollments, events, meetings, [counts], [inReview]] = await Promise.all([
      this.prisma.call.findMany({
        where: { leadId: id },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true,
          direction: true,
          status: true,
          disposition: true,
          startedAt: true,
          endedAt: true,
          durationSeconds: true,
          aiSummary: true,
          handoffRequested: true,
          dncDetected: true,
          recordingUrl: true,
          createdAt: true,
        },
      }),
      this.prisma.message.findMany({
        where: { leadId: id },
        orderBy: { createdAt: 'desc' },
        take: 60,
        select: {
          id: true,
          direction: true,
          channel: true,
          senderType: true,
          body: true,
          deliveryStatus: true,
          failedAt: true,
          createdAt: true,
          senderUser: { select: { firstName: true, lastName: true } },
        },
      }),
      this.prisma.sequenceEnrollment.findMany({
        where: { leadId: id },
        orderBy: { enrolledAt: 'desc' },
        take: 10,
        select: {
          id: true,
          status: true,
          currentStep: true,
          nextActionAt: true,
          lastError: true,
          enrolledAt: true,
          completedAt: true,
          stoppedAt: true,
          stoppedReason: true,
          sequence: { select: { name: true } },
        },
      }),
      this.prisma.leadEvent.findMany({
        where: { leadId: id },
        orderBy: { createdAt: 'desc' },
        take: 60,
        select: { id: true, type: true, fromStatus: true, toStatus: true, reason: true, channel: true, source: true, actorType: true, createdAt: true },
      }),
      this.prisma.calendarMeeting.findMany({
        where: { leadId: id },
        orderBy: { startsAt: 'desc' },
        take: 10,
        select: { id: true, title: true, startsAt: true, status: true },
      }),
      this.prisma.$queryRaw<{ calls: number; texts: number; submissions: number; notes: number }[]>`
        SELECT (SELECT count(*) FROM calls WHERE lead_id = ${id}::uuid)::int AS calls,
               (SELECT count(*) FROM messages WHERE lead_id = ${id}::uuid)::int AS texts,
               (SELECT count(*) FROM lead_submissions WHERE lead_id = ${id}::uuid)::int AS submissions,
               (SELECT count(*) FROM lead_notes WHERE lead_id = ${id}::uuid)::int AS notes`,
      this.prisma.$queryRaw<{ pending: boolean }[]>`
        SELECT EXISTS (SELECT 1 FROM import_rows r WHERE r.lead_id = ${id}::uuid AND r.review_state IN ('pending','rejected')) AS pending`,
    ]);

    const name = (u: { firstName: string | null; lastName: string | null } | null) => (u ? fullName(u.firstName, u.lastName) : null);
    return {
      id: lead.id,
      name: fullName(lead.firstName, lead.lastName),
      email: lead.email,
      emailValid: lead.emailValid,
      phone: maskPhone(lead.phone),
      phoneValid: lead.phoneValid,
      timezone: lead.timezone,
      status: lead.status,
      followUpReason: lead.followUpReason,
      temperature: lead.temperature,
      score: toNum(lead.score),
      aiSummary: lead.aiSummary,
      memorySummary: lead.memorySummary,
      lostReason: lead.lostReason,
      qualification: {
        buyingIntent: lead.buyingIntent,
        timeline: lead.timeline,
        minBudget: toNum(lead.minBudget),
        maxBudget: toNum(lead.maxBudget),
        financing: lead.financingStatus,
        location: lead.location,
        bedrooms: lead.bedrooms,
        motivation: lead.motivation,
      },
      consent: { status: lead.consentStatus, source: lead.consentSource, at: lead.consentAt?.toISOString() ?? null },
      flags: {
        optedOut: lead.dncStatus,
        paused: lead.automationPaused,
        needsReview: lead.needsReview,
        reviewReasons: lead.reviewReasons,
        /** Waiting in (or rejected from) a file-import review: the customer does not see it yet. */
        inImportReview: inReview.pending,
      },
      callbackAt: lead.callbackAt?.toISOString() ?? null,
      textBackAt: lead.textBackAt?.toISOString() ?? null,
      utm: { source: lead.utmSource, medium: lead.utmMedium, campaign: lead.utmCampaign },
      organization: lead.organization,
      source: lead.leadSource,
      agent: lead.assignedTo ? { id: lead.assignedTo.id, name: name(lead.assignedTo), email: lead.assignedTo.email } : null,
      assignedAt: lead.assignedAt?.toISOString() ?? null,
      assignmentType: lead.assignmentType,
      takenOverBy: lead.takenOverBy ? { id: lead.takenOverBy.id, name: name(lead.takenOverBy) } : null,
      mergedInto: lead.mergedInto ? { id: lead.mergedInto.id, name: name(lead.mergedInto) } : null,
      mergedAt: lead.mergedAt?.toISOString() ?? null,
      firstContactAt: lead.firstContactAt?.toISOString() ?? null,
      firstResponseAt: lead.firstResponseAt?.toISOString() ?? null,
      lastContactAt: lead.lastContactAt?.toISOString() ?? null,
      secondsToFirstContact: lead.firstContactAt ? Math.max(0, Math.round((lead.firstContactAt.getTime() - lead.createdAt.getTime()) / 1000)) : null,
      submissionCount: lead.submissionCount,
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
      counts,
      calls: calls.map((c) => ({
        id: c.id,
        direction: c.direction,
        status: c.status,
        disposition: c.disposition,
        startedAt: c.startedAt?.toISOString() ?? null,
        endedAt: c.endedAt?.toISOString() ?? null,
        durationSeconds: c.durationSeconds,
        aiSummary: c.aiSummary,
        handoffRequested: c.handoffRequested,
        dncDetected: c.dncDetected,
        recorded: !!c.recordingUrl,
        createdAt: c.createdAt.toISOString(),
      })),
      // Oldest first, as a conversation reads.
      messages: messages.reverse().map((m) => ({
        id: m.id,
        direction: m.direction,
        channel: m.channel,
        sender: m.senderType,
        senderName: m.senderUser ? name(m.senderUser) : null,
        body: m.body,
        status: m.deliveryStatus,
        createdAt: m.createdAt.toISOString(),
      })),
      enrollments: enrollments.map((e) => ({
        id: e.id,
        sequence: e.sequence.name,
        status: e.status,
        step: e.currentStep,
        nextActionAt: e.nextActionAt?.toISOString() ?? null,
        lastError: e.lastError,
        enrolledAt: e.enrolledAt.toISOString(),
        endedAt: (e.completedAt ?? e.stoppedAt)?.toISOString() ?? null,
        stoppedReason: e.stoppedReason,
      })),
      events: events.map((e) => ({
        id: e.id,
        type: e.type,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        reason: e.reason,
        channel: e.channel,
        source: e.source,
        actorType: e.actorType,
        at: e.createdAt.toISOString(),
      })),
      meetings: meetings.map((m) => ({ id: m.id, title: m.title, startsAt: m.startsAt.toISOString(), status: m.status })),
    };
  }
}
