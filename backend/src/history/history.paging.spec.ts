import { Prisma, type CallStatus, type LeadStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { PERMISSIONS } from '@/role/permissions';
import { OUTCOME_SQL, HistoryService, callOutcome, type CallOutcome } from './history.service';

const ORG = 'org-1';
const owner: AuthContext = { userId: 'owner-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: [PERMISSIONS.LEAD_VIEW, PERMISSIONS.LEAD_VIEW_ALL] };
const agent: AuthContext = { userId: 'agent-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: [] };

const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute));

/** A calls row as Prisma returns it with the list's lead include. */
const callRow = (id: string, over: Partial<{ status: CallStatus; leadStatus: LeadStatus; dncDetected: boolean; handoffRequested: boolean }> = {}) => ({
  id,
  orgId: ORG,
  leadId: `lead-of-${id}`,
  provider: 'telnyx',
  providerCallId: null,
  direction: 'outbound',
  status: over.status ?? 'completed',
  startedAt: null,
  endedAt: null,
  durationSeconds: 30,
  recordingUrl: null,
  transcript: null,
  aiSummary: null,
  extractedIntel: null,
  handoffRequested: over.handoffRequested ?? false,
  dncDetected: over.dncDetected ?? false,
  disposition: null,
  createdAt: at(0),
  updatedAt: at(0),
  lead: { firstName: 'Ada', lastName: 'Lee', phone: '+15125550100', temperature: 'warm', status: over.leadStatus ?? 'contacting', assignedTo: null },
});

type Raw = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown[]>;

/**
 * The first raw query answers the picked ids (in the order the database put them), the second the
 * figures; Prisma then reads the rows themselves, in whatever order it likes.
 */
function setup({
  picked = [] as { id: string; is_latest: boolean }[],
  rows = [] as ReturnType<typeof callRow>[],
  summary = { total: 0, connected: 0, booked: 0, avg_seconds: null as number | null },
  threads = [] as unknown[],
  threadTotal = 0,
} = {}) {
  const $queryRaw = vi.fn<Raw>(async (strings) => {
    const text = strings.join('?');
    if (text.includes('count(DISTINCT m.lead_id)')) return [{ total: threadTotal }];
    if (text.includes('AS avg_seconds')) return [summary];
    if (text.includes('FROM messages m')) return threads;
    return picked;
  });
  const prisma = { $queryRaw, call: { findMany: vi.fn(async () => [...rows].reverse()), findFirst: vi.fn() } };
  return { service: new HistoryService(prisma as any, {} as any), prisma };
}

/** The SQL and bound values of the raw query whose text contains `marker`. */
function queryWith(prisma: ReturnType<typeof setup>['prisma'], marker: string) {
  const queries = prisma.$queryRaw.mock.calls.map(([strings, ...values]) => {
    const query = Prisma.sql(strings, ...values);
    return { sql: query.sql.replace(/\s+/g, ' ').trim(), values: query.values };
  });
  const found = queries.find((q) => q.sql.includes(marker));
  if (!found) throw new Error(`no query with ${marker}`);
  return found;
}

/** The outcome as the list worked it out before it moved into the database: kept here as the reference. */
function legacyOutcome(call: { status: CallStatus; handoffRequested: boolean; dncDetected: boolean }, leadStatus: LeadStatus | undefined, isLatest: boolean): CallOutcome {
  let base: CallOutcome;
  if (call.dncDetected) base = 'NOT_INTERESTED';
  else if (call.handoffRequested) base = 'HUMAN_HANDOFF';
  else if (call.status === 'no_answer') base = 'NO_ANSWER';
  else if (call.status === 'failed') base = 'FAILED';
  else if (call.status === 'in_progress' || call.status === 'ringing' || call.status === 'queued') base = 'IN_PROGRESS';
  else base = 'ANSWERED';
  if (!isLatest || base === 'NOT_INTERESTED' || base === 'HUMAN_HANDOFF') return base;
  if (leadStatus === 'appointment_booked') return 'APPOINTMENT_BOOKED';
  if (leadStatus === 'interested' || leadStatus === 'appointment_requested') return 'QUALIFIED';
  if (leadStatus === 'not_interested') return 'NOT_INTERESTED';
  return base;
}

describe('call outcome', () => {
  const statuses: CallStatus[] = ['queued', 'ringing', 'in_progress', 'completed', 'no_answer', 'failed'];
  const leadStatuses: (LeadStatus | undefined)[] = [
    undefined, 'new', 'contacting', 'engaged', 'follow_up', 'interested', 'appointment_requested', 'appointment_booked', 'not_interested', 'unresponsive', 'closed',
  ];

  it('reads every combination the way the list always has', () => {
    for (const status of statuses)
      for (const leadStatus of leadStatuses)
        for (const dncDetected of [false, true])
          for (const handoffRequested of [false, true])
            for (const isLatest of [false, true]) {
              const call = { status, dncDetected, handoffRequested };
              expect(callOutcome(call, leadStatus, isLatest), JSON.stringify({ ...call, leadStatus, isLatest })).toBe(legacyOutcome(call, leadStatus, isLatest));
            }
  });

  it('has the same rules, in the same order, as SQL', () => {
    const sql = OUTCOME_SQL.sql.replace(/\s+/g, ' ');
    expect(sql).toBe(
      'CASE ' +
        "WHEN s.dnc_detected THEN 'NOT_INTERESTED' " +
        "WHEN s.handoff_requested THEN 'HUMAN_HANDOFF' " +
        "WHEN s.is_latest AND s.lead_status IN ('appointment_booked') THEN 'APPOINTMENT_BOOKED' " +
        "WHEN s.is_latest AND s.lead_status IN ('interested', 'appointment_requested') THEN 'QUALIFIED' " +
        "WHEN s.is_latest AND s.lead_status IN ('not_interested') THEN 'NOT_INTERESTED' " +
        "WHEN s.call_status IN ('no_answer') THEN 'NO_ANSWER' " +
        "WHEN s.call_status IN ('failed') THEN 'FAILED' " +
        "WHEN s.call_status IN ('in_progress', 'ringing', 'queued') THEN 'IN_PROGRESS' " +
        "WHEN TRUE THEN 'ANSWERED' END",
    );
    expect(OUTCOME_SQL.values).toEqual([]);
  });
});

describe('call list', () => {
  it('filters by outcome in the database, before the limit, so an older booking is still found', async () => {
    const s = setup({ picked: [{ id: 'c-old', is_latest: true }], rows: [callRow('c-old', { leadStatus: 'appointment_booked' })] });
    const calls = await s.service.listCalls(owner, { outcome: 'APPOINTMENT_BOOKED' });

    const { sql, values } = queryWith(s.prisma, 'ORDER BY');
    expect(sql).toContain('WHERE o.outcome = ');
    expect(sql).toMatch(/ORDER BY m\.created_at DESC, m\.id DESC LIMIT \? OFFSET \?$/);
    expect(values).toContain('APPOINTMENT_BOOKED');
    expect(values.slice(-2)).toEqual([100, 0]);
    expect(calls.map((c) => [c.id, c.outcome])).toEqual([['c-old', 'APPOINTMENT_BOOKED']]);
  });

  it('keeps the order the database chose and reads the outcome from the true latest call', async () => {
    const s = setup({
      picked: [
        { id: 'c2', is_latest: true },
        { id: 'c1', is_latest: false },
      ],
      rows: [callRow('c2', { leadStatus: 'interested' }), callRow('c1', { leadStatus: 'interested' })],
    });
    const calls = await s.service.listCalls(owner, {});
    expect(calls.map((c) => [c.id, c.outcome])).toEqual([
      ['c2', 'QUALIFIED'],
      ['c1', 'ANSWERED'],
    ]);
    expect(s.prisma.call.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['c2', 'c1'] }, orgId: ORG } }));
  });

  it('reads no rows when nothing matched', async () => {
    const s = setup();
    expect(await s.service.listCalls(owner, { outcome: 'FAILED' })).toEqual([]);
    expect(s.prisma.call.findMany).not.toHaveBeenCalled();
  });

  it('works out "latest" over all of the lead\'s calls, not only the matched ones', async () => {
    const s = setup();
    await s.service.listCalls(owner, { from: at(0) });
    const { sql } = queryWith(s.prisma, 'ORDER BY');
    expect(sql).toContain('NOT EXISTS ( SELECT 1 FROM calls n WHERE n.lead_id = c.lead_id AND (n.created_at, n.id) > (c.created_at, c.id) )');
  });

  it("limits someone without lead.read to their own leads, in their org, never merged-away ones", async () => {
    const s = setup();
    await s.service.listCalls(agent, {});
    const { sql, values } = queryWith(s.prisma, 'ORDER BY');
    expect(sql).toContain('c.organization_id = ');
    expect(sql).toContain('l.organization_id = ');
    expect(sql).toContain('l.merged_into_id IS NULL');
    expect(sql).toContain('l.assigned_to_id = ');
    expect(values).toContain('agent-1');
    expect(values).toContain(ORG);
  });

  it('shows the whole office to someone with lead.read', async () => {
    const s = setup();
    await s.service.listCalls(owner, {});
    expect(queryWith(s.prisma, 'ORDER BY').sql).not.toContain('assigned_to_id');
  });

  it('applies every filter', async () => {
    const s = setup();
    const from = at(0);
    const to = at(59);
    await s.service.listCalls(owner, { agentId: 'agent-9', temperature: 'hot', from, to, leadId: 'lead-7', q: ' 50%_off ' });
    const { sql, values } = queryWith(s.prisma, 'ORDER BY');
    expect(sql).toContain('l.assigned_to_id = ');
    expect(sql).toContain('l.temperature::text = ');
    expect(sql).toContain('c.created_at >= ');
    expect(sql).toContain('c.created_at <= ');
    expect(sql).toContain('c.lead_id = ');
    expect(sql).toContain("concat_ws(' ', l.first_name, l.last_name) ILIKE");
    expect(values).toEqual(expect.arrayContaining(['agent-9', 'hot', from, to, 'lead-7']));
    // The user's own % and _ match themselves, not "anything".
    expect(values).toContain('%50\\%\\_off%');
  });
});

describe('call pages', () => {
  it('answers one page, the total over every match, and the figures over all of them', async () => {
    const s = setup({
      picked: [{ id: 'c3', is_latest: true }],
      rows: [callRow('c3')],
      summary: { total: 51, connected: 40, booked: 7, avg_seconds: 94 },
    });
    const page = await s.service.pageCalls(owner, { page: 2, outcome: 'ANSWERED' });

    expect(page.meta).toEqual({ page: 2, limit: 50, count: 1, total: 51, totalPages: 2, hasNextPage: false, hasPrevPage: true });
    expect(page.summary).toEqual({ total: 51, connected: 40, booked: 7, avgSeconds: 94 });
    expect(page.data.map((c) => c.id)).toEqual(['c3']);
    expect(queryWith(s.prisma, 'ORDER BY').values.slice(-2)).toEqual([50, 50]);

    // The figures see the same filters, outcome included.
    const figures = queryWith(s.prisma, 'AS avg_seconds');
    expect(figures.sql).toContain('WHERE o.outcome = ');
    expect(figures.values).toEqual(expect.arrayContaining(['ANSWERED', 'NO_ANSWER', 'FAILED', 'IN_PROGRESS']));
    expect(figures.sql).not.toContain('LIMIT');
  });

  it('honours a page size and says when there is nothing at all', async () => {
    const s = setup();
    const page = await s.service.pageCalls(owner, { page: 1, limit: 10 });
    expect(page.meta).toEqual({ page: 1, limit: 10, count: 0, total: 0, totalPages: 0, hasNextPage: false, hasPrevPage: false });
    expect(page.summary).toEqual({ total: 0, connected: 0, booked: 0, avgSeconds: null });
  });
});

describe('conversation pages', () => {
  const thread = {
    lead_id: 'lead-1',
    first_name: 'Ada',
    last_name: 'Lee',
    phone: '+15125550100',
    temperature: 'warm',
    dnc_status: false,
    message_count: 3,
    has_inbound: true,
    first_at: at(0),
    last_at: at(5),
    last_body: 'Sounds good',
    last_direction: 'inbound',
    taken_over_by_id: null,
    taken_over_at: null,
    taken_over_by_first: null,
    taken_over_by_last: null,
    taken_over_by_email: null,
  };

  it('pages the threads with a stable order and counts every match', async () => {
    const s = setup({ threads: [thread], threadTotal: 120 });
    const page = await s.service.pageConversations(owner, { page: 3, limit: 25, q: 'ada' });

    expect(page.meta).toEqual({ page: 3, limit: 25, count: 1, total: 120, totalPages: 5, hasNextPage: true, hasPrevPage: true });
    expect(page.data[0]).toMatchObject({ id: 'lead-1', leadName: 'Ada Lee', messageCount: 3 });

    const list = queryWith(s.prisma, 'LEFT JOIN users t');
    expect(list.sql).toMatch(/ORDER BY last_at DESC, m\.lead_id DESC LIMIT \? OFFSET \?$/);
    expect(list.values.slice(-2)).toEqual([25, 50]);
    expect(list.values).toContain('%ada%');

    const count = queryWith(s.prisma, 'count(DISTINCT m.lead_id)');
    expect(count.values).toContain('%ada%');
    expect(count.sql).not.toContain('assigned_to_id');
  });

  it('counts only their own threads for someone without lead.read', async () => {
    const s = setup();
    await s.service.pageConversations(agent, { page: 1 });
    const count = queryWith(s.prisma, 'count(DISTINCT m.lead_id)');
    expect(count.sql).toContain('l.assigned_to_id = ');
    expect(count.values).toContain('agent-1');
  });

  it('keeps the bare list as it was: the first 100 threads', async () => {
    const s = setup();
    await s.service.listConversations(owner);
    expect(queryWith(s.prisma, 'LEFT JOIN users t').values.slice(-2)).toEqual([100, 0]);
  });
});
