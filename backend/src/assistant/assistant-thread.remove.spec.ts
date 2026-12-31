import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantThreadService, chatTitle } from './assistant-thread.service';

const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

function setup(runningJobs: number) {
  const prisma = {
    assistantThread: {
      findFirst: vi.fn(async ({ where }: any) => (where.id === 'thread-1' && where.userId === 'user-1' ? { id: 'thread-1', title: 'Hot leads' } : null)),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
    assistantAction: { count: vi.fn(async () => runningJobs) },
  };
  return { prisma, service: new AssistantThreadService(prisma as any, {} as any) };
}

describe('deleting a chat', () => {
  it("deletes the user's own chat", async () => {
    const s = setup(0);
    await s.service.remove(me, 'thread-1');
    expect(s.prisma.assistantThread.deleteMany).toHaveBeenCalledWith({ where: { id: 'thread-1', orgId: 'org-1', userId: 'user-1' } });
  });

  it('is refused while a change to several leads is still running in it, so the job is not cut off half way', async () => {
    const s = setup(1);
    await expect(s.service.remove(me, 'thread-1')).rejects.toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('still running in this chat') });
    expect(s.prisma.assistantAction.count).toHaveBeenCalledWith({ where: { orgId: 'org-1', threadId: 'thread-1', bulkStatus: { in: ['queued', 'running'] } } });
    expect(s.prisma.assistantThread.deleteMany).not.toHaveBeenCalled();
  });

  it("does not find someone else's chat", async () => {
    const s = setup(0);
    await expect(s.service.remove({ ...me, userId: 'user-2' }, 'thread-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('a chat title', () => {
  it('is the first question as it is when short', () => {
    expect(chatTitle('  Which leads\nare hot? ')).toBe('Which leads are hot?');
  });

  it('is cut at a word, with "…", when long', () => {
    const title = chatTitle('How many AI calls did we make in total, how many were answered by the lead, and how many went to voicemail?');
    expect(title).toBe('How many AI calls did we make in total, how many were answered by the lead, and…');
    expect(title.length).toBeLessThanOrEqual(80);
    // In the middle of a word: back to the last whole one.
    expect(chatTitle('Remember that I prefer short bullet-point answers, and that I am off on Sundays and Mondays.')).toBe(
      'Remember that I prefer short bullet-point answers, and that I am off on Sundays…',
    );
  });

  it('still cuts one very long word', () => {
    expect(chatTitle('x'.repeat(200))).toBe(`${'x'.repeat(79)}…`);
  });
});
