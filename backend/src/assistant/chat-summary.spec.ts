import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantThreadService } from './assistant-thread.service';
import { estimateTokens, keepFrom, SUMMARY_REQUEST, summaryIntro, withSummaryRequest, type ReplayRow } from './chat-summary';

const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

/** About `tokens` tokens of content. */
const sized = (tokens: number) => [{ type: 'text', text: 'x'.repeat(tokens * 4 - 30) }];

/** One exchange: the question, a tool call, its result, the answer. */
const exchange = (start: number, question: string, tokens = 1000): ReplayRow[] => [
  { position: start, role: 'user', text: question, content: sized(100) },
  { position: start + 1, role: 'assistant', text: null, content: [{ type: 'tool_use', id: `tu-${start}`, name: 'lead_search', input: {} }] },
  { position: start + 2, role: 'user', text: null, content: sized(tokens) },
  { position: start + 3, role: 'assistant', text: null, content: sized(100) },
];

describe('which messages a long chat keeps word for word', () => {
  it('keeps the latest exchanges that fit, starting at a question', () => {
    const rows = [...exchange(0, 'First'), ...exchange(4, 'Second'), ...exchange(8, 'Third'), ...exchange(12, 'Fourth')];
    expect(keepFrom(rows, 2500)).toBe(8);
    expect(keepFrom(rows, 4000)).toBe(4);
  });

  it('always keeps the last exchange, however big', () => {
    const rows = [...exchange(0, 'First'), ...exchange(4, 'Huge', 50_000)];
    expect(keepFrom(rows, 2500)).toBe(4);
  });

  it('never starts at a tool result, whose call would be left behind', () => {
    const rows = [...exchange(0, 'First'), ...exchange(4, 'Second', 5000)];
    // The tool result at 6 would fit, its question at 4 would too: the cut is at the question.
    expect(keepFrom(rows, 5300)).toBe(4);
    expect(rows.find((r) => r.position === keepFrom(rows, 5300))!.text).toBe('Second');
  });

  it('has nothing to fold when every exchange fits, or the chat is one exchange', () => {
    expect(keepFrom([...exchange(0, 'First'), ...exchange(4, 'Second')], 100_000)).toBeNull();
    expect(keepFrom(exchange(0, 'Only', 90_000), 2500)).toBeNull();
    // After earlier notes the replay starts at their cut; the same rule applies from there.
    expect(keepFrom([...exchange(40, 'Kept'), ...exchange(44, 'New')], 100_000)).toBeNull();
    expect(keepFrom([...exchange(40, 'Kept', 9000), ...exchange(44, 'New', 9000)], 2500)).toBe(44);
  });

  it('counts about four characters a token', () => {
    expect(estimateTokens(sized(1000))).toBeGreaterThan(950);
    expect(estimateTokens(sized(1000))).toBeLessThan(1050);
  });
});

describe('asking for the notes', () => {
  it('adds the request as one more user turn after an answer', () => {
    const history = [
      { role: 'user' as const, content: [{ type: 'text', text: 'Hi' }] },
      { role: 'assistant' as const, content: [{ type: 'text', text: 'Hello' }] },
    ];
    const out = withSummaryRequest(history);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(history[0]);
    expect(out[2]).toEqual({ role: 'user', content: [{ type: 'text', text: SUMMARY_REQUEST }] });
  });

  it("puts it in the last turn when that is the user's (a stopped step's results), leaving the stored turn alone", () => {
    const results = { role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Stopped.' }] };
    const out = withSummaryRequest([{ role: 'assistant', content: [] }, results]);
    expect(out).toHaveLength(2);
    expect(out[1].content).toEqual([...results.content, { type: 'text', text: SUMMARY_REQUEST }]);
    expect(results.content).toHaveLength(1);
  });
});

describe('a summarized chat', () => {
  const rows = [
    { id: 'q1', position: 0, role: 'user', text: 'Find Maria', content: [{ type: 'text', text: 'Find Maria' }], createdAt: new Date() },
    { id: 'a1', position: 1, role: 'assistant', text: null, content: [{ type: 'text', text: 'Maria Lopez [L1].' }], createdAt: new Date() },
    { id: 'q2', position: 2, role: 'user', text: 'Pause her', content: [{ type: 'text', text: 'Pause her' }], createdAt: new Date() },
    { id: 'a2', position: 3, role: 'assistant', text: null, content: [{ type: 'text', text: 'Paused.' }], createdAt: new Date() },
  ];
  const writtenAt = new Date('2026-12-01T09:30:00Z');

  function service(thread: Record<string, unknown>) {
    const prisma = {
      assistantThread: {
        findFirst: vi.fn(async ({ where }: any) => (where.userId && where.userId !== 'user-1' ? null : { id: 'thread-1', title: 'Maria', ...thread })),
        update: vi.fn(async () => ({})),
      },
      assistantMessage: { findMany: vi.fn(async ({ where }: any) => rows.filter((r) => r.position >= (where.position?.gte ?? 0))) },
      assistantAction: { findMany: vi.fn(async () => []) },
      assistantFeedback: { findMany: vi.fn(async () => []) },
      assistantMemory: { findMany: vi.fn(async () => []) },
    };
    const threads = new AssistantThreadService(prisma as any, { inspect: vi.fn(async () => ({ links: {}, madeUp: [], officeFacts: [] })) } as any);
    return { threads, prisma };
  }

  it('is sent to the model as its notes, then the messages after the cut', async () => {
    const { threads } = service({ summary: '- Found Maria Lopez [L1].', summaryBefore: 2, summarizedAt: writtenAt });
    const history = await threads.history('org-1', 'thread-1');
    expect(history.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(history[0].content).toEqual([{ type: 'text', text: summaryIntro(writtenAt) }]);
    expect(summaryIntro(writtenAt)).toContain('written 2026-12-01T09:30Z');
    expect(history[1].content).toEqual([{ type: 'text', text: '- Found Maria Lopez [L1].' }]);
    expect(history[2].content).toEqual([{ type: 'text', text: 'Pause her' }]);
  });

  it('is sent whole while it has no notes', async () => {
    const { threads } = service({ summary: null, summaryBefore: null, summarizedAt: null });
    expect(await threads.history('org-1', 'thread-1')).toHaveLength(4);
  });

  it('still shows the person every message, with a marker where the notes end', async () => {
    const { threads } = service({ summary: '- Found Maria.', summaryBefore: 2, summarizedAt: writtenAt, sentContext: null });
    const view = await threads.view(me, 'thread-1');
    expect(view.messages.map((m) => m.id)).toEqual(['q1', 'a1', 'q2', 'a2']);
    expect(view.messages.filter((m) => m.earlierSummarized).map((m) => m.id)).toEqual(['q2']);
  });

  it('marks the office Knowledge as not sent when notes are saved, so the next message carries it again', async () => {
    const { threads, prisma } = service({ sentContext: { knowledge: { hash: 'h', titles: ['Areas served'] }, other: 1 } });
    await threads.saveSummary('org-1', 'thread-1', { summary: '- Notes', before: 2, at: writtenAt });
    expect(prisma.assistantThread.update).toHaveBeenCalledWith({
      where: { id: 'thread-1', orgId: 'org-1' },
      data: { summary: '- Notes', summaryBefore: 2, summarizedAt: writtenAt, sentContext: { other: 1 } },
    });
  });
});
