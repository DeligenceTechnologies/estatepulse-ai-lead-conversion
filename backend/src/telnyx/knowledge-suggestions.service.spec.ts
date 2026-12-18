import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { KnowledgeService } from './knowledge.service';
import { MAX_PENDING, KnowledgeSuggestionsService } from './knowledge-suggestions.service';
import { ASSISTANT_NOT_UPDATED } from './portal.controller';

const ORG = 'org-1';
const owner: AuthContext = { userId: 'owner-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['call_assistant.view', 'followup.view', 'call_assistant.edit', 'followup.create', 'followup.edit', 'followup.delete'] };
const agent: AuthContext = { userId: 'agent-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

const FACTS = [{ title: 'Areas served', body: 'Plano and Frisco.' }];

function setup(opts: { waiting?: { title: string; body: string }[]; pendingRow?: { title: string; body: string } | null; syncFails?: boolean } = {}) {
  let saved: unknown = FACTS;
  const prisma = {
    organizationSetting: {
      findUnique: vi.fn(async () => ({ knowledge: saved })),
      upsert: vi.fn(async ({ update }: { update: { knowledge: unknown } }) => {
        saved = update.knowledge;
      }),
    },
    knowledgeSuggestion: {
      findMany: vi.fn(async () => opts.waiting ?? []),
      create: vi.fn(async () => ({})),
      findFirst: vi.fn(async () => (opts.pendingRow === undefined ? { title: 'Lenders', body: 'First Lake Mortgage.' } : opts.pendingRow)),
      updateMany: vi.fn(async (_q: unknown) => ({ count: 1 })),
    },
  };
  const assistants = { syncKnowledge: vi.fn(async () => (opts.syncFails ? Promise.reject(new Error('down')) : undefined)) };
  const service = new KnowledgeSuggestionsService(prisma as any, new KnowledgeService(prisma as any), assistants as any);
  return { prisma, assistants, service, saved: () => saved };
}

describe('office Knowledge from Ask RealtyVA', () => {
  it('lets someone who may edit Knowledge add a fact at once, and writes it into the AI prompt', async () => {
    const s = setup();
    expect(await s.service.addFact(owner, { title: 'Lenders', body: 'First Lake Mortgage.' })).toEqual({ title: 'Lenders', replaced: false, warning: null });
    expect(s.saved()).toEqual([...FACTS, { title: 'Lenders', body: 'First Lake Mortgage.' }]);
    expect(s.assistants.syncKnowledge).toHaveBeenCalledWith(ORG);
  });

  it('keeps the save and warns when the AI prompt cannot be written now', async () => {
    const s = setup({ syncFails: true });
    expect((await s.service.addFact(owner, { title: 'areas served', body: 'Plano.' })).warning).toBe(ASSISTANT_NOT_UPDATED);
    expect(s.saved()).toEqual([{ title: 'Areas served', body: 'Plano.' }]);
  });

  it('refuses a direct add from someone whose role cannot edit Knowledge', async () => {
    const s = setup();
    await expect(s.service.addFact(agent, { title: 'Lenders', body: 'x y' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(s.prisma.organizationSetting.upsert).not.toHaveBeenCalled();
  });

  it("saves anyone else's fact as a suggestion, once", async () => {
    const s = setup();
    expect(await s.service.suggest(agent, { title: 'Lenders', body: 'First Lake Mortgage.' })).toEqual({ title: 'Lenders', alreadyWaiting: false });
    expect(s.prisma.knowledgeSuggestion.create).toHaveBeenCalledWith({ data: { orgId: ORG, title: 'Lenders', body: 'First Lake Mortgage.', suggestedById: 'agent-1' } });

    const again = setup({ waiting: [{ title: 'lenders', body: 'First Lake Mortgage.' }] });
    expect(await again.service.suggest(agent, { title: 'Lenders', body: 'First Lake Mortgage.' })).toEqual({ title: 'Lenders', alreadyWaiting: true });
    expect(again.prisma.knowledgeSuggestion.create).not.toHaveBeenCalled();
  });

  it('stops taking suggestions while too many are waiting', async () => {
    const s = setup({ waiting: Array.from({ length: MAX_PENDING }, (_, i) => ({ title: `T${i}`, body: 'b' })) });
    await expect(s.service.suggest(agent, { title: 'Lenders', body: 'x y' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('adds an approved suggestion to Knowledge and marks it approved by the owner', async () => {
    const s = setup();
    const r = await s.service.approve(owner, 'sug-1');
    expect(r.entries).toEqual([...FACTS, { title: 'Lenders', body: 'First Lake Mortgage.' }]);
    expect(s.prisma.knowledgeSuggestion.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: 'sug-1', orgId: ORG, status: 'pending' },
      data: { status: 'approved', decidedById: 'owner-1' },
    });
    expect(s.assistants.syncKnowledge).toHaveBeenCalled();
  });

  it('leaves a suggestion waiting when Knowledge is full', async () => {
    const s = setup({ pendingRow: { title: 'Big', body: 'b'.repeat(400) } });
    s.prisma.organizationSetting.findUnique.mockResolvedValue({ knowledge: Array.from({ length: 25 }, (_, i) => ({ title: `T${i}`, body: 'b' })) });
    await expect(s.service.approve(owner, 'sug-1')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(s.prisma.knowledgeSuggestion.updateMany).not.toHaveBeenCalled();
  });

  it('cannot approve or decline one that was already decided', async () => {
    await expect(setup({ pendingRow: null }).service.approve(owner, 'sug-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(setup({ pendingRow: null }).service.decline(owner, 'sug-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('lists what is waiting with who suggested it and the answer it would replace', async () => {
    const s = setup();
    s.prisma.knowledgeSuggestion.findMany.mockResolvedValueOnce([
      { id: 'sug-1', title: 'areas served', body: 'Plano, Frisco and Allen.', createdAt: new Date(), suggestedBy: { firstName: 'Priya', lastName: 'Shah', email: 'p@x.test' } },
    ] as any);
    expect(await s.service.pending(ORG)).toMatchObject([{ id: 'sug-1', suggestedBy: 'Priya Shah', replaces: 'Plano and Frisco.' }]);
  });
});
