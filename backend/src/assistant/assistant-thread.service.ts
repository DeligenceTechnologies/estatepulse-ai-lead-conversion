import { Inject, Injectable } from '@nestjs/common';
import { AssistantRole, Prisma, type AssistantAction, type AssistantRating } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import type { StoredBlock, StoredMessage, TokenUsage } from './providers/model-provider';
import { AssistantRefService } from './assistant-ref.service';
import { replayed, summaryMessages, type ReplayRow } from './chat-summary';
import type { Grounding } from './grounding';
import { officeFactsIn, type SentContext } from './office-knowledge';
import { TurnSources, type AnswerSource } from './sources';
import type { ActionPreview } from './tools/tool';

/**
 * A long chat is summarized for the model long before this (AssistantCompactor), so this only stops
 * a runaway one; the chat stays readable and a new one starts fresh.
 */
export const MAX_THREAD_MESSAGES = 1000;
const LIST_LIMIT = 30;
const TITLE_CHARS = 80;

export interface AppendInput {
  role: AssistantRole;
  content: StoredBlock[];
  text?: string;
  model?: string;
  usage?: TokenUsage;
  /** What the request cost, in micro-dollars, at the prices in force. */
  costMicros?: number;
  stopReason?: string | null;
}

export interface ActionView {
  id: string;
  messageId: string;
  tool: string;
  status: AssistantAction['status'];
  title: string;
  summary: string | null;
  changes: ActionPreview['changes'];
  error: string | null;
  expiresAt: Date | null;
  decidedAt: Date | null;
  /** A bulk card: how many leads, a few names, what was left out; `status` is its job's, once approved. */
  bulk?: { total: number; status: string | null; sample?: string[]; skipped?: Record<string, number> };
}

export const FEEDBACK_REASONS = ['wrong', 'not_done', 'unclear', 'other'] as const;
export type FeedbackReason = (typeof FEEDBACK_REASONS)[number];

/** A person's thumbs up or down on one answer; a reason and comment only come with a thumbs down. */
export interface FeedbackView {
  rating: AssistantRating;
  reason: FeedbackReason | null;
  comment: string | null;
}

export interface MessageView {
  id: string;
  role: AssistantRole;
  text: string;
  createdAt: Date;
  actions: ActionView[];
  /** On an answer the person rated. */
  feedback?: FeedbackView;
  /** On an answer: where it came from (the records it read, help articles, office facts). */
  sources?: AnswerSource[];
  /** The messages above this one reach the model only as its notes on them (a long chat). */
  earlierSummarized?: true;
}

/**
 * Whether the user sees this write as a card. A write the tool refused before a card was ever built
 * (nothing to change, no CRM connected, a lead it cannot find) never asked the user anything: the
 * assistant's reply explains it in words, so showing it as a "Failed" card with the tool's name only adds noise.
 */
export const isCard = (a: Pick<AssistantAction, 'tier' | 'status' | 'preview'>): boolean =>
  a.tier === 'write' && !(a.status === 'failed' && (a.preview === null || a.preview === undefined));

/** Words meant for the AI, not a person: tool names (lead_update), chat refs (L3, R12) and tool inputs. */
const FOR_THE_MODEL = /\b[a-z]+_[a-z_]+\b|\b[LUCMSTR]\d+\b|\binput\b|^Invalid input/;

/**
 * The error a card shows. Most are written for people already; one written for the AI is replaced
 * with a plain line, and the assistant's reply, which comes right after, says what happened.
 */
export const cardError = (error: string | null): string | null => {
  if (!error) return null;
  return FOR_THE_MODEL.test(error) ? "This couldn't be done, so nothing was changed. The reply below explains why." : error;
};

export const toActionView = (a: AssistantAction): ActionView => {
  const preview = (a.preview ?? null) as Partial<ActionPreview> | null;
  return {
    id: a.id,
    messageId: a.messageId,
    tool: a.toolName,
    status: a.status,
    title: preview?.title ?? a.toolName,
    summary: preview?.summary ?? null,
    changes: preview?.changes ?? [],
    error: cardError(a.error),
    expiresAt: a.expiresAt,
    decidedAt: a.decidedAt,
    ...(a.bulkTotal !== null
      ? { bulk: { total: a.bulkTotal, status: a.bulkStatus, ...((preview as { bulk?: { sample?: string[]; skipped?: Record<string, number> } } | null)?.bulk ?? {}) } }
      : {}),
  };
};

const textOf = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .filter((b): b is { type: 'text'; text: string } => b?.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('')
    : '';

/** A chat's title: its first question on one line, cut at a word with "…" when it is long. */
export function chatTitle(firstMessage: string): string {
  const line = firstMessage.replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_CHARS) return line;
  const cut = line.slice(0, TITLE_CHARS - 1);
  // Already at the end of a word: keep it. Otherwise go back to the last whole word.
  const atWord = line[TITLE_CHARS - 1] === ' ' ? cut.length : cut.lastIndexOf(' ');
  return `${(atWord > TITLE_CHARS / 2 ? cut.slice(0, atWord) : cut).replace(/[\s,;:.!?-]+$/, '')}…`;
}

@Injectable()
export class AssistantThreadService {
  constructor(
    @Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma,
    private readonly refs: AssistantRefService,
  ) {}

  create(auth: AuthContext, firstMessage: string) {
    const title = chatTitle(firstMessage);
    return this.prisma.assistantThread.create({
      data: { orgId: auth.organizationId, userId: auth.userId, title },
      select: { id: true, title: true, messageCount: true },
    });
  }

  list(auth: AuthContext) {
    return this.prisma.assistantThread.findMany({
      where: { orgId: auth.organizationId, userId: auth.userId },
      orderBy: { lastMessageAt: 'desc' },
      take: LIST_LIMIT,
      select: { id: true, title: true, lastMessageAt: true, createdAt: true },
    });
  }

  /** Threads are private to the user who started them. */
  async require(auth: AuthContext, threadId: string) {
    const thread = await this.prisma.assistantThread.findFirst({
      where: { id: threadId, orgId: auth.organizationId, userId: auth.userId },
      select: { id: true, title: true, messageCount: true, lastMessageAt: true, createdAt: true },
    });
    if (!thread) throw new AppError('NOT_FOUND', 'No such chat.');
    return thread;
  }

  /**
   * Rates one answer in the person's own chat: up, down (with an optional reason and comment), or
   * null to take the rating back. Saying it again replaces it.
   */
  async rate(
    auth: AuthContext,
    messageId: string,
    input: { rating?: AssistantRating | null; reason?: FeedbackReason | null; comment?: string | null },
  ): Promise<FeedbackView | null> {
    const message = await this.prisma.assistantMessage.findFirst({ where: { id: messageId, role: AssistantRole.assistant }, select: { threadId: true } });
    if (!message) throw new AppError('NOT_FOUND', 'No such answer.');
    await this.require(auth, message.threadId);
    if (!input.rating) {
      await this.prisma.assistantFeedback.deleteMany({ where: { messageId } });
      return null;
    }
    const down = input.rating === 'down';
    const data = { rating: input.rating, reason: down ? (input.reason ?? null) : null, comment: down ? input.comment?.trim() || null : null };
    const row = await this.prisma.assistantFeedback.upsert({
      where: { messageId },
      create: { orgId: auth.organizationId, threadId: message.threadId, messageId, ...data },
      update: data,
    });
    return { rating: row.rating, reason: row.reason as FeedbackReason | null, comment: row.comment };
  }

  /**
   * Deletes the user's own chat with its messages, cards and log rows. Not while one of its bulk
   * changes is still running: the delete would take the job's rows with it and stop it half way,
   * with nothing left to show which leads were changed.
   */
  async remove(auth: AuthContext, threadId: string): Promise<void> {
    await this.require(auth, threadId);
    const running = await this.prisma.assistantAction.count({ where: { orgId: auth.organizationId, threadId, bulkStatus: { in: ['queued', 'running'] } } });
    if (running > 0) {
      throw new AppError('CONFLICT', 'A change to several leads is still running in this chat. Stop it on its card, or wait until it finishes, then delete the chat.');
    }
    await this.prisma.assistantThread.deleteMany({ where: { id: threadId, orgId: auth.organizationId, userId: auth.userId } });
  }

  async view(auth: AuthContext, threadId: string) {
    const thread = await this.require(auth, threadId);
    const [messages, actions, ratings, sent] = await Promise.all([
      this.prisma.assistantMessage.findMany({
        where: { orgId: auth.organizationId, threadId },
        orderBy: { position: 'asc' },
        select: { id: true, position: true, role: true, content: true, text: true, createdAt: true },
      }),
      this.prisma.assistantAction.findMany({
        where: { orgId: auth.organizationId, threadId, tier: 'write' },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.assistantFeedback.findMany({ where: { threadId }, select: { messageId: true, rating: true, reason: true, comment: true } }),
      this.prisma.assistantThread.findFirst({
        where: { id: threadId, orgId: auth.organizationId },
        select: { sentContext: true, summary: true, summaryBefore: true },
      }),
    ]);
    const sentContext = (sent?.sentContext ?? {}) as SentContext;
    const factTitles = sentContext.knowledge?.titles ?? [];
    const summarizedBefore = sent?.summary ? sent.summaryBefore : null;
    const feedback = new Map(ratings.map((r) => [r.messageId, { rating: r.rating, reason: r.reason as FeedbackReason | null, comment: r.comment }]));
    const byMessage = new Map<string, ActionView[]>();
    for (const a of actions.filter(isCard)) byMessage.set(a.messageId, [...(byMessage.get(a.messageId) ?? []), toActionView(a)]);

    const views: MessageView[] = [];
    let turn = new TurnSources();
    for (const m of messages) {
      // A message the person typed starts a new turn; tool results come back as user turns with no text.
      if (m.role === AssistantRole.user && m.text) turn = new TurnSources();
      turn.add(m.content as unknown as StoredBlock[]);
      const text = m.role === AssistantRole.user ? (m.text ?? '') : textOf(m.content);
      const own = byMessage.get(m.id) ?? [];
      if (!text && own.length === 0) continue;
      const rated = feedback.get(m.id);
      const answer = m.role === AssistantRole.assistant;
      const cited = answer ? officeFactsIn(text).flatMap((n) => (factTitles[n - 1] ? [{ title: factTitles[n - 1] }] : [])) : [];
      const sources = answer && text ? turn.list(cited) : [];
      views.push({
        id: m.id,
        role: m.role,
        text,
        createdAt: m.createdAt,
        actions: own,
        ...(rated ? { feedback: rated } : {}),
        ...(sources.length ? { sources } : {}),
        ...(m.position === summarizedBefore ? { earlierSummarized: true as const } : {}),
      });
    }
    // Links for the leads the answers name; looked up now, so a lead the user can no longer see has none.
    const { links } = await this.refs.inspect(auth, threadId, views.filter((v) => v.role === AssistantRole.assistant).map((v) => v.text));
    return { thread, messages: views, refs: links };
  }

  /** What the model is sent: the whole chat, or for a long one its notes on the older part and the messages after. */
  async history(orgId: string, threadId: string): Promise<StoredMessage[]> {
    const { notes, rows } = await this.replay(orgId, threadId);
    return replayed(notes, rows);
  }

  /** The replayed part of a chat: the notes standing in for older messages (if any), then the messages sent word for word. */
  async replay(orgId: string, threadId: string): Promise<{ notes: StoredMessage[]; rows: ReplayRow[] }> {
    const thread = await this.prisma.assistantThread.findFirst({
      where: { id: threadId, orgId },
      select: { summary: true, summaryBefore: true, summarizedAt: true },
    });
    const from = thread?.summary && thread.summaryBefore !== null ? thread.summaryBefore : null;
    const rows = await this.prisma.assistantMessage.findMany({
      where: { orgId, threadId, ...(from !== null ? { position: { gte: from } } : {}) },
      orderBy: { position: 'asc' },
      select: { position: true, role: true, text: true, content: true },
    });
    return {
      notes: from !== null ? summaryMessages(thread!.summary!, thread!.summarizedAt ?? new Date(0)) : [],
      rows: rows.map((r) => ({ position: r.position, role: r.role, text: r.text, content: r.content })),
    };
  }

  /**
   * How big this chat's last request to the model was (everything it read, plus what it wrote, which
   * the next request reads too), and when. Nothing yet for a chat with no answer.
   */
  async lastRequest(orgId: string, threadId: string): Promise<{ tokens: number; at: Date } | null> {
    const last = await this.prisma.assistantMessage.findFirst({
      where: { orgId, threadId, role: AssistantRole.assistant },
      orderBy: { position: 'desc' },
      select: { inputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, outputTokens: true, createdAt: true },
    });
    if (!last) return null;
    return { tokens: last.inputTokens + last.cacheReadTokens + last.cacheWriteTokens + last.outputTokens, at: last.createdAt };
  }

  async summarizedAt(orgId: string, threadId: string): Promise<Date | null> {
    const thread = await this.prisma.assistantThread.findFirst({ where: { id: threadId, orgId }, select: { summarizedAt: true } });
    return thread?.summarizedAt ?? null;
  }

  /**
   * Saves the model's notes on every message before `before`. The office Knowledge and the user's
   * memory may have been in those messages, so they are marked as not sent and go with the next
   * message again.
   */
  async saveSummary(orgId: string, threadId: string, input: { summary: string; before: number; at: Date }): Promise<void> {
    const thread = await this.prisma.assistantThread.findFirst({ where: { id: threadId, orgId }, select: { sentContext: true } });
    const { knowledge: _knowledge, memory: _memory, ...rest } = (thread?.sentContext ?? {}) as SentContext;
    await this.prisma.assistantThread.update({
      where: { id: threadId, orgId },
      data: { summary: input.summary, summaryBefore: input.before, summarizedAt: input.at, sentContext: rest as Prisma.InputJsonValue },
    });
  }

  async lastMessage(orgId: string, threadId: string) {
    return this.prisma.assistantMessage.findFirst({
      where: { orgId, threadId },
      orderBy: { position: 'desc' },
      select: { id: true, role: true, content: true },
    });
  }

  /** The grounding check of an answer. Only this column changes: the message's content stays as it was sent. */
  async saveGrounding(orgId: string, messageId: string, grounding: Grounding): Promise<void> {
    await this.prisma.assistantMessage.updateMany({
      where: { id: messageId, orgId },
      data: { grounding: grounding as unknown as Prisma.InputJsonValue },
    });
  }

  /** Appends at the next position. History is append-only: replayed turns must stay byte-for-byte what was sent. */
  async append(orgId: string, threadId: string, input: AppendInput) {
    return this.prisma.$transaction(async (tx) => {
      const thread = await tx.assistantThread.update({
        where: { id: threadId, orgId },
        data: { messageCount: { increment: 1 }, lastMessageAt: new Date() },
        select: { messageCount: true },
      });
      if (thread.messageCount > MAX_THREAD_MESSAGES) {
        throw new AppError('ASSISTANT_THREAD_FULL', 'This chat is full. Start a new chat to continue.', undefined, 409);
      }
      return tx.assistantMessage.create({
        data: {
          orgId,
          threadId,
          position: thread.messageCount - 1,
          role: input.role,
          content: input.content as unknown as Prisma.InputJsonValue,
          text: input.text,
          model: input.model,
          inputTokens: input.usage?.inputTokens ?? 0,
          outputTokens: input.usage?.outputTokens ?? 0,
          cacheReadTokens: input.usage?.cacheReadTokens ?? 0,
          cacheWriteTokens: input.usage ? input.usage.cacheWriteTokens + input.usage.cacheWrite1hTokens : 0,
          thinkingTokens: input.usage?.thinkingTokens ?? 0,
          costMicros: typeof input.costMicros === 'number' ? input.costMicros : null,
          stopReason: input.stopReason ?? null,
        },
        select: { id: true },
      });
    });
  }
}
