import { describe, expect, it, vi } from 'vitest';
import { AssistantUsageService, costMicros, promptTokens } from './assistant-usage.service';
import type { TokenUsage } from './providers/model-provider';

const usage = (u: Partial<TokenUsage>): TokenUsage => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cacheWrite1hTokens: 0,
  thinkingTokens: 0,
  ...u,
});

describe('costMicros', () => {
  it('prices an hour-long cache write above a five-minute one (Opus 5.5: $5 and $8 per million)', () => {
    const u = usage({ inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 10_000, cacheWriteTokens: 2_000, cacheWrite1hTokens: 9_000 });
    // 1000x4 + 100x20 + 10000x0.2 + 2000x5 + 9000x8
    expect(costMicros('claude-opus-5-5', u)).toBe(90_000);
  });

  it('counts thinking inside output, never on top of it', () => {
    const base = usage({ outputTokens: 1_000 });
    expect(costMicros('claude-opus-5-5', { ...base, thinkingTokens: 800 })).toBe(costMicros('claude-opus-5-5', base));
  });

  it('prices Haiku 5.5 by prompt length: every token costs more once the prompt passes 100,000 tokens', () => {
    expect(costMicros('claude-haiku-5-5', usage({ inputTokens: 1_000, outputTokens: 1_000 }))).toBe(600);
    // 110,000 prompt tokens: 90000x0.5 + 20000x0.05 + 1000x2.5
    expect(costMicros('claude-haiku-5-5', usage({ inputTokens: 90_000, cacheReadTokens: 20_000, outputTokens: 1_000 }))).toBe(48_500);
  });

  it('charges an unknown model at the highest rate', () => {
    const u = usage({ inputTokens: 1_000, cacheWrite1hTokens: 1_000 });
    expect(costMicros('some-new-model', u)).toBe(costMicros('claude-opus-5-5', u));
  });

  it('counts every input token in the prompt length', () => {
    expect(promptTokens(usage({ inputTokens: 1, cacheReadTokens: 2, cacheWriteTokens: 3, cacheWrite1hTokens: 4, outputTokens: 99 }))).toBe(10);
  });
});

describe('AssistantUsageService.record', () => {
  it('adds the cache and thinking tokens to the month, so the hit share can be read off', async () => {
    const upsert = vi.fn(async () => ({}));
    const service = new AssistantUsageService({ assistantUsage: { upsert } } as any, {} as any, {} as any);
    await service.record('org-1', 'claude-opus-5-5', usage({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 9_000, cacheWriteTokens: 300, cacheWrite1hTokens: 600, thinkingTokens: 20 }));

    const { create, update } = (upsert.mock.calls[0] as any[])[0];
    expect(create).toMatchObject({
      orgId: 'org-1',
      inputTokens: 10_000n,
      outputTokens: 50n,
      cacheReadTokens: 9_000n,
      cacheWriteTokens: 900n,
      thinkingTokens: 20n,
      requests: 1,
    });
    expect(update).toMatchObject({ cacheReadTokens: { increment: 9_000n }, cacheWriteTokens: { increment: 900n }, thinkingTokens: { increment: 20n }, requests: { increment: 1 } });
  });
});
