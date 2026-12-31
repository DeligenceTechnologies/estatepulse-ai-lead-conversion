import { Injectable } from '@nestjs/common';
import { Prisma, type Call, type CallStatus, type LeadStatus, type Message } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import type { PaginationMeta } from '@/common/pagination/pagination.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { fullName, leadsSeenOn, seesWholeOffice } from '@/lead/lead-scope';
import { PERMISSIONS } from '@/role/permissions';
import { ActivityService } from '@/telnyx/activity.service';
import { HISTORY_PAGE_SIZE, type CallFiltersQuery, type ConversationsQuery } from './dto/history.query';
import { CALL_RESULTS, CALL_RESULT_SQL, callResult, type CallResult } from './call-result';

export type CallOutcome =
  | 'ANSWERED'
  | 'NO_ANSWER'
  | 'QUALIFIED'
  | 'APPOINTMENT_BOOKED'
  | 'HUMAN_HANDOFF'
  | 'NOT_INTERESTED'
  | 'FAILED'
  | 'IN_PROGRESS';


const CALL_LEAD = {
  select: {
    firstName: true,
    lastName: true,
    phone: true,
    temperature: true,
    status: true,
    assignedTo: { select: { id: true, firstName: true, lastName: true, email: true } },
  },
} as const;

type CallRow = Call & { lead: Prisma.LeadGetPayload<typeof CALL_LEAD> | null };

const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/**
 * How a call's outcome is read from what we store. The first rule whose every condition holds wins;
 * a rule with none always does. One table drives both the badge on each row (callOutcome) and the SQL
 * that filters and counts calls by outcome (OUTCOME_SQL), so the two cannot drift apart.
 */
interface OutcomeRule {
  outcome: CallOutcome;
  dnc?: true;
  handoff?: true;
  /** The lead's newest call: the lead's own status speaks for it (the booking or qualification it led to). */
  latest?: true;
  leadStatus?: readonly LeadStatus[];
  callStatus?: readonly CallStatus[];
}

const OUTCOME_RULES: readonly OutcomeRule[] = [
  { outcome: 'NOT_INTERESTED', dnc: true },
  { outcome: 'HUMAN_HANDOFF', handoff: true },
  { outcome: 'APPOINTMENT_BOOKED', latest: true, leadStatus: ['appointment_booked'] },
  { outcome: 'QUALIFIED', latest: true, leadStatus: ['interested', 'appointment_requested'] },
  { outcome: 'NOT_INTERESTED', latest: true, leadStatus: ['not_interested'] },
  { outcome: 'NO_ANSWER', callStatus: ['no_answer'] },
  { outcome: 'FAILED', callStatus: ['failed'] },
  { outcome: 'IN_PROGRESS', callStatus: ['in_progress', 'ringing', 'queued'] },
  { outcome: 'ANSWERED' },
];

/** Outcomes where nobody spoke with the lead; every other one counts as connected. */
const NOT_CONNECTED: readonly CallOutcome[] = ['NO_ANSWER', 'FAILED', 'IN_PROGRESS'];

export function callOutcome(
  call: Pick<Call, 'status' | 'handoffRequested' | 'dncDetected'>,
  leadStatus: LeadStatus | undefined,
  isLatest: boolean,
): CallOutcome {
  const rule = OUTCOME_RULES.find(
    (r) =>
      (!r.dnc || call.dncDetected) &&
      (!r.handoff || call.handoffRequested) &&
      (!r.latest || isLatest) &&
      (!r.leadStatus || (leadStatus !== undefined && r.leadStatus.includes(leadStatus))) &&
      (!r.callStatus || r.callStatus.includes(call.status)),
  );
  return rule?.outcome ?? 'ANSWERED';
}

/** Our own constants as SQL literals (never user input). */
const literals = (values: readonly string[]) => Prisma.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * OUTCOME_RULES as a SQL CASE over a row `s` that has dnc_detected, handoff_requested, is_latest,
 * lead_status and call_status (the last two as text).
 */
export const OUTCOME_SQL = Prisma.sql`CASE ${Prisma.join(
  OUTCOME_RULES.map((r) => {
    const conditions = [
      ...(r.dnc ? [Prisma.sql`s.dnc_detected`] : []),
      ...(r.handoff ? [Prisma.sql`s.handoff_requested`] : []),
      ...(r.latest ? [Prisma.sql`s.is_latest`] : []),
      ...(r.leadStatus ? [Prisma.sql`s.lead_status IN (${literals(r.leadStatus)})`] : []),
      ...(r.callStatus ? [Prisma.sql`s.call_status IN (${literals(r.callStatus)})`] : []),
    ];
    return Prisma.sql`WHEN ${conditions.length ? Prisma.join(conditions, ' AND ') : Prisma.raw('TRUE')} THEN ${Prisma.raw(`'${r.outcome}'`)}`;
  }),
  ' ',
)} END`;

/** `%text%` for LIKE, with the user's own % and _ matched as themselves. */
const containsPattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** A lead (aliased `l`) whose name or number contains `q`. */
const leadMatches = (q: string) => {
  const pattern = containsPattern(q);
  return Prisma.sql`(concat_ws(' ', l.first_name, l.last_name) ILIKE ${pattern} OR l.phone LIKE ${pattern} OR l.normalized_phone LIKE ${pattern})`;
};

const pageMeta = (page: number, limit: number, count: number, total: number): PaginationMeta => {
  const totalPages = Math.ceil(total / limit);
  return { page, limit, count, total, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 };
};

/** Figures over every call the filters match, not just the page on screen. */
export interface CallSummary {
  total: number;
  /** Someone spoke with the lead: every outcome but no answer, failed and in progress. */
  connected: number;
  booked: number;
  /** Over calls that lasted at least a second; null when none did. */
  avgSeconds: number | null;
}

export const toMessageRow = (m: Message) => ({
  id: m.id,
  direction: m.direction,
  senderType: m.senderType,
  channel: m.channel,
  body: m.body,
  deliveryStatus: m.deliveryStatus,
  sentAt: iso(m.sentAt),
  deliveredAt: iso(m.deliveredAt),
  failedAt: iso(m.failedAt),
  createdAt: m.createdAt.toISOString(),
});

type ConversationRawRow = {
  lead_id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  temperature: string | null;
  dnc_status: boolean;
  assigned_to_id: string | null;
  message_count: number;
  has_inbound: boolean;
  first_at: Date;
  last_at: Date;
  last_body: string;
  last_direction: string;
  taken_over_by_id: string | null;
  taken_over_at: Date | null;
  taken_over_by_first: string | null;
  taken_over_by_last: string | null;
  taken_over_by_email: string | null;
};

/** Calls and text threads: the whole office with the page's view_all (or lead.view_all), else only the caller's own leads. */
@Injectable()
export class HistoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly activity: ActivityService,
  ) {}

  /**
   * The newest calls the filters match (100 unless `limit` says otherwise). The outcome filter runs
   * in the database, before the limit, so an older booked call is found however many came after it.
   */
  async listCalls(auth: AuthContext, f: CallFiltersQuery) {
    return this.callRows(auth, f, f.limit ?? 100, 0);
  }

  /** One page of listCalls, with how many calls match in all and the figures over all of them. */
  async pageCalls(auth: AuthContext, f: CallFiltersQuery) {
    const page = f.page ?? 1;
    const limit = f.limit ?? HISTORY_PAGE_SIZE;
    const [data, summary] = await Promise.all([this.callRows(auth, f, limit, (page - 1) * limit), this.callSummary(auth, f)]);
    return { data, meta: pageMeta(page, limit, data.length, summary.total), summary };
  }

  /**
   * How every call the filters match ended (callResult), counted over all of them, not just a page:
   * so "how many were answered" does not count voicemail and does not stop at the newest few.
   */
  async callResults(auth: AuthContext, f: CallFiltersQuery): Promise<{ total: number; byResult: Record<CallResult, number> }> {
    const rows = await this.prisma.$queryRaw<{ result: CallResult; n: number }[]>`
      SELECT ${CALL_RESULT_SQL} AS result, count(*)::int AS n
        FROM (${this.matchedCalls(auth, f)}) m
        JOIN calls c ON c.id = m.id
       GROUP BY 1`;
    const byResult = Object.fromEntries(CALL_RESULTS.map((r) => [r, 0])) as Record<CallResult, number>;
    for (const row of rows) byResult[row.result] = row.n;
    return { total: rows.reduce((sum, row) => sum + row.n, 0), byResult };
  }

  async getCall(auth: AuthContext, id: string) {
    const call = await this.prisma.call.findFirst({
      where: { id, orgId: auth.organizationId, lead: leadsSeenOn(auth, PERMISSIONS.CALL_VIEW_ALL) },
      include: { lead: CALL_LEAD },
    });
    if (!call) throw new AppError('NOT_FOUND', 'No such call');
    // Same order as the list's is_latest, so a call shows one outcome in both.
    const latest = await this.prisma.call.findFirst({
      where: { orgId: auth.organizationId, leadId: call.leadId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    const row = this.toListRow(call, latest?.id === call.id);
    if (row.recordingUrl && call.provider === 'telnyx' && call.providerCallId) {
      row.recordingUrl = (await this.activity.freshRecordingUrl(auth.organizationId, call.providerCallId)) ?? row.recordingUrl;
    }
    return {
      ...row,
      transcript: labelSpeakers(call.transcript, call.lead?.firstName ?? null),
      aiSummary: call.aiSummary,
      extractedIntel: call.extractedIntel,
      handoffRequested: call.handoffRequested,
      dncDetected: call.dncDetected,
    };
  }

  /** One thread per lead that has texted or been texted; the thread's id is the lead's. */
  async listConversations(
    auth: AuthContext,
    limit = 100,
    leadId?: string,
    { q, offset = 0 }: { q?: string; offset?: number } = {},
  ) {
    const rows = await this.prisma.$queryRaw<ConversationRawRow[]>`
      SELECT m.lead_id, l.first_name, l.last_name, l.phone, l.temperature::text AS temperature, l.dnc_status, l.assigned_to_id,
             count(*)::int AS message_count,
             bool_or(m.direction = 'inbound') AS has_inbound,
             min(m.created_at) AS first_at,
             max(m.created_at) AS last_at,
             (array_agg(m.body ORDER BY m.created_at DESC))[1] AS last_body,
             (array_agg(m.direction::text ORDER BY m.created_at DESC))[1] AS last_direction,
             l.taken_over_by_id, l.taken_over_at,
             t.first_name AS taken_over_by_first, t.last_name AS taken_over_by_last, t.email AS taken_over_by_email
        FROM messages m
        JOIN leads l ON l.id = m.lead_id AND l.organization_id = m.organization_id
        LEFT JOIN users t ON t.id = l.taken_over_by_id
       WHERE ${this.threadFilters(auth, leadId, q)}
       GROUP BY m.lead_id, l.id, t.id
       ORDER BY last_at DESC, m.lead_id DESC
       LIMIT ${Math.min(Math.max(limit, 1), 200)} OFFSET ${Math.max(offset, 0)}`;
    return rows.map((r) => ({
      id: r.lead_id,
      leadId: r.lead_id,
      leadName: fullName(r.first_name, r.last_name, 'Unknown lead'),
      leadPhone: r.phone,
      temperature: r.temperature,
      status: 'active',
      channel: 'sms',
      messageCount: r.message_count,
      lastMessageAt: r.last_at.toISOString(),
      lastMessageBody: r.last_body,
      lastMessageDirection: r.last_direction,
      hasInboundReply: r.has_inbound,
      dncStatus: r.dnc_status,
      /** Who the lead is assigned to: only they may take its chat over. */
      assignedToId: r.assigned_to_id,
      /** The agent texting the lead in place of the AI, if one took the chat over. */
      takenOver:
        r.taken_over_by_id && r.taken_over_at
          ? {
              byId: r.taken_over_by_id,
              byName: fullName(r.taken_over_by_first, r.taken_over_by_last, r.taken_over_by_email ?? 'An agent'),
              at: r.taken_over_at.toISOString(),
            }
          : null,
      createdAt: r.first_at.toISOString(),
    }));
  }

  /** One page of listConversations, with how many threads match in all. */
  async pageConversations(auth: AuthContext, query: ConversationsQuery) {
    const page = query.page ?? 1;
    const limit = query.limit ?? HISTORY_PAGE_SIZE;
    const q = query.q?.trim() || undefined;
    const [data, [count]] = await Promise.all([
      this.listConversations(auth, limit, query.leadId, { q, offset: (page - 1) * limit }),
      this.prisma.$queryRaw<{ total: number }[]>`
        SELECT count(DISTINCT m.lead_id)::int AS total
          FROM messages m
          JOIN leads l ON l.id = m.lead_id AND l.organization_id = m.organization_id
         WHERE ${this.threadFilters(auth, query.leadId, q)}`,
    ]);
    return { data, meta: pageMeta(page, limit, data.length, count?.total ?? 0) };
  }

  async listMessages(auth: AuthContext, leadId: string) {
    const lead = await this.prisma.lead.findFirst({ where: { id: leadId, ...leadsSeenOn(auth, PERMISSIONS.CONVERSATION_VIEW_ALL) }, select: { id: true } });
    if (!lead) throw new AppError('NOT_FOUND', 'No such conversation');
    const rows = await this.prisma.message.findMany({
      where: { orgId: auth.organizationId, leadId, channel: 'sms' },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    return rows.map(toMessageRow);
  }

  /** The SMS messages (aliased `m`, their lead `l`) a thread list counts. */
  private threadFilters(auth: AuthContext, leadId?: string, q?: string): Prisma.Sql {
    const assignedOnly = !seesWholeOffice(auth, PERMISSIONS.CONVERSATION_VIEW_ALL);
    return Prisma.join(
      [
        Prisma.sql`m.organization_id = ${auth.organizationId}::uuid AND m.channel = 'sms'`,
        ...(leadId ? [Prisma.sql`m.lead_id = ${leadId}::uuid`] : []),
        ...(assignedOnly ? [Prisma.sql`l.assigned_to_id = ${auth.userId}::uuid`] : []),
        ...(q ? [leadMatches(q)] : []),
      ],
      ' AND ',
    );
  }

  /**
   * Every call the user may see that the filters match (the outcome aside), one row each with what
   * its outcome is read from. The same lead visibility as leadsSeenOn(): the org, no merged-away
   * leads, and only the user's own leads without call.view_all (or lead.view_all). is_latest is the lead's newest call of
   * all, not just of those matched, so a call keeps one outcome whatever the filters.
   */
  private scopedCalls(auth: AuthContext, f: CallFiltersQuery): Prisma.Sql {
    const q = f.q?.trim();
    const filters = [
      Prisma.sql`c.organization_id = ${auth.organizationId}::uuid`,
      Prisma.sql`l.organization_id = ${auth.organizationId}::uuid`,
      Prisma.sql`l.merged_into_id IS NULL`,
      ...(seesWholeOffice(auth, PERMISSIONS.CALL_VIEW_ALL) ? [] : [Prisma.sql`l.assigned_to_id = ${auth.userId}::uuid`]),
      ...(f.leadId ? [Prisma.sql`c.lead_id = ${f.leadId}::uuid`] : []),
      ...(f.agentId ? [Prisma.sql`l.assigned_to_id = ${f.agentId}::uuid`] : []),
      ...(f.temperature ? [Prisma.sql`l.temperature::text = ${f.temperature}`] : []),
      ...(f.from ? [Prisma.sql`c.created_at >= ${f.from}::timestamptz`] : []),
      ...(f.to ? [Prisma.sql`c.created_at <= ${f.to}::timestamptz`] : []),
      ...(q ? [leadMatches(q)] : []),
    ];
    return Prisma.sql`
      SELECT c.id, c.created_at, c.duration_seconds, c.dnc_detected, c.handoff_requested,
             c.status::text AS call_status, l.status::text AS lead_status,
             NOT EXISTS (
               SELECT 1 FROM calls n
                WHERE n.lead_id = c.lead_id AND (n.created_at, n.id) > (c.created_at, c.id)
             ) AS is_latest
        FROM calls c
        JOIN leads l ON l.id = c.lead_id
       WHERE ${Prisma.join(filters, ' AND ')}`;
  }

  /** scopedCalls with each call's outcome, as `o`, narrowed to the outcome asked for. */
  private matchedCalls(auth: AuthContext, f: CallFiltersQuery): Prisma.Sql {
    return Prisma.sql`
      SELECT o.* FROM (SELECT s.*, ${OUTCOME_SQL} AS outcome FROM (${this.scopedCalls(auth, f)}) s) o
      ${f.outcome ? Prisma.sql`WHERE o.outcome = ${f.outcome}` : Prisma.empty}`;
  }

  private async callRows(auth: AuthContext, f: CallFiltersQuery, limit: number, offset: number) {
    const picked = await this.prisma.$queryRaw<{ id: string; is_latest: boolean }[]>`
      SELECT m.id, m.is_latest FROM (${this.matchedCalls(auth, f)}) m
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT ${limit} OFFSET ${offset}`;
    if (picked.length === 0) return [];
    const rows: CallRow[] = await this.prisma.call.findMany({
      where: { id: { in: picked.map((p) => p.id) }, orgId: auth.organizationId },
      include: { lead: CALL_LEAD },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    return picked.flatMap((p) => {
      const row = byId.get(p.id);
      return row ? [this.toListRow(row, p.is_latest)] : [];
    });
  }

  private async callSummary(auth: AuthContext, f: CallFiltersQuery): Promise<CallSummary> {
    const [row] = await this.prisma.$queryRaw<{ total: number; connected: number; booked: number; avg_seconds: number | null }[]>`
      SELECT count(*)::int AS total,
             count(*) FILTER (WHERE m.outcome NOT IN (${Prisma.join(NOT_CONNECTED)}))::int AS connected,
             count(*) FILTER (WHERE m.outcome = 'APPOINTMENT_BOOKED')::int AS booked,
             round(avg(m.duration_seconds) FILTER (WHERE m.duration_seconds > 0))::int AS avg_seconds
        FROM (${this.matchedCalls(auth, f)}) m`;
    return { total: row?.total ?? 0, connected: row?.connected ?? 0, booked: row?.booked ?? 0, avgSeconds: row?.avg_seconds ?? null };
  }

  private toListRow(r: CallRow, isLatest: boolean) {
    const agent = r.lead?.assignedTo;
    return {
      id: r.id,
      leadId: r.leadId,
      leadName: fullName(r.lead?.firstName, r.lead?.lastName, 'Unknown lead'),
      leadPhone: r.lead?.phone ?? null,
      temperature: r.lead?.temperature ?? null,
      provider: r.provider,
      providerCallId: r.providerCallId,
      direction: r.direction,
      status: r.status,
      outcome: callOutcome(r, r.lead?.status, isLatest),
      /** How the call itself ended: voicemail is not a talk, though the outcome above reads "answered". */
      result: callResult(r),
      durationSeconds: r.durationSeconds,
      recordingUrl: r.recordingUrl,
      hasTranscript: Boolean(r.transcript),
      startedAt: iso(r.startedAt),
      endedAt: iso(r.endedAt),
      createdAt: r.createdAt.toISOString(),
      agentId: agent?.id ?? null,
      agentName: agent ? fullName(agent.firstName, agent.lastName, agent.email) : null,
    };
  }
}

/** Telnyx labels speakers by recording channel; channel 1 is the lead, channel 2 the assistant. */
export function labelSpeakers(transcript: string | null, leadFirstName: string | null): string | null {
  if (!transcript) return transcript;
  const lead = leadFirstName?.trim() || 'User';
  return transcript.replace(/^\s*channel\s*1\s*:/gim, `${lead}:`).replace(/^\s*channel\s*2\s*:/gim, 'Assistant:');
}
