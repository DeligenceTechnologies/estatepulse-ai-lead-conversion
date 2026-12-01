import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantThreadService } from './assistant-thread.service';

const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };
const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 9, min));

/** "Remember I prefer Hindi" (saved at 9:01), then an answer that relies on it. */
const messages = [
  { id: 'q1', position: 0, role: 'user', content: [{ type: 'text', text: '<context>…</context>' }], text: 'Remember that I prefer Hindi', createdAt: at(0) },
  { id: 'a1', position: 1, role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'memory_save', input: { text: 'Prefers Hindi' } }], text: null, createdAt: at(0) },
  { id: 'r1', position: 2, role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'As of 2026-12-01T09:01Z: {"saved":"P1"}' }], text: null, createdAt: at(1) },
  { id: 'a2', position: 3, role: 'assistant', content: [{ type: 'text', text: 'Saved. I will answer in Hindi.' }], text: null, createdAt: at(1) },
  { id: 'q2', position: 4, role: 'user', content: [{ type: 'text', text: '<context>…</context>' }], text: 'Hot leads?', createdAt: at(5) },
  { id: 'a3', position: 5, role: 'assistant', content: [{ type: 'text', text: 'Do hot leads hain [P1].' }], text: null, createdAt: at(6) },
];

function service(memories: object[]) {
  const prisma = {
    assistantThread: {
      findFirst: vi.fn(async ({ select }: any) =>
        select?.sentContext ? { sentContext: { memory: { hash: 'h', ids: ['mem-1'] } }, summary: null, summaryBefore: null } : { id: 'thread-1', title: 'Hindi' },
      ),
    },
    assistantMessage: { findMany: vi.fn(async () => messages) },
    assistantAction: { findMany: vi.fn(async () => []) },
    assistantFeedback: { findMany: vi.fn(async () => []) },
    assistantMemory: { findMany: vi.fn(async () => memories) },
  };
  return new AssistantThreadService(prisma as any, { inspect: vi.fn(async () => ({ links: {}, madeUp: [], officeFacts: [] })) } as any);
}

describe("the user's memory in a saved chat", () => {
  it('puts an Undo under the answer of the turn that saved it, and names it as a source where an answer relies on it', async () => {
    const view = await service([{ id: 'mem-1', text: 'Prefers Hindi', threadId: 'thread-1', createdAt: at(1) }]).view(me, 'thread-1');
    const byId = Object.fromEntries(view.messages.map((m) => [m.id, m]));
    expect(byId.a2.memorySaved).toEqual([{ id: 'mem-1', text: 'Prefers Hindi' }]);
    expect(byId.a3.memorySaved).toBeUndefined();
    expect(byId.a3.sources).toEqual([{ kind: 'memory', label: 'Your memory: Prefers Hindi' }]);
  });

  it('shows no Undo once the item was removed, and no source for an item that is gone', async () => {
    const view = await service([]).view(me, 'thread-1');
    expect(view.messages.some((m) => m.memorySaved)).toBe(false);
    expect(view.messages.find((m) => m.id === 'a3')!.sources).toBeUndefined();
  });

  it('leaves an item saved in another chat out of this one', async () => {
    const view = await service([{ id: 'mem-1', text: 'Prefers Hindi', threadId: 'other', createdAt: at(1) }]).view(me, 'thread-1');
    expect(view.messages.some((m) => m.memorySaved)).toBe(false);
  });
});
