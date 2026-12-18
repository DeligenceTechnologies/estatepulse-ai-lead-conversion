import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { fakeRefs } from './fake-refs.test';
import { knowledgeTools } from './knowledge.tools';
import { noteTools } from './notes.tools';
import type { WriteTool } from './tool';

const ORG = 'org-1';
const LEAD = '0197a1b2-0000-7000-8000-000000000001';
const owner: AuthContext = { userId: 'owner-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['dashboard.view', 'lead.view', 'call.view', 'conversation.view', 'appointment.view', 'duplicate.view', 'call_assistant.edit', 'followup.create', 'followup.edit', 'followup.delete'] };
const agent: AuthContext = { userId: 'agent-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

async function chat() {
  const refs = fakeRefs();
  const [lead] = [...(await refs.issue('lead', [LEAD])).values()];
  return { refs, lead, threadId: 't-1' };
}

describe('lead_note_add', () => {
  function setup(visible = true) {
    const prisma = { lead: { findFirst: vi.fn(async (_q: unknown) => (visible ? { id: LEAD, firstName: 'Maria', lastName: 'Lopez' } : null)) } };
    const notes = { add: vi.fn(async (_a: AuthContext, _l: string, body: string) => ({ body: body.trim() })) };
    const [tool] = noteTools(prisma as any, notes as any) as WriteTool[];
    return { prisma, notes, tool };
  }

  it('shows the exact note on the card and saves it on the lead, marked as from the assistant', async () => {
    const s = setup();
    const { refs, lead, threadId } = await chat();
    const card = await s.tool.preview({ auth: agent, refs, threadId }, { lead, text: '  Prefers texts after 5pm ' });
    expect(card).toEqual({
      title: 'Add a team note to Maria Lopez',
      summary: expect.stringContaining('call and text AI'),
      changes: [{ field: 'Team note', from: null, to: 'Prefers texts after 5pm' }],
    });
    expect(await s.tool.run({ auth: agent, refs, threadId }, { lead, text: 'Prefers texts after 5pm' })).toEqual({ added: true, lead: 'Maria Lopez', note: 'Prefers texts after 5pm' });
    expect(s.notes.add).toHaveBeenCalledWith(agent, LEAD, 'Prefers texts after 5pm', 'assistant');
  });

  it("refuses a lead the user cannot see, and an agent only sees their own", async () => {
    const s = setup(false);
    const { refs, lead, threadId } = await chat();
    await expect(s.tool.preview({ auth: agent, refs, threadId }, { lead, text: 'hello there' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(JSON.stringify(s.prisma.lead.findFirst.mock.calls[0][0])).toContain('"assignedToId":"agent-1"');
    expect(s.notes.add).not.toHaveBeenCalled();
  });

  it('takes a lead ref, never an id', () => {
    const s = setup();
    expect(s.tool.input.safeParse({ lead: LEAD, text: 'hello there' }).success).toBe(false);
  });
});

describe('knowledge_add', () => {
  function setup() {
    const knowledge = { check: vi.fn(async (_o: string, raw: { title: string; body: string }) => ({ entry: raw, replaced: raw.title === 'Commission' ? '3%.' : null, next: [] })) };
    const suggestions = {
      addFact: vi.fn(async (_a: AuthContext, raw: { title: string }) => ({ title: raw.title, replaced: false, warning: null })),
      suggest: vi.fn(async (_a: AuthContext, raw: { title: string }) => ({ title: raw.title, alreadyWaiting: false })),
    };
    const [tool] = knowledgeTools(knowledge as any, suggestions as any) as WriteTool[];
    return { knowledge, suggestions, tool };
  }
  const ctx = (auth: AuthContext) => ({ auth, refs: fakeRefs(), threadId: 't-1' });

  it('gives someone who may edit Knowledge a card that adds the fact, or updates the one with its title', async () => {
    const s = setup();
    expect(await s.tool.preview(ctx(owner), { title: 'Lenders', answer: 'First Lake Mortgage.' })).toMatchObject({
      title: 'Add to office Knowledge',
      changes: [{ field: 'Lenders', from: null, to: 'First Lake Mortgage.' }],
    });
    expect(await s.tool.preview(ctx(owner), { title: 'Commission', answer: '2.5%.' })).toMatchObject({
      title: 'Update office Knowledge',
      changes: [{ field: 'Commission', from: '3%.', to: '2.5%.' }],
    });
    expect(await s.tool.run(ctx(owner), { title: 'Lenders', answer: 'First Lake Mortgage.' })).toEqual({ added: 'Lenders' });
    expect(s.suggestions.suggest).not.toHaveBeenCalled();
  });

  it("turns anyone else's card into a suggestion for an owner, and adds nothing", async () => {
    const s = setup();
    const card = await s.tool.preview(ctx(agent), { title: 'Lenders', answer: 'First Lake Mortgage.' });
    expect(card).toMatchObject({ title: 'Suggest for office Knowledge', summary: expect.stringContaining('goes to an owner') });
    expect(s.knowledge.check).not.toHaveBeenCalled();
    expect(await s.tool.run(ctx(agent), { title: 'Lenders', answer: 'First Lake Mortgage.' })).toEqual({ suggested: 'Lenders', waitingForOwner: true });
    expect(s.suggestions.addFact).not.toHaveBeenCalled();
  });

  it('keeps a title and an answer to what the AI can carry', () => {
    const s = setup();
    expect(s.tool.input.safeParse({ title: 'x'.repeat(81), answer: 'ok ok' }).success).toBe(false);
    expect(s.tool.input.safeParse({ title: 'Lenders', answer: 'x'.repeat(401) }).success).toBe(false);
  });
});
