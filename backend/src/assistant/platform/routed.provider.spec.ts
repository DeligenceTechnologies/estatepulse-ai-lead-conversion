import { describe, expect, it, vi } from 'vitest';
import { CreditMeterService } from '@/billing/credits/credit-meter.service';
import type { ModelRequest, ModelTurn, TokenUsage } from '../providers/model-provider';
import { costMicrosIn, BUILT_IN_PRICES } from './pricing';
import { RoutedModelProvider } from './routed.provider';

/**
 * Credits follow one rule: they are counted only when RealtyVA's own key answers. These tests hold the router
 * to it, and to charging one message once however many requests it took.
 */

const usage = (inputTokens: number, outputTokens: number, cache: Partial<TokenUsage> = {}): TokenUsage => ({
  inputTokens,
  outputTokens,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cacheWrite1hTokens: 0,
  thinkingTokens: 0,
  ...cache,
});

const turn = (u: TokenUsage): ModelTurn => ({ content: [], toolCalls: [], stop: 'end', model: 'claude-sonnet-5-6', usage: u });

const request = (over: Partial<ModelRequest> = {}): ModelRequest => ({
  system: '',
  tools: [],
  messages: [],
  onText: () => undefined,
  signal: new AbortController().signal,
  context: { orgId: 'org-1', userId: 'user-1', feature: 'virtual_assistant' },
  ...over,
});

function setup(opts: { ownKey?: boolean; replies?: (ModelTurn | Error)[]; priceListDown?: boolean } = {}) {
  const replies = [...(opts.replies ?? [turn(usage(8000, 600))])];
  const model = {
    name: 'claude' as const,
    complete: vi.fn(async () => {
      const next = replies.shift() ?? turn(usage(1000, 100));
      if (next instanceof Error) throw next;
      return next;
    }),
    describe: () => null,
  };
  const platform = {
    provider: vi.fn(async () => model),
    personalProvider: vi.fn(async () => model),
    runtime: vi.fn(async () => ({ model: 'claude-sonnet-5-6' })),
    costMicros: vi.fn(async (m: string, u: TokenUsage) => {
      if (opts.priceListDown) throw new Error('price list unavailable');
      return costMicrosIn(BUILT_IN_PRICES, m, u);
    }),
  };
  const keys = {
    route: vi.fn(async () => (opts.ownKey ? { mode: 'PERSONAL_KEY', provider: 'claude', model: 'claude-sonnet-5-6', apiKey: 'sk-own', sealed: 'sealed' } : { mode: 'APP_KEY' })),
    recordFailure: vi.fn(async () => undefined),
  };
  const events: Record<string, unknown>[] = [];
  const usageLog = { record: vi.fn(async (e: Record<string, unknown>) => void events.push(e)) };
  const charges: { chargeId: string; costMicros: number; feature: string; orgId: string; userId?: string | null }[] = [];
  const ledger = {
    charge: vi.fn(async (c: (typeof charges)[number]) => {
      charges.push(c);
      return { created: true, creditsTenths: 0, chargedTenths: 0, balanceTenths: 0, reached: [] };
    }),
  };
  const meter = new CreditMeterService(ledger as never);
  const provider = new RoutedModelProvider(platform as never, keys as never, usageLog as never, meter);
  return { provider, meter, events, charges, model, keys };
}

describe("credits are counted only when RealtyVA's key answers", () => {
  it("costs a request on RealtyVA's key and charges it", async () => {
    const s = setup();
    const answer = await s.provider.complete(request());
    expect(answer.keyMode).toBe('APP_KEY');
    // Sonnet 5.6: 8,000 x $2 + 600 x $10 per million = $0.022.
    expect(s.charges).toEqual([expect.objectContaining({ orgId: 'org-1', userId: 'user-1', feature: 'virtual_assistant', costMicros: 22_000 })]);
    expect(s.events[0]).toMatchObject({ mode: 'APP_KEY', status: 'SUCCESS', costMicros: 22_000, chargeId: s.charges[0].chargeId });
  });

  it("charges nothing on the organization's own key", async () => {
    const s = setup({ ownKey: true });
    const answer = await s.provider.complete(request());
    expect(answer.keyMode).toBe('PERSONAL_KEY');
    expect(s.charges).toEqual([]);
    expect(s.events[0]).toMatchObject({ mode: 'PERSONAL_KEY', costMicros: null, chargeId: null });
  });

  it('charges nothing for a request that failed, and never falls back from an own key to credits', async () => {
    const app = setup({ replies: [new Error('overloaded')] });
    await expect(app.provider.complete(request())).rejects.toThrow('overloaded');
    expect(app.charges).toEqual([]);
    expect(app.events[0]).toMatchObject({ status: 'FAILED' });

    const own = setup({ ownKey: true, replies: [Object.assign(new Error('invalid x-api-key'), { status: 401 })] });
    await expect(own.provider.complete(request())).rejects.toMatchObject({ code: expect.stringMatching(/^AI_PERSONAL_KEY/) });
    // The organization's key failed: RealtyVA's key was not tried, and no credits were used.
    expect(own.model.complete).toHaveBeenCalledTimes(1);
    expect(own.charges).toEqual([]);
    expect(own.keys.recordFailure).toHaveBeenCalledTimes(1);
  });

  it('counts cache reads and cache writes at their own prices', async () => {
    const s = setup({ replies: [turn(usage(1000, 500, { cacheReadTokens: 50_000, cacheWriteTokens: 4000, cacheWrite1hTokens: 1000 }))] });
    await s.provider.complete(request());
    // 1,000 x 2 + 500 x 10 + 50,000 x 0.1 + 4,000 x 2.5 + 1,000 x 4 = 26,000 micro-dollars.
    expect(s.charges[0].costMicros).toBe(26_000);
  });

  it('still costs the request when the price list cannot be read', async () => {
    const s = setup({ priceListDown: true });
    await s.provider.complete(request());
    expect(s.charges[0].costMicros).toBe(22_000);
  });

  it('adds up every request of one message and charges once, at the end', async () => {
    const s = setup({ replies: [turn(usage(8000, 600)), turn(usage(500, 100)), turn(usage(500, 100))] });
    await s.meter.runMessage({ orgId: 'org-1', userId: 'user-1', feature: 'virtual_assistant' }, async () => {
      for (let i = 0; i < 3; i++) await s.provider.complete(request());
      expect(s.charges).toEqual([]);
    });
    expect(s.charges).toHaveLength(1);
    expect(s.charges[0].costMicros).toBe(22_000 + 2000 + 2000);
    expect(new Set(s.events.map((e) => e.chargeId))).toEqual(new Set([s.charges[0].chargeId]));
  });

  it('charges the requests that were answered when a later one fails', async () => {
    const s = setup({ replies: [turn(usage(8000, 600)), new Error('overloaded')] });
    await expect(
      s.meter.runMessage({ orgId: 'org-1', feature: 'virtual_assistant' }, async () => {
        await s.provider.complete(request());
        await s.provider.complete(request());
      }),
    ).rejects.toThrow('overloaded');
    expect(s.charges.map((c) => c.costMicros)).toEqual([22_000]);
  });

  it('records nothing and charges nothing for a request with no user behind it', async () => {
    const s = setup();
    await s.provider.complete(request({ context: undefined }));
    expect(s.charges).toEqual([]);
    expect(s.events).toEqual([]);
  });

  it('answers even when the charge cannot be written', async () => {
    const s = setup();
    (s.meter as unknown as { ledger: { charge: () => Promise<never> } }).ledger.charge = async () => {
      throw new Error('database is away');
    };
    await expect(s.provider.complete(request())).resolves.toMatchObject({ keyMode: 'APP_KEY' });
  });
});
