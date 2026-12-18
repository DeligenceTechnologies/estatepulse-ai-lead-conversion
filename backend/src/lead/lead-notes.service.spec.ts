import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { MAX_NOTES_PER_LEAD } from './lead-notes';
import { LeadNotesService } from './lead-notes.service';

const ORG = 'org-1';
const LEAD = 'lead-1';
const owner: AuthContext = { userId: 'owner-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['dashboard.view', 'lead.view', 'call.view', 'conversation.view', 'appointment.view', 'duplicate.view', 'lead.edit', 'lead.outreach', 'duplicate.merge'] };
/** A default agent: no lead permissions, sees only their own leads. */
const agent: AuthContext = { userId: 'agent-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

const row = (over: Record<string, unknown> = {}) => ({
  id: 'note-1',
  body: 'Prefers texts',
  source: 'app',
  createdAt: new Date('2026-12-01T10:00:00Z'),
  authorId: 'agent-1',
  author: { firstName: 'Priya', lastName: 'Shah', email: 'priya@x.test' },
  ...over,
});

function setup(opts: { visible?: boolean; count?: number; note?: { authorId: string | null } | null } = {}) {
  const prisma = {
    lead: { findFirst: vi.fn(async (_q: unknown) => (opts.visible === false ? null : { id: LEAD })) },
    leadNote: {
      findMany: vi.fn(async () => [row()]),
      count: vi.fn(async () => opts.count ?? 0),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => row({ body: data.body, source: data.source, authorId: data.authorId })),
      findFirst: vi.fn(async () => (opts.note === undefined ? { authorId: 'agent-1' } : opts.note)),
      deleteMany: vi.fn(async () => ({ count: 1 })),
    },
  };
  return { prisma, service: new LeadNotesService(prisma as any) };
}

describe('team notes on a lead', () => {
  it("checks an agent can see the lead: only the leads assigned to them", async () => {
    const s = setup();
    await s.service.list(agent, LEAD);
    expect(s.prisma.lead.findFirst.mock.calls[0][0]).toMatchObject({ where: { id: LEAD, orgId: ORG, assignedToId: 'agent-1' } });
  });

  it('is not found on a lead the user cannot see, and nothing is written', async () => {
    const s = setup({ visible: false });
    await expect(s.service.add(agent, LEAD, 'hi there')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(s.prisma.leadNote.create).not.toHaveBeenCalled();
  });

  it('saves the note cleaned, with the writer and where it came from', async () => {
    const s = setup();
    const note = await s.service.add(agent, LEAD, '  Prefers texts\r\nafter 5pm ', 'assistant');
    expect(s.prisma.leadNote.create.mock.calls[0][0].data).toEqual({ orgId: ORG, leadId: LEAD, authorId: 'agent-1', body: 'Prefers texts\nafter 5pm', source: 'assistant' });
    expect(note).toMatchObject({ body: 'Prefers texts\nafter 5pm', source: 'assistant', author: { id: 'agent-1', name: 'Priya Shah' }, canDelete: true });
  });

  it('refuses an empty note, one that is too long, and one past the per-lead limit', async () => {
    await expect(setup().service.add(agent, LEAD, '   ')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setup().service.add(agent, LEAD, 'x'.repeat(501))).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(setup({ count: MAX_NOTES_PER_LEAD }).service.add(agent, LEAD, 'one more')).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('lets the writer remove their note, and someone who may edit leads remove any', async () => {
    await setup().service.remove(agent, LEAD, 'note-1');
    const s = setup({ note: { authorId: 'agent-2' } });
    await s.service.remove(owner, LEAD, 'note-1');
    expect(s.prisma.leadNote.deleteMany).toHaveBeenCalledWith({ where: { id: 'note-1', orgId: ORG } });
  });

  it("does not let an agent remove someone else's note", async () => {
    const s = setup({ note: { authorId: 'agent-2' } });
    await expect(s.service.remove(agent, LEAD, 'note-1')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(s.prisma.leadNote.deleteMany).not.toHaveBeenCalled();
  });

  it('says who wrote each note, or that they left, and whether the viewer may remove it', async () => {
    const s = setup();
    s.prisma.leadNote.findMany.mockResolvedValueOnce([row(), row({ id: 'note-2', authorId: null, author: null })]);
    const notes = await s.service.list({ ...agent, userId: 'agent-9' }, LEAD);
    expect(notes.map((n) => [n.author?.name ?? null, n.canDelete])).toEqual([
      ['Priya Shah', false],
      [null, false],
    ]);
  });
});
