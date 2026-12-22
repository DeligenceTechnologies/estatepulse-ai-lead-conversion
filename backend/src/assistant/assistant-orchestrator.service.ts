import { Inject, Injectable, Logger } from '@nestjs/common';
import { AssistantRole } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { AssistantActionService } from './assistant-action.service';
import { AssistantRefService, type RefLink } from './assistant-ref.service';
import { SYSTEM_PROMPT } from './assistant.prompt';
import { AssistantThreadService, isCard, toActionView, type ActionView } from './assistant-thread.service';
import { AssistantUsageService, promptTokens } from './assistant-usage.service';
import { checkGrounding, evidenceOf, indexEvidence, type NamedRef } from './grounding';
import { MODEL_PROVIDER, type ModelProvider, type ModelTurn, type StoredMessage, type TokenUsage } from './providers/model-provider';
import { ToolRegistry } from './tools/tool-registry.service';

/** Model calls per user request; a task needing more is stopped and the user asked to narrow it. */
const MAX_STEPS = 8;

/**
 * Below this, a later step in one request is logged as a likely cache break. Lower than the 80% a
 * healthy month shows, because one step can add a large tool result that is honestly new.
 */
export const WARM_STEP_MIN_CACHE_SHARE = 0.5;

/** The part of a request's input read from the cache; null when there was no input. */
export const cacheShare = (u: TokenUsage): number | null => {
  const total = promptTokens(u);
  return total > 0 ? u.cacheReadTokens / total : null;
};

export type AssistantEvent =
  | { type: 'thread'; threadId: string; title: string | null }
  | { type: 'text'; text: string }
  | { type: 'tool.started'; toolUseId: string; tool: string; label: string }
  | { type: 'tool.finished'; toolUseId: string; tool: string; ok: boolean }
  | { type: 'action'; action: ActionView }
  /** Links for the leads an answer names, sent before the turn moves on. */
  | { type: 'refs'; refs: Record<string, RefLink> }
  | { type: 'done'; awaitingConfirmation: boolean }
  | { type: 'error'; code: string; message: string };

export type Emit = (event: AssistantEvent) => void;

@Injectable()
export class AssistantOrchestrator {
  private readonly logger = new Logger(AssistantOrchestrator.name);

  constructor(
    @Inject(MODEL_PROVIDER) private readonly provider: ModelProvider | null,
    private readonly registry: ToolRegistry,
    private readonly threads: AssistantThreadService,
    private readonly actions: AssistantActionService,
    private readonly usage: AssistantUsageService,
    private readonly refs: AssistantRefService,
  ) {}

  /** Runs model and tools until the model answers, a write needs confirming, or the step limit is reached. */
  async run(auth: AuthContext, threadId: string, emit: Emit, signal: AbortSignal): Promise<void> {
    const provider = this.provider;
    if (!provider) throw new AppError('ASSISTANT_DISABLED', 'Ask RealtyVA is not available right now. Please contact support if this continues.', undefined, 503);
    const orgId = auth.organizationId;
    const tools = this.registry.definitions();

    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal.aborted) return;
      await this.usage.assertWithinBudget(orgId);

      let turn: ModelTurn;
      const messages = await this.threads.history(orgId, threadId);
      try {
        turn = await provider.complete({
          system: SYSTEM_PROMPT,
          tools,
          messages,
          onText: (text) => emit({ type: 'text', text }),
          signal,
          context: { orgId, userId: auth.userId, feature: 'virtual_assistant' },
        });
      } catch (error) {
        if (signal.aborted) return;
        throw error;
      }

      // The office's own key is paid by the office to its provider: it uses none of RealtyVA's allowance.
      const costMicros = turn.keyMode === 'PERSONAL_KEY' ? undefined : await this.usage.record(orgId, turn.model, turn.usage);
      this.watchCache(provider.name, threadId, step, turn);
      const saved = await this.threads.append(orgId, threadId, {
        role: AssistantRole.assistant,
        content: turn.content,
        model: turn.model,
        usage: turn.usage,
        costMicros,
        stopReason: turn.stop,
      });

      const named = await this.linkRefs(auth, threadId, saved.id, turn.content, emit);
      await this.checkGrounding(orgId, threadId, saved.id, turn.content, messages, named);

      if (turn.stop === 'refusal') {
        emit({ type: 'error', code: 'ASSISTANT_DECLINED', message: "The assistant can't help with that request." });
        return emit({ type: 'done', awaitingConfirmation: false });
      }

      const calls = turn.toolCalls;
      if (calls.length === 0) return emit({ type: 'done', awaitingConfirmation: false });

      let awaiting = false;
      for (const call of calls) {
        const tool = this.registry.get(call.name);
        emit({ type: 'tool.started', toolUseId: call.id, tool: call.name, label: tool?.label ?? 'Working' });
        const action = await this.actions.handle(auth, threadId, saved.id, call);
        emit({ type: 'tool.finished', toolUseId: call.id, tool: call.name, ok: action.status !== 'failed' });
        if (isCard(action)) emit({ type: 'action', action: toActionView(action) });
        if (action.status === 'proposed') awaiting = true;
      }
      if (awaiting) return emit({ type: 'done', awaitingConfirmation: true });

      await this.actions.closeOpenCalls(auth, threadId, false);
    }

    emit({ type: 'error', code: 'ASSISTANT_STEP_LIMIT', message: 'That took too many steps. Try asking for one thing at a time.' });
    emit({ type: 'done', awaitingConfirmation: false });
  }

  /**
   * Logs the two signs of a broken prompt cache. A step after the first in one request should read
   * almost all of its input from the cache: only the last step's reply and tool results are new.
   * The first step of a message can miss honestly (the user was away past five minutes), so it is
   * not judged; the monthly share in assistant_usage covers it.
   */
  private watchCache(provider: ModelProvider['name'], threadId: string, step: number, turn: ModelTurn): void {
    if (turn.droppedThinkingBlocks) {
      this.logger.warn(`dropped ${turn.droppedThinkingBlocks} earlier thinking block(s) in thread ${threadId}: its history no longer matched (a deploy changed the prompt or tools?)`);
    }
    if (provider !== 'claude' || step === 0) return;
    const share = cacheShare(turn.usage);
    if (share !== null && share < WARM_STEP_MIN_CACHE_SHARE) {
      this.logger.warn(`step ${step + 1} of thread ${threadId} read only ${Math.round(share * 100)}% of its input from the cache; something may be breaking the prompt cache`);
    }
  }

  /**
   * Sends links for the leads this reply names, and counts any ref it made up. Returns the leads it
   * named, for the grounding check. Never fails the turn.
   */
  private async linkRefs(auth: AuthContext, threadId: string, messageId: string, content: ModelTurn['content'], emit: Emit): Promise<NamedRef[]> {
    const text = answerText(content);
    if (!text.includes('[')) return [];
    try {
      const { links, madeUp } = await this.refs.inspect(auth, threadId, text);
      if (Object.keys(links).length) emit({ type: 'refs', refs: links });
      if (madeUp.length) {
        this.logger.warn(`made-up refs ${madeUp.join(', ')} in thread ${threadId}, message ${messageId}`);
        await this.usage.countMadeUpRefs(auth.organizationId, madeUp.length);
      }
      return Object.entries(links).map(([ref, link]) => ({ ref, name: link.name }));
    } catch (error) {
      this.logger.error(`ref links for thread ${threadId}: ${(error as Error)?.message ?? String(error)}`);
      return [];
    }
  }

  /**
   * The grounding check (grounding.ts): each name, number, time, date and status in the reply against
   * what the model was given for it. Logged only for now, on the message and as a monthly count.
   * Never fails the turn.
   */
  private async checkGrounding(
    orgId: string,
    threadId: string,
    messageId: string,
    content: ModelTurn['content'],
    messages: readonly StoredMessage[],
    named: readonly NamedRef[],
  ): Promise<void> {
    const text = answerText(content);
    if (!text.trim()) return;
    try {
      const result = checkGrounding(text, indexEvidence(evidenceOf(messages), new Date()), named);
      if (result.checked === 0) return;
      await this.threads.saveGrounding(orgId, messageId, result);
      if (result.unsupported.length) {
        this.logger.warn(
          `ungrounded claims in thread ${threadId}, message ${messageId}: ${result.unsupported.map((c) => `${c.kind} "${c.text}"`).join('; ')}`,
        );
        await this.usage.countUngroundedClaims(orgId, result.unsupported.length);
      }
    } catch (error) {
      this.logger.error(`grounding check for thread ${threadId}: ${(error as Error)?.message ?? String(error)}`);
    }
  }

  /** Turns a failure into something the dock can show; the details stay in the server log. */
  describe(error: unknown): { code: string; message: string } {
    if (error instanceof AppError) return { code: String(error.code), message: error.message };
    const known = this.provider?.describe(error);
    if (known) return known;
    this.logger.error(`turn failed: ${(error as Error)?.stack ?? String(error)}`);
    return { code: 'INTERNAL', message: 'The assistant hit an unexpected error. Try again.' };
  }
}

/** The words of a reply, without its tool calls or thinking. */
const answerText = (content: ModelTurn['content']): string => content.flatMap((b) => (b.type === 'text' ? [String(b.text)] : [])).join('');
