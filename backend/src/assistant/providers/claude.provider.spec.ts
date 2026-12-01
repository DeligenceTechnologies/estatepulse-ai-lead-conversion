import { describe, expect, it, vi } from 'vitest';
import { CLAUDE_BETAS, ClaudeProvider, claudeUsage } from './claude.provider';

function fakeClient(message: Record<string, unknown>) {
  const stream = vi.fn((_params: any, _opts: any) => ({ on: vi.fn(), finalMessage: async () => message }));
  return { client: { beta: { messages: { stream } } } as any, stream };
}

const reply = (extra: Record<string, unknown> = {}) => ({
  content: [{ type: 'text', text: 'Hi' }],
  stop_reason: 'end_turn',
  model: 'claude-opus-5-5',
  usage: {
    input_tokens: 120,
    output_tokens: 400,
    cache_read_input_tokens: 9_000,
    cache_creation_input_tokens: 9_500,
    cache_creation: { ephemeral_1h_input_tokens: 9_000, ephemeral_5m_input_tokens: 500 },
    output_tokens_details: { thinking_tokens: 250 },
  },
  ...extra,
});

const request = { system: 'You are Ask EstatePulse.', tools: [{ name: 'lead_search', description: 'Find leads', inputSchema: { type: 'object' } }], messages: [], onText: () => undefined, signal: new AbortController().signal };

describe('ClaudeProvider request', () => {
  it('caches the shared prefix for an hour and the chat for five minutes, after it', async () => {
    const { client, stream } = fakeClient(reply());
    await new ClaudeProvider('key', 'claude-opus-5-5', client).complete(request);
    const params = stream.mock.calls[0][0];
    expect(params.system).toEqual([{ type: 'text', text: 'You are Ask EstatePulse.', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
    expect(params.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('drops earlier thinking that no longer matches the history instead of failing the chat', async () => {
    const { client, stream } = fakeClient(reply());
    await new ClaudeProvider('key', 'claude-opus-5-5', client).complete(request);
    const params = stream.mock.calls[0][0];
    expect(params.thinking).toEqual({ type: 'adaptive', block_binding: { prefix_mismatch_behavior: 'drop_block' } });
    expect(params.betas).toEqual(CLAUDE_BETAS);
    expect(CLAUDE_BETAS).toContain('thinking-binding-controls-2026-08-01');
  });

  it('reports how many thinking blocks were dropped, and only those', async () => {
    const { client } = fakeClient(
      reply({
        input_transformations: [
          { type: 'thinking_dropped', path: 'messages.1.content.0', reason: 'prefix_binding_mismatch' },
          { type: 'thinking_dropped', path: 'messages.1.content.1', reason: 'prefix_binding_mismatch' },
          { type: 'thinking_mismatch_allowed', path: 'messages.3.content.0' },
        ],
      }),
    );
    const turn = await new ClaudeProvider('key', 'claude-opus-5-5', client).complete(request);
    expect(turn.droppedThinkingBlocks).toBe(2);

    const quiet = await new ClaudeProvider('key', 'claude-opus-5-5', fakeClient(reply({ input_transformations: [] })).client).complete(request);
    expect(quiet.droppedThinkingBlocks).toBeUndefined();
  });
});

describe('claudeUsage', () => {
  it('splits cache writes into five-minute and one-hour, and reads the thinking tokens', () => {
    expect(claudeUsage(reply().usage as any)).toEqual({
      inputTokens: 120,
      outputTokens: 400,
      cacheReadTokens: 9_000,
      cacheWriteTokens: 500,
      cacheWrite1hTokens: 9_000,
      thinkingTokens: 250,
    });
  });

  it('treats every write as five-minute when the split is missing', () => {
    const u = claudeUsage({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: null, cache_creation_input_tokens: 700, cache_creation: null, output_tokens_details: null } as any);
    expect(u).toMatchObject({ cacheReadTokens: 0, cacheWriteTokens: 700, cacheWrite1hTokens: 0, thinkingTokens: 0 });
  });
});
