import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { AssistantCompactor } from './assistant-compaction.service';
import { SYSTEM_PROMPT } from './assistant.prompt';
import { SUMMARY_REQUEST } from './chat-summary';
import type { ModelTurn } from './providers/model-provider';

const auth: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: [] };
const TOOLS = [{ name: 'lead_search', description: 'Find leads', inputSchema: {} }];
const usage = { inputTokens: 900, outputTokens: 300, cacheReadTokens: 60_000, cacheWriteTokens: 0, cacheWrite1hTokens: 0, thinkingTokens: 0 };

const big = (n: number) => [{ type: 'text', text: 'x'.repeat(n * 4) }];
/** Two exchanges of about 8k tokens each: the first folds into the notes, the second is kept. */
const rows = [
  { position: 0, role: 'user' as const, text: 'Find Maria', content: big(100) },
  { position: 1, role: 'assistant' as const, text: null, content: big(8000) },
  { position: 2, role: 'user' as const, text: 'Pause her', content: big(100) },
  { position: 3, role: 'assistant' as const, text: null, content: big(8000) },
];

function setup(opts: { turn?: Partial<ModelTurn>; fail?: unknown; last?: { tokens: number; at: Date } | null; summarizedAt?: Date | null; rows?: typeof rows } = {}) {
  const provider = {
    name: 'openai' as const,
    complete: vi.fn(async () => {
      if (opts.fail) throw opts.fail;
      return { content: [{ type: 'text', text: '- Found Maria Lopez [L1]; she asked about Austin.' }], toolCalls: [], stop: 'end', model: 'gpt-5', usage, ...opts.turn } as ModelTurn;
    }),
    describe: () => null,
  };
  const threads = {
    lastRequest: vi.fn(async () => (opts.last === undefined ? { tokens: 64_000, at: new Date('2026-12-01T10:00:00Z') } : opts.last)),
    summarizedAt: vi.fn(async () => opts.summarizedAt ?? null),
    replay: vi.fn(async () => ({ notes: [], rows: opts.rows ?? rows })),
    saveSummary: vi.fn(async () => undefined),
  };
  const usageService = { assertWithinBudget: vi.fn(async () => undefined), record: vi.fn(async () => undefined) };
  const compactor = new AssistantCompactor(
    provider,
    { compactAtTokens: 60_000 } as any,
    { definitions: () => TOOLS } as any,
    threads as any,
    usageService as any,
  );
  return { compactor, provider, threads, usage: usageService };
}

describe('when a chat is summarized', () => {
  it('once its last request reached the limit', async () => {
    expect(await setup().compactor.due('org-1', 'thread-1')).toBe(true);
    expect(await setup({ last: { tokens: 59_999, at: new Date() } }).compactor.due('org-1', 'thread-1')).toBe(false);
    expect(await setup({ last: null }).compactor.due('org-1', 'thread-1')).toBe(false);
  });

  it('not again until a request after the notes is past the limit too', async () => {
    const at = new Date('2026-12-01T10:00:00Z');
    expect(await setup({ last: { tokens: 64_000, at }, summarizedAt: new Date('2026-12-01T10:05:00Z') }).compactor.due('org-1', 'thread-1')).toBe(false);
    expect(await setup({ last: { tokens: 64_000, at }, summarizedAt: new Date('2026-12-01T09:00:00Z') }).compactor.due('org-1', 'thread-1')).toBe(true);
  });
});

describe('writing the notes', () => {
  it('sends the chat exactly as before (same prompt, same tools) plus the request, so the cache is read', async () => {
    const s = setup();
    const signal = new AbortController().signal;
    expect(await s.compactor.compact(auth, 'thread-1', signal)).toBe(true);
    const request = (s.provider.complete.mock.calls[0] as any[])[0];
    expect(request.system).toBe(SYSTEM_PROMPT);
    expect(request.tools).toBe(TOOLS);
    expect(request.signal).toBe(signal);
    expect(request.messages.slice(0, 4).map((m: any) => m.content)).toEqual(rows.map((r) => r.content));
    expect(request.messages[4]).toEqual({ role: 'user', content: [{ type: 'text', text: SUMMARY_REQUEST }] });
  });

  it('saves them in place of the messages before the kept exchange, and counts what they cost', async () => {
    const s = setup();
    await s.compactor.compact(auth, 'thread-1', new AbortController().signal);
    expect(s.threads.saveSummary).toHaveBeenCalledWith('org-1', 'thread-1', {
      summary: '- Found Maria Lopez [L1]; she asked about Austin.',
      before: 2,
      at: expect.any(Date),
    });
    expect(s.usage.record).toHaveBeenCalledWith('org-1', 'gpt-5', usage);
  });

  it('asks nothing when there is nothing older to fold in', async () => {
    const s = setup({ rows: rows.slice(0, 2) });
    expect(await s.compactor.compact(auth, 'thread-1', new AbortController().signal)).toBe(false);
    expect(s.provider.complete).not.toHaveBeenCalled();
  });

  it.each([
    ['calls a tool', { toolCalls: [{ id: 't', name: 'lead_search', input: {} }] }],
    ['is cut off', { stop: 'max_tokens' as const }],
    ['is empty', { content: [] }],
  ])('keeps the chat whole when the reply %s', async (_why, turn) => {
    const s = setup({ turn });
    expect(await s.compactor.compact(auth, 'thread-1', new AbortController().signal)).toBe(false);
    expect(s.threads.saveSummary).not.toHaveBeenCalled();
  });

  it('keeps the chat whole, without failing the turn, when the model or the budget says no', async () => {
    expect(await setup({ fail: new Error('503') }).compactor.compact(auth, 'thread-1', new AbortController().signal)).toBe(false);
    const broke = setup();
    broke.usage.assertWithinBudget.mockRejectedValueOnce(new AppError('ASSISTANT_BUDGET_EXCEEDED', 'Used up.'));
    expect(await broke.compactor.compact(auth, 'thread-1', new AbortController().signal)).toBe(false);
    expect(broke.provider.complete).not.toHaveBeenCalled();
  });
});
