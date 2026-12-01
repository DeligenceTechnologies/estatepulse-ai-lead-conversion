import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { chatTools, recentChatsInput } from './chats.tools';
import { fakeRefs } from './fake-refs.test';

const NOW = new Date('2026-12-01T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

const MARIA = '0190a000-0000-7000-8000-000000000001';
const RAJ = '0190a000-0000-7000-8000-000000000002';
/** Reassigned away from this user since: it must not show, name and all. */
const HIDDEN = '0190a000-0000-7000-8000-000000000003';

/** Yesterday: Maria was found and paused. This morning: hot leads, with Raj and a lead the user can no longer see. */
const threads = [
  { id: 'morning', createdAt: hoursAgo(4), lastMessageAt: hoursAgo(3) },
  { id: 'yesterday', createdAt: hoursAgo(26), lastMessageAt: hoursAgo(25) },
];
const questions = [
  { threadId: 'yesterday', text: 'Find Maria from the Austin open house' },
  { threadId: 'yesterday', text: 'Pause her outreach,\n she is travelling' },
  { threadId: 'morning', text: 'Which hot leads came in today?' },
];
const leadRefs = [
  { threadId: 'yesterday', entityId: MARIA },
  { threadId: 'morning', entityId: RAJ },
  { threadId: 'morning', entityId: HIDDEN },
];
const actions = [
  { threadId: 'yesterday', preview: { title: 'Pause outreach for Maria Lopez' }, status: 'executed', decidedAt: hoursAgo(25), createdAt: hoursAgo(25), entityType: 'lead', entityId: MARIA },
  { threadId: 'morning', preview: { title: 'Text Hidden Person' }, status: 'rejected', decidedAt: hoursAgo(3), createdAt: hoursAgo(3), entityType: 'lead', entityId: HIDDEN },
];
const visibleLeads = [
  { id: MARIA, firstName: 'Maria', lastName: 'Lopez' },
  { id: RAJ, firstName: 'Raj', lastName: 'Mehta' },
];

function setup() {
  const prisma = {
    assistantThread: { findMany: vi.fn(async () => threads) },
    assistantMessage: { findMany: vi.fn(async () => questions) },
    assistantRef: { findMany: vi.fn(async () => leadRefs) },
    assistantAction: { findMany: vi.fn(async () => actions) },
    lead: { findMany: vi.fn(async () => visibleLeads) },
  };
  const refs = fakeRefs();
  const tool = chatTools(prisma as any)[0];
  const run = (input: Record<string, unknown> = {}) => tool.run({ auth: me, refs, threadId: 'current' }, recentChatsInput.parse(input)) as Promise<any>;
  return { prisma, refs, run };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe('recent_chats', () => {
  it("looks only at this user's own chats in the office, never the one open now, within the days asked", async () => {
    const s = setup();
    await s.run({ days: 3 });
    expect(s.prisma.assistantThread.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { orgId: 'org-1', userId: 'user-1', id: { not: 'current' }, lastMessageAt: { gte: hoursAgo(72) } } }),
    );
  });

  it('gives each chat what was asked, the leads with refs that work here, and what was done, newest chat first', async () => {
    const s = setup();
    const out = await s.run();
    expect(out.chats).toHaveLength(2);
    const [morning, yesterday] = out.chats;
    expect(yesterday).toEqual({
      started: hoursAgo(26).toISOString(),
      lastMessage: hoursAgo(25).toISOString(),
      asked: ['Find Maria from the Austin open house', 'Pause her outreach, she is travelling'],
      leads: [{ ref: expect.stringMatching(/^L\d+$/), name: 'Maria Lopez' }],
      changes: [{ what: 'Pause outreach for Maria Lopez', result: 'done', at: hoursAgo(25).toISOString() }],
    });
    // The ref is this chat's own, so the model can look Maria up at once.
    expect(s.refs.idOf(yesterday.leads[0].ref)).toBe(MARIA);
    expect(morning.asked).toEqual(['Which hot leads came in today?']);
    expect(out.note).toContain('not how things stand now');
  });

  it('leaves out a lead the user can no longer see, and the change made to it', async () => {
    const s = setup();
    const out = await s.run();
    const morning = out.chats[0];
    expect(morning.leads).toEqual([{ ref: expect.any(String), name: 'Raj Mehta' }]);
    expect(morning.changes).toEqual([]);
    expect(JSON.stringify(out)).not.toContain('Hidden');
    // Visibility is checked by the lead rules, for every lead the chats name.
    const where = JSON.stringify((s.prisma.lead.findMany.mock.calls[0] as any[])[0].where);
    expect(where).toContain(MARIA);
    expect(where).toContain(HIDDEN);
  });

  it("finds one chat by a lead's name, even misspelt, or by words the user asked", async () => {
    const s = setup();
    expect((await s.run({ query: 'Mariaa Lopez' })).chats.map((c: any) => c.asked[0])).toEqual(['Find Maria from the Austin open house']);
    expect((await s.run({ query: 'hot leads' })).chats.map((c: any) => c.asked[0])).toEqual(['Which hot leads came in today?']);
    // The hidden lead's name matches nothing.
    expect((await s.run({ query: 'Hidden Person' })).chats).toEqual([]);
  });

  it('says plainly when there is nothing, so the model does not guess', async () => {
    const s = setup();
    s.prisma.assistantThread.findMany.mockResolvedValueOnce([]);
    const out = await s.run({ days: 2 });
    expect(out).toEqual({ chats: [], note: 'No earlier chat in the last 2 days. Say so; never guess what was said.' });
    expect(s.prisma.assistantMessage.findMany).not.toHaveBeenCalled();
    expect((await s.run({ query: 'Zebra' })).note).toContain('No earlier chat matches');
  });

  it('takes no more than 30 days and a short query', () => {
    expect(recentChatsInput.safeParse({ days: 31 }).success).toBe(false);
    expect(recentChatsInput.safeParse({ query: 'x'.repeat(81) }).success).toBe(false);
    expect(recentChatsInput.parse({})).toEqual({ days: 7 });
  });
});
