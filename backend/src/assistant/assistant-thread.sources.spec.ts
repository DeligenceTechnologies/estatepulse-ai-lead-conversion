import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantThreadService } from './assistant-thread.service';

const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

/** Two turns: a look-up answered from lead records and an office fact, then a plain chat reply. */
const messages = [
  { id: 'q1', role: 'user', content: [{ type: 'text', text: '<context>…</context>' }], text: 'Is Maria in our area?', createdAt: new Date() },
  { id: 'a1', role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'lead_get', input: { lead: 'L1' } }], text: null, createdAt: new Date() },
  { id: 'r1', role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-1', content: 'As of 2026-11-30T09:41Z: {"location":"Austin"}' }], text: null, createdAt: new Date() },
  { id: 'a2', role: 'assistant', content: [{ type: 'text', text: 'Yes, Maria Lopez [L1] is in Austin, which we cover [O2].' }], text: null, createdAt: new Date() },
  { id: 'q2', role: 'user', content: [{ type: 'text', text: '<context>…</context>' }], text: 'Thanks!', createdAt: new Date() },
  { id: 'a3', role: 'assistant', content: [{ type: 'text', text: 'Anytime.' }], text: null, createdAt: new Date() },
];

function service() {
  const prisma = {
    assistantThread: {
      findFirst: vi.fn(async ({ where, select }: any) =>
        select?.sentContext
          ? { sentContext: { knowledge: { hash: 'h', titles: ['Do you handle rentals?', 'Areas served'] } } }
          : where.userId === 'user-1'
            ? { id: 'thread-1', title: 'Maria' }
            : null,
      ),
    },
    assistantMessage: { findMany: vi.fn(async () => messages) },
    assistantAction: { findMany: vi.fn(async () => []) },
    assistantFeedback: { findMany: vi.fn(async () => []) },
    assistantMemory: { findMany: vi.fn(async () => []) },
  };
  return new AssistantThreadService(prisma as any, { inspect: vi.fn(async () => ({ links: {}, madeUp: [], officeFacts: [] })) } as any);
}

describe('where each answer came from', () => {
  it('lists the records a turn read and the office facts its answer cites, and starts over at the next question', async () => {
    const view = await service().view(me, 'thread-1');
    const byId = Object.fromEntries(view.messages.map((m) => [m.id, m]));
    expect(byId.a2.sources).toEqual([
      { kind: 'records', label: 'Lead records' },
      { kind: 'office', label: 'Office knowledge: Areas served' },
    ]);
    // The next turn read nothing: no sources, not the last turn's.
    expect(byId.a3.sources).toBeUndefined();
    expect(byId.q1.sources).toBeUndefined();
  });
});
