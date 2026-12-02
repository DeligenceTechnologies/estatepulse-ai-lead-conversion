import { Inject, Injectable } from '@nestjs/common';
import { AssistantRole, type Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import {
  MAX_MEMORY_CHARS,
  MAX_MEMORY_ITEMS,
  MAX_MEMORY_TEXT,
  MAX_OFFERS_PER_CHAT,
  memoryHash,
  memoryProblem,
  memorySnapshot,
  myMemoryBlock,
  parseMemoryRef,
  saysYes,
  type MemoryItem,
  type SentMemory,
} from './my-memory';
import type { SentContext } from './office-knowledge';

const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();

/**
 * One user's memory, and nobody else's: every query is by the signed-in user's id. There is no screen
 * or route for it; the user manages it in chat ("remember…", "forget…", "what do you remember about
 * me?"), so an owner cannot read an agent's memory either.
 */
@Injectable()
export class AssistantMemoryService {
  constructor(@Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma) {}

  /** Oldest first: the order of the [P1] refs. */
  list(auth: AuthContext): Promise<MemoryItem[]> {
    return this.prisma.assistantMemory.findMany({
      where: { orgId: auth.organizationId, userId: auth.userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, text: true },
    });
  }

  /** Adds one item. Saying the same thing again returns the item already there. */
  async add(auth: AuthContext, text: string, threadId?: string): Promise<MemoryItem> {
    const value = this.check(text);
    const items = await this.list(auth);
    const same = items.find((i) => i.text.toLowerCase() === value.toLowerCase());
    if (same) return same;
    this.assertRoom(items, value);
    return this.prisma.assistantMemory.create({
      data: { orgId: auth.organizationId, userId: auth.userId, text: value, threadId: threadId ?? null },
      select: { id: true, text: true },
    });
  }

  async remove(auth: AuthContext, id: string): Promise<void> {
    const { count } = await this.prisma.assistantMemory.deleteMany({ where: { id, orgId: auth.organizationId, userId: auth.userId } });
    if (count === 0) throw new AppError('NOT_FOUND', 'That is not in your memory.');
  }

  /**
   * The <my_memory> block for this chat's next message, when the chat has not had the current list:
   * the first message, or after the user changed their memory somewhere else. Null otherwise.
   */
  async forChat(auth: AuthContext, sent: SentMemory | undefined): Promise<{ block: string; sent: SentMemory } | null> {
    const items = await this.list(auth);
    const now = memorySnapshot(items);
    if (sent?.hash === now.hash) return null;
    const block = myMemoryBlock(items, !!sent);
    return block ? { block, sent: now } : null;
  }

  /** What the user last typed in this chat: memory_save and memory_forget act only on their own words. */
  async lastTyped(auth: AuthContext, threadId: string): Promise<string> {
    return (await this.lastTypedRow(auth, threadId))?.text ?? '';
  }

  /**
   * Records an offer to remember something the user said without asking (memory_offer), so their
   * next message can say yes to exactly these words. Refuses what is already remembered, what memory
   * may not hold or has no room for, and more than MAX_OFFERS_PER_CHAT offers in one chat.
   */
  async offerFromChat(auth: AuthContext, threadId: string, text: string): Promise<{ text: string }> {
    const value = this.check(text);
    const [items, context, typed] = await Promise.all([this.list(auth), this.sentContext(auth, threadId), this.lastTypedRow(auth, threadId)]);
    if (items.some((i) => i.text.toLowerCase() === value.toLowerCase())) {
      throw new AppError('MEMORY_ALREADY_SAVED', 'That is already in their memory. Do not offer it.', undefined, 409);
    }
    const made = context.memoryOffers ?? 0;
    if (made >= MAX_OFFERS_PER_CHAT) {
      throw new AppError('MEMORY_OFFER_LIMIT', 'You have offered to remember enough in this chat. Do not offer more.', undefined, 409);
    }
    this.assertRoom(items, value);
    await this.saveContext(auth, threadId, { ...context, memoryOffer: { text: value, afterUser: typed?.position ?? -1 }, memoryOffers: made + 1 });
    return { text: value };
  }

  /**
   * The words of the chat's offer when the user's very next message said yes to it, else null. A
   * yes later on, or to anything else, does not count: an offer lasts one answer.
   */
  async acceptedOffer(auth: AuthContext, threadId: string): Promise<string | null> {
    const offer = (await this.sentContext(auth, threadId)).memoryOffer;
    if (!offer) return null;
    const since = await this.prisma.assistantMessage.findMany({
      where: { orgId: auth.organizationId, threadId, role: AssistantRole.user, text: { not: null }, position: { gt: offer.afterUser } },
      orderBy: { position: 'asc' },
      take: 2,
      select: { text: true },
    });
    return since.length === 1 && saysYes(since[0].text ?? '') ? offer.text : null;
  }

  private async lastTypedRow(auth: AuthContext, threadId: string): Promise<{ text: string; position: number } | null> {
    const last = await this.prisma.assistantMessage.findFirst({
      where: { orgId: auth.organizationId, threadId, role: AssistantRole.user, text: { not: null } },
      orderBy: { position: 'desc' },
      select: { text: true, position: true },
    });
    return last ? { text: last.text ?? '', position: last.position } : null;
  }

  /**
   * Saves from a chat, and gives the item the next P number in this chat. When the chat was up to
   * date, its list stays valid and is not sent again; when the memory had also changed elsewhere,
   * the next message carries the whole new list instead.
   */
  async saveFromChat(auth: AuthContext, threadId: string, text: string, opts: { fromOffer?: boolean } = {}): Promise<{ ref: string; text: string }> {
    const before = await this.list(auth);
    const item = await this.add(auth, text, threadId);
    const context = await this.sentContext(auth, threadId);
    const sent = context.memory ?? { hash: memoryHash([]), ids: [] };
    let index = sent.ids.indexOf(item.id);
    let ids = sent.ids;
    if (index === -1) {
      ids = [...ids, item.id];
      index = ids.length - 1;
    }
    const upToDate = sent.hash === memoryHash(before);
    const after = upToDate ? await this.list(auth) : null;
    const answered = opts.fromOffer ? { memoryOffer: undefined } : {};
    await this.saveSent(auth, threadId, { ...context, ...answered }, { hash: after ? memoryHash(after) : sent.hash, ids });
    return { ref: `P${index + 1}`, text: item.text };
  }

  /** Forgets the item behind a P ref of this chat. */
  async forgetFromChat(auth: AuthContext, threadId: string, ref: string): Promise<{ forgotten: string; text: string }> {
    const context = await this.sentContext(auth, threadId);
    const n = parseMemoryRef(ref);
    const id = n ? context.memory?.ids[n - 1] : null;
    const before = await this.list(auth);
    const item = id ? before.find((i) => i.id === id) : undefined;
    if (!context.memory || !item) throw new AppError('NOT_FOUND', `${ref} is not in this user's memory list in this chat.`);
    await this.remove(auth, item.id);
    const upToDate = context.memory.hash === memoryHash(before);
    const ids = context.memory.ids.map((x) => (x === item.id ? null : x));
    const hash = upToDate ? memoryHash(before.filter((i) => i.id !== item.id)) : context.memory.hash;
    await this.saveSent(auth, threadId, context, { hash, ids });
    return { forgotten: ref, text: item.text };
  }

  /** The text as it will be saved, or why it cannot be. */
  private check(text: string): string {
    const value = clean(text ?? '');
    if (!value) throw new AppError('BAD_REQUEST', 'Write what to remember.', undefined, 400);
    if (value.length > MAX_MEMORY_TEXT) throw new AppError('BAD_REQUEST', `Keep each item under ${MAX_MEMORY_TEXT} characters.`, undefined, 400);
    const problem = memoryProblem(value);
    if (problem) throw new AppError('MEMORY_NOT_ALLOWED', problem, undefined, 422);
    return value;
  }

  private assertRoom(others: readonly MemoryItem[], value: string): void {
    const chars = others.reduce((sum, i) => sum + i.text.length, 0) + value.length;
    if (others.length >= MAX_MEMORY_ITEMS || chars > MAX_MEMORY_CHARS) {
      throw new AppError(
        'MEMORY_FULL',
        `Your memory is full (up to ${MAX_MEMORY_ITEMS} items, ${MAX_MEMORY_CHARS.toLocaleString('en-US')} characters). Ask me to forget something first.`,
        undefined,
        409,
      );
    }
  }

  private async sentContext(auth: AuthContext, threadId: string): Promise<SentContext> {
    const thread = await this.prisma.assistantThread.findFirst({
      where: { id: threadId, orgId: auth.organizationId, userId: auth.userId },
      select: { sentContext: true },
    });
    return (thread?.sentContext ?? {}) as SentContext;
  }

  private saveSent(auth: AuthContext, threadId: string, context: SentContext, memory: SentMemory): Promise<void> {
    return this.saveContext(auth, threadId, { ...context, memory });
  }

  private async saveContext(auth: AuthContext, threadId: string, context: SentContext): Promise<void> {
    await this.prisma.assistantThread.update({
      where: { id: threadId, orgId: auth.organizationId },
      data: { sentContext: JSON.parse(JSON.stringify(context)) as Prisma.InputJsonValue },
    });
  }
}
