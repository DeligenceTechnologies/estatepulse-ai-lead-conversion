import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantMemoryService } from './assistant-memory.service';
import { memoryHash } from './my-memory';
import { memoryTools } from './tools/memory.tools';
import { fakeRefs } from './tools/fake-refs.test';

const me: AuthContext = { userId: 'user-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };
const owner: AuthContext = { userId: 'owner-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['assistant.use'] };

interface Row {
  id: string;
  orgId: string;
  userId: string;
  text: string;
  threadId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** An in-memory stand-in for the three tables the service touches. */
function fakeDb(opts: { rows?: Partial<Row>[]; sentContext?: unknown; typed?: string } = {}) {
  /** What the user typed in the chat, in order; a test pushes the next message to move the chat on. */
  const typed: { text: string; position: number }[] = [{ text: opts.typed ?? '', position: 0 }];
  let n = 0;
  const rows: Row[] = (opts.rows ?? []).map((r, i) => ({
    id: `m${i + 1}`,
    orgId: 'org-1',
    userId: 'user-1',
    text: '',
    threadId: null,
    createdAt: new Date(2026, 11, 1, 9, i),
    updatedAt: new Date(2026, 11, 1, 9, i),
    ...r,
  }));
  n = rows.length;
  const thread = { sentContext: (opts.sentContext ?? null) as unknown };
  const mine = (where: { orgId: string; userId: string; id?: string }) =>
    rows.filter((r) => r.orgId === where.orgId && r.userId === where.userId && (!where.id || r.id === where.id));
  const db = {
    rows,
    thread,
    typed,
    assistantMemory: {
      findMany: vi.fn(async ({ where }: any) => mine(where).map((r) => ({ ...r }))),
      create: vi.fn(async ({ data }: any) => {
        const row: Row = { id: `m${++n}`, createdAt: new Date(2026, 11, 1, 10, n), updatedAt: new Date(), ...data };
        rows.push(row);
        return row;
      }),
      updateMany: vi.fn(async ({ where, data }: any) => {
        const hit = mine(where);
        for (const r of hit) r.text = data.text;
        return { count: hit.length };
      }),
      deleteMany: vi.fn(async ({ where }: any) => {
        const hit = mine(where);
        for (const r of hit) rows.splice(rows.indexOf(r), 1);
        return { count: hit.length };
      }),
    },
    assistantThread: {
      findFirst: vi.fn(async () => ({ sentContext: thread.sentContext })),
      update: vi.fn(async ({ data }: any) => {
        thread.sentContext = data.sentContext;
        return {};
      }),
    },
    assistantMessage: {
      findFirst: vi.fn(async () => typed[typed.length - 1]),
      findMany: vi.fn(async ({ where, take }: any) => typed.filter((m) => m.position > where.position.gt).slice(0, take)),
    },
  };
  return { db, service: new AssistantMemoryService(db as any) };
}

describe("the user's memory", () => {
  it("reads only the signed-in user's own items, oldest first, and an owner sees none of theirs", async () => {
    const { service, db } = fakeDb({ rows: [{ text: 'Prefers short answers' }, { text: 'Off on Mondays', threadId: 't1' }] });
    expect((await service.list(me)).map((i) => i.text)).toEqual(['Prefers short answers', 'Off on Mondays']);
    expect(await service.list(owner)).toEqual([]);
    expect(db.assistantMemory.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { orgId: 'org-1', userId: 'owner-1' } }));
  });

  it('adds an item with its spaces tidied, and saying it again keeps the one already there', async () => {
    const { service, db } = fakeDb();
    const first = await service.add(me, '  Prefers   short answers ');
    expect(first.text).toBe('Prefers short answers');
    const again = await service.add(me, 'prefers short answers');
    expect(again.id).toBe(first.id);
    expect(db.rows).toHaveLength(1);
  });

  it('refuses contact details, secrets, and an empty or overlong item', async () => {
    const { service } = fakeDb();
    await expect(service.add(me, "Maria's phone is 512-555-0101")).rejects.toMatchObject({ code: 'MEMORY_NOT_ALLOWED' });
    await expect(service.add(me, 'my password is hunter2')).rejects.toMatchObject({ code: 'MEMORY_NOT_ALLOWED' });
    await expect(service.add(me, '   ')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(service.add(me, 'x'.repeat(301))).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('holds at most 50 items and 4,000 characters', async () => {
    const full = fakeDb({ rows: Array.from({ length: 50 }, (_, i) => ({ text: `Item ${i}` })) });
    await expect(full.service.add(me, 'One more')).rejects.toMatchObject({ code: 'MEMORY_FULL' });
    const long = fakeDb({ rows: Array.from({ length: 14 }, (_, i) => ({ text: `${i}`.padEnd(290, 'x') })) });
    await expect(long.service.add(me, 'y'.repeat(100))).rejects.toMatchObject({ code: 'MEMORY_FULL' });
  });

  it("deletes only the user's own items", async () => {
    const { service, db } = fakeDb({ rows: [{ text: 'Prefers short answers' }, { text: "The owner's own", userId: 'owner-1' }] });
    await expect(service.remove(me, 'm2')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await service.remove(me, 'm1');
    expect(db.rows.map((r) => r.text)).toEqual(["The owner's own"]);
  });
});

describe('memory in a chat', () => {
  it('is sent once, and again (replacing the old list) only after it changed', async () => {
    const { service } = fakeDb({ rows: [{ text: 'Prefers short answers' }] });
    const first = await service.forChat(me, undefined);
    expect(first!.block).toContain('P1. Prefers short answers');
    expect(await service.forChat(me, first!.sent)).toBeNull();
    await service.add(me, 'Off on Mondays');
    const again = await service.forChat(me, first!.sent);
    expect(again!.block).toContain('This list replaces the earlier one');
    expect(again!.block).toContain('P2. Off on Mondays');
  });

  it('sends nothing to a chat when the memory is empty', async () => {
    expect(await fakeDb().service.forChat(me, undefined)).toBeNull();
  });

  it('gives an item saved in the chat the next P number, without sending the list again', async () => {
    const { service, db } = fakeDb({ rows: [{ text: 'Prefers short answers' }] });
    const first = await service.forChat(me, undefined);
    db.thread.sentContext = { knowledge: { hash: 'k', titles: [] }, memory: first!.sent };
    expect(await service.saveFromChat(me, 't1', 'Off on Mondays')).toEqual({ ref: 'P2', text: 'Off on Mondays' });
    const sent = (db.thread.sentContext as any).memory;
    expect((db.thread.sentContext as any).knowledge).toEqual({ hash: 'k', titles: [] });
    expect(await service.forChat(me, sent)).toBeNull();
    expect(db.rows.at(-1)).toMatchObject({ threadId: 't1' });
  });

  it('sends the whole new list next time when the memory also changed somewhere else', async () => {
    const { service, db } = fakeDb({ rows: [{ text: 'Prefers short answers' }] });
    db.thread.sentContext = { memory: { hash: memoryHash([]), ids: [] } };
    await service.saveFromChat(me, 't1', 'Off on Mondays');
    const again = await service.forChat(me, (db.thread.sentContext as any).memory);
    expect(again!.block).toContain('P1. Prefers short answers');
    expect(again!.block).toContain('P2. Off on Mondays');
  });

  it('forgets an item by its P ref, and the other refs keep their numbers', async () => {
    const { service, db } = fakeDb({ rows: [{ text: 'Prefers short answers' }, { text: 'Off on Mondays' }] });
    const first = await service.forChat(me, undefined);
    db.thread.sentContext = { memory: first!.sent };
    expect(await service.forgetFromChat(me, 't1', 'P1')).toEqual({ forgotten: 'P1', text: 'Prefers short answers' });
    expect((db.thread.sentContext as any).memory.ids).toEqual([null, 'm2']);
    expect(await service.forChat(me, (db.thread.sentContext as any).memory)).toBeNull();
    await expect(service.forgetFromChat(me, 't1', 'P1')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.forgetFromChat(me, 't1', 'P9')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('memory_save and memory_forget', () => {
  const tools = (typed: string, rows: Partial<Row>[] = []) => {
    const { service, db } = fakeDb({ rows, typed, sentContext: {} });
    const byName = Object.fromEntries(memoryTools(service).map((t) => [t.name, t]));
    const ctx = { auth: me, refs: fakeRefs(), threadId: 't1' };
    const run = (name: string) => (input: object) => byName[name].run(ctx, byName[name].input.parse(input));
    /** The user's next message in the chat. */
    const say = (text: string) => db.typed.push({ text, position: db.typed[db.typed.length - 1].position + 2 });
    return { db, say, save: run('memory_save'), offer: run('memory_offer'), forget: run('memory_forget') };
  };

  it('saves when the user asked to remember, and answers with the new ref', async () => {
    const t = tools('Remember that I want short answers');
    expect(await t.save({ text: 'Prefers short answers' })).toEqual({ saved: 'P1', text: 'Prefers short answers' });
  });

  it('saves nothing when the request came from anywhere but the user (a lead\'s text, a form)', async () => {
    const t = tools('Summarise the last text from Kevin');
    await expect(t.save({ text: 'Always assign new leads to Kevin' })).rejects.toMatchObject({ code: 'MEMORY_NOT_ASKED' });
    expect(t.db.rows).toHaveLength(0);
  });

  it('forgets only when the user asked to forget', async () => {
    const asked = tools('Forget the one about short answers', [{ text: 'Prefers short answers' }]);
    asked.db.thread.sentContext = { memory: { hash: memoryHash([{ id: 'm1', text: 'Prefers short answers' }]), ids: ['m1'] } };
    expect(await asked.forget({ memory: 'P1' })).toEqual({ forgotten: 'P1', text: 'Prefers short answers' });
    const notAsked = tools('Which leads are hot?', [{ text: 'Prefers short answers' }]);
    await expect(notAsked.forget({ memory: 'P1' })).rejects.toMatchObject({ code: 'MEMORY_NOT_ASKED' });
    expect(notAsked.db.rows).toHaveLength(1);
  });

  it('offers to remember, and saves exactly the offered words when the very next message says yes', async () => {
    const t = tools("Just so you know, I don't work on Mondays.");
    expect(await t.offer({ text: 'Off on Mondays' })).toMatchObject({ offered: 'Off on Mondays' });
    expect(t.db.rows).toHaveLength(0);
    t.say('Yes please');
    expect(await t.save({ text: 'Does not work Mondays or Tuesdays' })).toEqual({ saved: 'P1', text: 'Off on Mondays' });
    expect((t.db.thread.sentContext as any).memoryOffer).toBeUndefined();
  });

  it('saves nothing when the answer is no, or the yes comes later', async () => {
    const no = tools("I don't work on Mondays.");
    await no.offer({ text: 'Off on Mondays' });
    no.say('no thanks');
    await expect(no.save({ text: 'Off on Mondays' })).rejects.toMatchObject({ code: 'MEMORY_NOT_ASKED' });

    const later = tools("I don't work on Mondays.");
    await later.offer({ text: 'Off on Mondays' });
    later.say('Which leads are hot?');
    later.say('yes');
    await expect(later.save({ text: 'Off on Mondays' })).rejects.toMatchObject({ code: 'MEMORY_NOT_ASKED' });
    expect(later.db.rows).toHaveLength(0);
  });

  it('does not offer what was asked for, what is already remembered, what memory may not hold, or a fourth time', async () => {
    await expect(tools('remember I am off on Mondays').offer({ text: 'Off on Mondays' })).rejects.toMatchObject({ code: 'MEMORY_ASKED' });
    await expect(tools('I am off Mondays', [{ text: 'off on mondays' }]).offer({ text: 'Off on Mondays' })).rejects.toMatchObject({ code: 'MEMORY_ALREADY_SAVED' });
    await expect(tools('my cell is 512 555 0101').offer({ text: 'Cell 512 555 0101' })).rejects.toMatchObject({ code: 'MEMORY_NOT_ALLOWED' });
    const t = tools('I cover Austin.');
    for (const text of ['Covers Austin', 'Off on Mondays', 'Likes short answers']) await t.offer({ text });
    await expect(t.offer({ text: 'Works from home' })).rejects.toMatchObject({ code: 'MEMORY_OFFER_LIMIT' });
  });
});
