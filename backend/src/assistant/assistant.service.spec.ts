import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import type { AssistantEvent } from './assistant-orchestrator.service';
import { AssistantService } from './assistant.service';

const auth: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: [] };

function setup(
  opts: {
    awaitingResults?: boolean;
    abortWith?: 'timeout' | 'stopped';
    officeEnabled?: boolean;
    endedJobs?: object[];
    denied?: string[];
    ownerOnly?: string[];
    knowledge?: unknown;
    sentContext?: unknown;
    /** The chat is past the size where it is summarized first; whether the notes get written. */
    summarize?: boolean;
    /** The user's memory block this chat has not had yet. */
    memoryBlock?: string;
    /** Tools the office's plan does not include. */
    plan?: string[];
  } = {},
) {
  const controller = new AbortController();
  const lock = { release: vi.fn(async () => undefined) };
  const turn = { signal: controller.signal, dispose: vi.fn() };
  const limits = {
    consume: vi.fn(async () => undefined),
    lockThread: vi.fn(async () => lock),
    turnSignal: vi.fn(async () => turn),
    requestStop: vi.fn(async () => undefined),
  };
  const threads = {
    create: vi.fn(async () => ({ id: 'thread-1', title: 'Hot leads', messageCount: 0 })),
    require: vi.fn(async (a: AuthContext, id: string) => {
      if (a.userId !== 'user-1') throw new AppError('NOT_FOUND', 'No such chat.');
      return { id, title: 'Hot leads', messageCount: 4 };
    }),
    append: vi.fn(async () => ({ id: 'msg-1' })),
  };
  const actions = {
    closeOpenCalls: vi.fn(async () => false),
    awaitingResults: vi.fn(async () => opts.awaitingResults ?? false),
    bulkProgress: vi.fn(async () => ({ status: 'done', total: 12, done: 10, skipped: 1, failed: 1, notAttempted: 0, pending: 0, problems: [] })),
  };
  const prisma = {
    user: { findFirst: vi.fn(async () => ({ firstName: 'Sarah', lastName: 'Owens', email: 's@x.test', timezone: 'America/Chicago' })) },
    // Only "lead-kevin" is visible to this user.
    lead: { findFirst: vi.fn(async ({ where }: any) => (JSON.stringify(where).includes('lead-kevin') ? { id: 'lead-kevin', firstName: 'Kevin', lastName: 'Brown' } : null)) },
    assistantAction: { findMany: vi.fn(async () => opts.endedJobs ?? []), update: vi.fn(async () => ({})) },
    organizationSetting: { findUnique: vi.fn(async () => ({ knowledge: opts.knowledge ?? null })) },
    assistantThread: { findFirst: vi.fn(async () => ({ sentContext: opts.sentContext ?? null })), update: vi.fn(async () => ({})) },
  };
  const orchestrator = {
    run: vi.fn(async () => {
      if (opts.abortWith) controller.abort(opts.abortWith);
    }),
  };
  const order: string[] = [];
  const compactor = {
    due: vi.fn(async () => opts.summarize !== undefined),
    compact: vi.fn(async () => {
      order.push('summarized');
      return opts.summarize ?? false;
    }),
  };
  threads.append.mockImplementation(async () => {
    order.push('message saved');
    return { id: 'msg-1' };
  });
  const service = new AssistantService(
    { enabled: true } as any,
    prisma as any,
    { assertFeature: vi.fn(async () => undefined) } as any,
    limits as any,
    { assertWithinBudget: vi.fn(async () => undefined) } as any,
    threads as any,
    actions as any,
    orchestrator as any,
    { forThread: () => ({ issue: vi.fn(async (kind: string, ids: string[]) => new Map(ids.map((id) => [id, kind === 'lead' ? 'L3' : 'U1']))) }) } as any,
    { get: vi.fn(async () => ({ enabled: opts.officeEnabled ?? true, monthlyLimitUsd: null, voiceEnabled: true })) } as any,
    { deniedFor: vi.fn(async () => ({ owner: opts.ownerOnly ?? [], role: opts.denied ?? [], plan: opts.plan ?? [] })) } as any,
    compactor as any,
    {
      forChat: vi.fn(async (_auth: unknown, sent: unknown) =>
        opts.memoryBlock && !sent ? { block: opts.memoryBlock, sent: { hash: 'm1', ids: ['mem-1'] } } : null,
      ),
    } as any,
    { crmLine: vi.fn(async () => 'HubSpot holds the copy') } as any,
  );
  const events: AssistantEvent[] = [];
  const stream = { send: (e: AssistantEvent) => events.push(e) };
  return { service, limits, lock, turn, threads, actions, orchestrator, events, stream, prisma, compactor, order };
}

describe('AssistantService: the office switch', () => {
  it('refuses a new message once an owner has turned the assistant off for the office', async () => {
    const s = setup({ officeEnabled: false });
    await expect(s.service.send(auth, { text: 'Hi' } as any, s.stream as any)).rejects.toMatchObject({ code: 'ASSISTANT_OFF_FOR_OFFICE' });
    expect(s.threads.create).not.toHaveBeenCalled();
  });
});

describe('AssistantService: finished bulk jobs', () => {
  it('tells the model once, in the next message, how a background job ended', async () => {
    const s = setup({ endedJobs: [{ id: 'a1', preview: { title: 'Assign 12 leads to Priya Shah' }, result: { started: true } }] });
    await s.service.send(auth, { text: 'Done?', threadId: 'thread-1' } as any, s.stream as any);
    const context = (s.threads.append.mock.calls[0] as any[])[2].content[0].text;
    expect(context).toContain('Finished in the background: Assign 12 leads to Priya Shah: finished. 10 done, 1 skipped, 1 failed.');
    expect(s.prisma.assistantAction.update).toHaveBeenCalledWith({ where: { id: 'a1' }, data: { result: { started: true, reported: true } } });
    // Asked without a JSON filter: one on a key that is not there yet matches nothing.
    expect((s.prisma.assistantAction.findMany.mock.calls[0] as any[])[0].where).not.toHaveProperty('NOT');
  });

  it('does not tell it twice, and also tells a job that has no result yet', async () => {
    const s = setup({
      endedJobs: [
        { id: 'a1', preview: { title: 'Assign 12 leads to Priya Shah' }, result: { started: true, reported: true } },
        { id: 'a2', preview: { title: 'Pause outreach for 30 leads' }, result: null },
      ],
    });
    await s.service.send(auth, { text: 'Done?', threadId: 'thread-1' } as any, s.stream as any);
    const context = (s.threads.append.mock.calls[0] as any[])[2].content[0].text;
    expect(context).not.toContain('Assign 12 leads');
    expect(context).toContain('Pause outreach for 30 leads: finished.');
    expect(s.prisma.assistantAction.update).toHaveBeenCalledTimes(1);
    expect(s.prisma.assistantAction.update).toHaveBeenCalledWith({ where: { id: 'a2' }, data: { result: { reported: true } } });
  });
});

describe('AssistantService: a long chat', () => {
  it('writes its notes first, as a step the dock shows, then saves the new message after them', async () => {
    const s = setup({ summarize: true });
    await s.service.send(auth, { text: 'And the second one?', threadId: 'thread-1' } as any, s.stream as any);
    expect(s.compactor.compact).toHaveBeenCalledWith(auth, 'thread-1', s.turn.signal);
    expect(s.order).toEqual(['summarized', 'message saved']);
    expect(s.events.slice(0, 2)).toEqual([
      { type: 'tool.started', toolUseId: 'chat_summary', tool: 'chat_summary', label: 'Summarizing the earlier messages' },
      { type: 'tool.finished', toolUseId: 'chat_summary', tool: 'chat_summary', ok: true },
    ]);
    expect(s.orchestrator.run).toHaveBeenCalled();
  });

  it('carries on with the whole chat when the notes cannot be written', async () => {
    const s = setup({ summarize: false });
    await s.service.send(auth, { text: 'And the second one?', threadId: 'thread-1' } as any, s.stream as any);
    expect(s.events[1]).toMatchObject({ type: 'tool.finished', ok: false });
    expect(s.threads.append).toHaveBeenCalled();
    expect(s.orchestrator.run).toHaveBeenCalled();
  });

  it('does nothing extra for a chat that is not long, or a new one', async () => {
    const s = setup();
    await s.service.send(auth, { text: 'Hi', threadId: 'thread-1' } as any, s.stream as any);
    await s.service.send(auth, { text: 'Hi' } as any, s.stream as any);
    expect(s.compactor.due).toHaveBeenCalledTimes(1);
    expect(s.compactor.compact).not.toHaveBeenCalled();
    expect(s.events.some((e) => e.type === 'tool.started')).toBe(false);
  });
});

describe('AssistantService.send', () => {
  it('stores the message with its context block and runs the turn', async () => {
    const s = setup();
    await s.service.send(auth, { text: 'Which hot leads came in today?', threadId: 'thread-1' } as any, s.stream as any);
    expect(s.threads.append).toHaveBeenCalledWith('org-1', 'thread-1', expect.objectContaining({ role: 'user', text: 'Which hot leads came in today?' }));
    const content = (s.threads.append.mock.calls[0] as any[])[2].content;
    expect(content[0].text).toContain("user's time zone: America/Chicago");
    // The model knows the user by their ref in this chat, never by their id.
    expect(content[0].text).toContain('User: Sarah Owens (U1)');
    expect(content[0].text).not.toContain('user-1');
    expect(s.orchestrator.run).toHaveBeenCalledWith(auth, 'thread-1', expect.any(Function), s.turn.signal);
    expect(s.lock.release).toHaveBeenCalled();
    expect(s.turn.dispose).toHaveBeenCalled();
  });

  it('names the lead open on screen with its ref, so "this lead" needs no look-up', async () => {
    const s = setup();
    await s.service.send(auth, { text: 'Pause this lead', threadId: 'thread-1', leadId: 'lead-kevin' } as any, s.stream as any);
    const context = (s.threads.append.mock.calls[0] as any[])[2].content[0].text;
    expect(context).toContain('Lead open on screen: Kevin Brown (L3)');
    expect(context).not.toContain('lead-kevin');
  });

  it("sends the office's Knowledge facts once, and remembers that it did", async () => {
    const facts = [{ title: 'Do you handle rentals?', body: 'No, buyers and sellers only.' }];
    const first = setup({ knowledge: facts });
    await first.service.send(auth, { text: 'Do we do rentals?', threadId: 'thread-1' } as any, first.stream as any);
    const content = (first.threads.append.mock.calls[0] as any[])[2].content;
    expect(content.map((b: { text: string }) => b.text.split('\n')[0])).toEqual([expect.stringContaining('<context>'), '<office_knowledge>', 'Do we do rentals?']);
    expect(content[1].text).toContain('O1. Do you handle rentals?: No, buyers and sellers only.');
    const saved = (first.prisma.assistantThread.update.mock.calls[0] as any[])[0];
    expect(saved).toMatchObject({ where: { id: 'thread-1', orgId: 'org-1' }, data: { sentContext: { knowledge: { titles: ['Do you handle rentals?'] } } } });

    // The next message in the same chat, facts unchanged: nothing is sent again.
    const sentContext = saved.data.sentContext;
    const again = setup({ knowledge: facts, sentContext });
    await again.service.send(auth, { text: 'And commercial?', threadId: 'thread-1' } as any, again.stream as any);
    expect((again.threads.append.mock.calls[0] as any[])[2].content).toHaveLength(2);
    expect(again.prisma.assistantThread.update).not.toHaveBeenCalled();

    // The owner changed a fact: the new list goes in, saying it replaces the old one.
    const changed = setup({ knowledge: [{ ...facts[0], body: 'Yes, from January.' }], sentContext });
    await changed.service.send(auth, { text: 'Rentals?', threadId: 'thread-1' } as any, changed.stream as any);
    const block = (changed.threads.append.mock.calls[0] as any[])[2].content[1].text;
    expect(block).toContain('This list replaces the earlier one in this chat.');
    expect(block).toContain('Yes, from January.');
  });

  it("sends the user's own memory once, after the office facts, and records it with them", async () => {
    const facts = [{ title: 'Do you handle rentals?', body: 'No.' }];
    const s = setup({ knowledge: facts, memoryBlock: '<my_memory>\nP1. Prefers short answers\n</my_memory>' });
    await s.service.send(auth, { text: 'Rentals?', threadId: 'thread-1' } as any, s.stream as any);
    const content = (s.threads.append.mock.calls[0] as any[])[2].content;
    expect(content.map((b: { text: string }) => b.text.split('\n')[0])).toEqual([expect.stringContaining('<context>'), '<office_knowledge>', '<my_memory>', 'Rentals?']);
    const saved = (s.prisma.assistantThread.update.mock.calls[0] as any[])[0].data.sentContext;
    expect(saved).toMatchObject({ knowledge: { titles: ['Do you handle rentals?'] }, memory: { hash: 'm1', ids: ['mem-1'] } });
  });

  it('says nothing about an open lead the user cannot see', async () => {
    const s = setup();
    await s.service.send(auth, { text: 'Pause this lead', threadId: 'thread-1', leadId: 'lead-hidden' } as any, s.stream as any);
    const context = (s.threads.append.mock.calls[0] as any[])[2].content[0].text;
    expect(context).not.toContain('Lead open on screen');
    expect(context).not.toContain('lead-hidden');
  });

  it("names the tools the user's role does not allow, and says nothing when every tool is theirs", async () => {
    const agent = setup({ ownerOnly: ['lead_assign', 'leads_assign'], denied: ['knowledge_add'] });
    await agent.service.send(auth, { text: 'Give Kevin to Beth', threadId: 'thread-1' } as any, agent.stream as any);
    const agentContext = (agent.threads.append.mock.calls[0] as any[])[2].content[0].text;
    // Kept apart, so nobody is told to ask for a permission that no role can be given.
    expect(agentContext).toContain('Tools only an owner can use: lead_assign, leads_assign');
    expect(agentContext).toContain("Tools this user's role does not allow: knowledge_add");

    const owner = setup();
    await owner.service.send(auth, { text: 'Give Kevin to Beth', threadId: 'thread-1' } as any, owner.stream as any);
    expect((owner.threads.append.mock.calls[0] as any[])[2].content[0].text).not.toContain('does not allow');
    expect((owner.threads.append.mock.calls[0] as any[])[2].content[0].text).not.toContain('only an owner');
    expect((owner.threads.append.mock.calls[0] as any[])[2].content[0].text).not.toContain('plan does not include');
  });

  it('tells the model with every message how the CRM stands', async () => {
    const s = setup();
    await s.service.send(auth, { text: "Update Maria's phone in HubSpot", threadId: 'thread-1' } as any, s.stream as any);
    expect((s.threads.append.mock.calls[0] as any[])[2].content[0].text).toContain('CRM: HubSpot holds the copy');
  });

  it("names the tools the office's plan does not include, apart from the role's", async () => {
    const s = setup({ plan: ['crm_contact_get', 'crm_contact_search'] });
    await s.service.send(auth, { text: 'Show the HubSpot record', threadId: 'thread-1' } as any, s.stream as any);
    const context = (s.threads.append.mock.calls[0] as any[])[2].content[0].text;
    expect(context).toContain("Tools this office's plan does not include: crm_contact_get, crm_contact_search");
    expect(context).not.toContain('role does not allow');
  });

  it('refuses a new message while the chat still ends in a step with no result, instead of breaking the history', async () => {
    const s = setup({ awaitingResults: true });
    await expect(s.service.send(auth, { text: 'hello', threadId: 'thread-1' } as any, s.stream as any)).rejects.toMatchObject({
      code: 'ASSISTANT_BUSY',
    });
    expect(s.threads.append).not.toHaveBeenCalled();
    expect(s.orchestrator.run).not.toHaveBeenCalled();
    // The chat is not left locked.
    expect(s.lock.release).toHaveBeenCalled();
    expect(s.turn.dispose).toHaveBeenCalled();
  });

  it('tells the user when the turn hit the time limit', async () => {
    const s = setup({ abortWith: 'timeout' });
    await s.service.send(auth, { text: 'hello', threadId: 'thread-1' } as any, s.stream as any);
    expect(s.events).toContainEqual(expect.objectContaining({ type: 'error', code: 'ASSISTANT_TIMEOUT' }));
    expect(s.events.at(-1)).toEqual({ type: 'done', awaitingConfirmation: false });
  });

  it('closes the stream without an error when the user pressed Stop', async () => {
    const s = setup({ abortWith: 'stopped' });
    await s.service.send(auth, { text: 'hello', threadId: 'thread-1' } as any, s.stream as any);
    expect(s.events.some((e) => e.type === 'error')).toBe(false);
    expect(s.events.at(-1)).toEqual({ type: 'done', awaitingConfirmation: false });
  });
});

describe('AssistantService.stop', () => {
  it("asks the running turn to stop in the user's own chat", async () => {
    const s = setup();
    await s.service.stop(auth, 'thread-1');
    expect(s.limits.requestStop).toHaveBeenCalledWith('thread-1');
  });

  it("cannot stop someone else's chat", async () => {
    const s = setup();
    await expect(s.service.stop({ ...auth, userId: 'user-2' }, 'thread-1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(s.limits.requestStop).not.toHaveBeenCalled();
  });
});
