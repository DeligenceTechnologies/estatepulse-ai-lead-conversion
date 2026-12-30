import type { TokenUsage } from '../providers/model-provider';

/** US dollars per million tokens. */
export interface Rates {
  input: number;
  output: number;
  cacheRead: number;
  /** A 5-minute cache write. */
  cacheWrite: number;
  /** A 1-hour cache write. */
  cacheWrite1h: number;
  /** A model priced by prompt length: above `tokens` (input, cache reads and writes together), every token costs `rates`. */
  longPrompt?: { tokens: number; rates: Rates };
}

/** One row of the price list: `model` is matched as a prefix of the model id the provider answers with. */
export interface PriceEntry {
  model: string;
  rates: Rates;
}

const gpt = (input: number, output: number, cacheRead: number): Rates => ({ input, output, cacheRead, cacheWrite: 0, cacheWrite1h: 0 });

/**
 * The prices built into the code: used when the price list in the database cannot be read, and by tests.
 * Claude rates from platform.claude.com/docs/en/about-claude/pricing, 2026-12-10. GPT-6.2 Sol rates as listed
 * on 2026-12-29 ($2 / $10, cached input $0.10, doubled input above 272,000 prompt tokens): confirm them on
 * OpenAI's pricing page. The admin console edits
 * the list in the database (ai_model_prices), which starts as a copy of this one.
 */
export const BUILT_IN_PRICES: PriceEntry[] = sortByPrefix([
  { model: 'claude-opus-5-6', rates: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 } },
  { model: 'claude-sonnet-5-6', rates: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } },
  { model: 'claude-opus-5-5', rates: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, cacheWrite1h: 8 } },
  { model: 'claude-sonnet-5-5', rates: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, cacheWrite1h: 4 } },
  {
    model: 'claude-haiku-5-5',
    rates: {
      input: 0.1,
      output: 0.5,
      cacheRead: 0.01,
      cacheWrite: 0.125,
      cacheWrite1h: 0.2,
      longPrompt: { tokens: 100_000, rates: { input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625, cacheWrite1h: 1 } },
    },
  },
  { model: 'gpt-6.2-sol', rates: { ...gpt(2, 10, 0.1), longPrompt: { tokens: 272_000, rates: gpt(4, 20, 0.2) } } },
  { model: 'gpt-5-nano', rates: gpt(0.05, 0.4, 0.005) },
  { model: 'gpt-5-mini', rates: gpt(0.25, 2, 0.025) },
  { model: 'gpt-5', rates: gpt(1.25, 10, 0.125) },
  { model: 'gpt-4.1-mini', rates: gpt(0.4, 1.6, 0.1) },
  { model: 'gpt-4.1', rates: gpt(2, 8, 0.5) },
  { model: 'gpt-4o-mini', rates: gpt(0.15, 0.6, 0.075) },
  { model: 'gpt-4o', rates: gpt(2.5, 10, 1.25) },
]);

/** Longest prefix first, so 'gpt-5-mini' wins over 'gpt-5'. */
export function sortByPrefix(entries: PriceEntry[]): PriceEntry[] {
  return [...entries].sort((a, b) => b.model.length - a.model.length);
}

/** Every input token of one request, whether billed fresh, read from the cache or written to it. */
export const promptTokens = (u: TokenUsage): number => u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens + u.cacheWrite1hTokens;

/** The most expensive rates in a list, charged for a model that is not on it so an unpriced model never looks free. */
export function highestRates(entries: PriceEntry[]): Rates {
  return entries.reduce<Rates>(
    (top, e) => (e.rates.input + e.rates.output > top.input + top.output ? e.rates : top),
    entries[0]?.rates ?? BUILT_IN_PRICES.find((e) => e.model === 'claude-opus-5-5')!.rates,
  );
}

/** The entry whose prefix matches the model, or null. `entries` must be sorted by sortByPrefix. */
export const priceEntryFor = (entries: PriceEntry[], model: string): PriceEntry | null => entries.find((e) => model.startsWith(e.model)) ?? null;

/** Dollars per million tokens times tokens is exactly micro-dollars. */
export function costMicrosIn(entries: PriceEntry[], model: string, u: TokenUsage): number {
  const base = priceEntryFor(entries, model)?.rates ?? highestRates(entries);
  const r = base.longPrompt && promptTokens(u) > base.longPrompt.tokens ? base.longPrompt.rates : base;
  return Math.ceil(
    u.inputTokens * r.input + u.outputTokens * r.output + u.cacheReadTokens * r.cacheRead + u.cacheWriteTokens * r.cacheWrite + u.cacheWrite1hTokens * r.cacheWrite1h,
  );
}
