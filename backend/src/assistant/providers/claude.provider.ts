import Anthropic from '@anthropic-ai/sdk';
import { BUSY, MAX_OUTPUT_TOKENS, OUT_OF_CREDIT, UNAVAILABLE, type ModelProvider, type ModelRequest, type ModelTurn, type StoredBlock, type TokenUsage } from './model-provider';

const STOP: Record<string, ModelTurn['stop']> = {
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
};

/**
 * - server-side-fallback: a refused request is retried on the model Anthropic picks for it.
 * - thinking-binding-controls: lets a request drop earlier thinking blocks that no longer match
 *   the history (see `thinking` below) and reports each one in `input_transformations`.
 */
export const CLAUDE_BETAS = ['server-side-fallback-2026-07-01', 'thinking-binding-controls-2026-08-01'];

export class ClaudeProvider implements ModelProvider {
  readonly name = 'claude';
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
    client?: Anthropic,
    /** Set in the admin console (AiPlatformService); medium is this model family's own default. */
    private readonly effort: 'low' | 'medium' | 'high' = 'medium',
  ) {
    this.client = client ?? new Anthropic({ apiKey, maxRetries: 2, timeout: 120_000 });
  }

  async complete({ system, tools, messages, onText, signal }: ModelRequest): Promise<ModelTurn> {
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: MAX_OUTPUT_TOKENS,
        output_config: { effort: this.effort },
        // A deploy that changes the system prompt or a tool edits the start of every open chat, and
        // the model's earlier thinking is tied to the exact history it was made in. Dropping those
        // blocks lets the chat go on; failing the request would break every open chat until "New chat".
        thinking: { type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } },
        betas: CLAUDE_BETAS,
        fallbacks: 'default',
        // Tools and system are the same for every user of every office, so one cached copy serves
        // them all. The hour keeps it warm through quiet periods; reads refresh it for free.
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral', ttl: '1h' } }],
        // The chat itself, cached for 5 minutes after the 1-hour prefix (longer entries must come first).
        cache_control: { type: 'ephemeral' },
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema as Anthropic.Beta.BetaTool['input_schema'],
        })),
        messages: messages as unknown as Anthropic.Beta.BetaMessageParam[],
      },
      { signal },
    );
    stream.on('text', onText);
    const message = await stream.finalMessage();
    const dropped = (message.input_transformations ?? []).filter((t) => t.type === 'thinking_dropped').length;

    return {
      content: message.content as unknown as StoredBlock[],
      toolCalls: message.content
        .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, input: b.input })),
      stop: STOP[message.stop_reason ?? ''] ?? 'end',
      model: message.model,
      usage: claudeUsage(message.usage),
      ...(dropped ? { droppedThinkingBlocks: dropped } : {}),
    };
  }

  describe(error: unknown) {
    if (error instanceof Anthropic.RateLimitError) return BUSY;
    // Anthropic answers 400 "Your credit balance is too low" when the account has no credit left.
    if (error instanceof Anthropic.BadRequestError && /credit balance/i.test(error.message)) return OUT_OF_CREDIT;
    if (error instanceof Anthropic.APIConnectionError || (error instanceof Anthropic.APIError && (error.status ?? 0) >= 500)) return UNAVAILABLE;
    return null;
  }
}

/** Splits cache writes by duration: an hour's write costs more than five minutes'. */
export function claudeUsage(u: Anthropic.Beta.BetaUsage): TokenUsage {
  const written = u.cache_creation_input_tokens ?? 0;
  const hour = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, written);
  return {
    inputTokens: u.input_tokens,
    outputTokens: u.output_tokens,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: written - hour,
    cacheWrite1hTokens: hour,
    thinkingTokens: u.output_tokens_details?.thinking_tokens ?? 0,
  };
}
