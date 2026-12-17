import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { AssistantConfig } from './assistant.config';
import { SYSTEM_PROMPT } from './assistant.prompt';
import { AssistantThreadService } from './assistant-thread.service';
import { AssistantUsageService } from './assistant-usage.service';
import { KEEP_SHARE, keepFrom, replayed, withSummaryRequest } from './chat-summary';
import { MODEL_PROVIDER, type ModelProvider } from './providers/model-provider';
import { ToolRegistry } from './tools/tool-registry.service';

/**
 * Keeps a long chat short for the model. When a chat's last request to the model reached the limit
 * (ASSISTANT_COMPACT_AT_TOKENS), the next message first asks the model for notes on the chat so far,
 * and from then on the model gets those notes plus the latest exchanges instead of every message.
 *
 * The request for notes is the chat exactly as last sent, with the same prompt and tools, plus one
 * question at the end, so it reads almost all of it from the prompt cache. It works the same on every
 * provider. (Claude also has its own compaction on the server; this can move to it later.)
 */
@Injectable()
export class AssistantCompactor {
  private readonly logger = new Logger(AssistantCompactor.name);

  constructor(
    @Inject(MODEL_PROVIDER) private readonly provider: ModelProvider | null,
    private readonly config: AssistantConfig,
    private readonly registry: ToolRegistry,
    private readonly threads: AssistantThreadService,
    private readonly usage: AssistantUsageService,
  ) {}

  /** Whether the chat should be summarized before its next message: its last request was past the limit, and came after any notes. */
  async due(orgId: string, threadId: string): Promise<boolean> {
    const last = await this.threads.lastRequest(orgId, threadId);
    if (!last || last.tokens < this.config.compactAtTokens) return false;
    const summarized = await this.threads.summarizedAt(orgId, threadId);
    return !summarized || summarized < last.at;
  }

  /**
   * Writes and saves the notes. True when the chat is now summarized. Never fails the turn: when the
   * notes cannot be written (an error, a stop, a reply that is not notes), the chat carries on whole.
   */
  async compact(auth: AuthContext, threadId: string, signal: AbortSignal): Promise<boolean> {
    const provider = this.provider;
    if (!provider) return false;
    const orgId = auth.organizationId;
    try {
      const { notes, rows } = await this.threads.replay(orgId, threadId);
      const before = rows.length ? keepFrom(rows, Math.round(this.config.compactAtTokens * KEEP_SHARE)) : null;
      if (before === null) return false;

      await this.usage.assertWithinBudget(orgId);
      const turn = await provider.complete({
        system: SYSTEM_PROMPT,
        tools: this.registry.definitions(),
        messages: withSummaryRequest(replayed(notes, rows)),
        onText: () => undefined,
        signal,
        context: { orgId, userId: auth.userId, feature: 'chat_summary' },
      });
      if (turn.keyMode !== 'PERSONAL_KEY') await this.usage.record(orgId, turn.model, turn.usage);

      const summary = turn.content
        .flatMap((b) => (b.type === 'text' && typeof b.text === 'string' ? [b.text] : []))
        .join('')
        .trim();
      if (turn.stop !== 'end' || turn.toolCalls.length > 0 || !summary) {
        this.logger.warn(`notes for thread ${threadId} not saved: the reply ended with ${turn.stop}, ${turn.toolCalls.length} tool call(s)`);
        return false;
      }
      await this.threads.saveSummary(orgId, threadId, { summary, before, at: new Date() });
      this.logger.log(`thread ${threadId} summarized: messages before position ${before} replaced by ${summary.length} characters of notes`);
      return true;
    } catch (error) {
      if (!signal.aborted) this.logger.warn(`notes for thread ${threadId} failed: ${(error as Error)?.message ?? String(error)}`);
      return false;
    }
  }
}
