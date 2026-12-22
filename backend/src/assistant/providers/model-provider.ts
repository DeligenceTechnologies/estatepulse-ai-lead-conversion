/**
 * History is stored in one shape whichever provider wrote it: text, tool_use and
 * tool_result blocks (plus Claude's own blocks, such as thinking, which other
 * providers skip). Each provider converts to and from its wire format.
 */
export type StoredBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }
  | { type: string; [key: string]: unknown };

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: StoredBlock[];
}

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface TokenUsage {
  /** Input billed at the full rate: neither read from the cache nor written to it. */
  inputTokens: number;
  /** Everything the model wrote, thinking included. */
  outputTokens: number;
  cacheReadTokens: number;
  /** Written to the cache for 5 minutes (1.25x the input rate on Claude). */
  cacheWriteTokens: number;
  /** Written to the cache for 1 hour (2x the input rate on Claude). */
  cacheWrite1hTokens: number;
  /** The part of outputTokens spent thinking, when the provider reports it. */
  thinkingTokens: number;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ModelTurn {
  /** Stored as is and replayed on the next call. */
  content: StoredBlock[];
  toolCalls: ToolCall[];
  stop: 'end' | 'tool_use' | 'max_tokens' | 'refusal';
  model: string;
  usage: TokenUsage;
  /**
   * Earlier thinking blocks the provider dropped instead of failing the request, because the
   * history before them no longer matched (a deploy changed the system prompt or tools).
   */
  droppedThinkingBlocks?: number;
  /**
   * Whose key answered (set by the routed provider): PERSONAL_KEY requests are paid by the user to their
   * provider, so they use none of the office's allowance. Absent = RealtyVA's key.
   */
  keyMode?: 'APP_KEY' | 'PERSONAL_KEY';
}

/** Who a request is for and what asked: decides whose API key answers it and is recorded with its usage. */
export interface RequestContext {
  orgId: string;
  userId: string;
  feature: 'virtual_assistant' | 'chat_summary';
}

export interface ModelRequest {
  system: string;
  tools: readonly ToolSpec[];
  messages: StoredMessage[];
  onText: (delta: string) => void;
  signal: AbortSignal;
  /** Absent (tests, staff tools): RealtyVA's key answers and nothing is recorded per user. */
  context?: RequestContext;
}

export interface ModelProvider {
  readonly name: 'claude' | 'openai';
  complete(request: ModelRequest): Promise<ModelTurn>;
  describe(error: unknown): { code: string; message: string } | null;
}

export const MODEL_PROVIDER = Symbol('MODEL_PROVIDER');

export const MAX_OUTPUT_TOKENS = 16_000;

export const BUSY = { code: 'ASSISTANT_BUSY', message: 'The assistant is busy right now. Try again in a minute.' };
/** The AI account has run out of credit or hit its spending cap: waiting does not help, someone has to top it up. */
export const OUT_OF_CREDIT = {
  code: 'ASSISTANT_OUT_OF_CREDIT',
  message: "The assistant can't answer right now because its AI account has run out of credit. Ask an owner to top it up, then try again.",
};
export const UNAVAILABLE = { code: 'ASSISTANT_UNAVAILABLE', message: 'The assistant is unavailable right now. Try again shortly.' };
