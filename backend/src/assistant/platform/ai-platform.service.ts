import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';
import { PrismaService } from '@/common/prisma/prisma.service';
import { ClaudeProvider } from '../providers/claude.provider';
import type { ModelProvider, TokenUsage } from '../providers/model-provider';
import { OpenAIProvider } from '../providers/openai.provider';
import { categorizeAiError, type AiErrorCategory } from './ai-errors';
import { AiKeys, type AiProvider } from './ai-keys';
import { BUILT_IN_PRICES, costMicrosIn, sortByPrefix, type PriceEntry } from './pricing';

export const AI_PROVIDERS: readonly AiProvider[] = ['claude', 'openai'];
/** How hard Claude thinks before answering. Higher is slower and costs more (more output tokens). */
export const AI_EFFORTS = ['low', 'medium', 'high'] as const;
export type AiEffort = (typeof AI_EFFORTS)[number];
export const DEFAULT_EFFORT: AiEffort = 'medium';

/** What the assistant runs on right now, for every office. */
export interface AiRuntime {
  /** ASSISTANT_ENABLED in the .env: the server-level switch, which the admin console cannot override. */
  serverEnabled: boolean;
  /** The admin console's switch. */
  adminEnabled: boolean;
  provider: AiProvider;
  /** The model of `provider`. */
  model: string;
  claudeModel: string;
  openaiModel: string;
  effort: AiEffort;
  /** Each office's monthly allowance while billing is not enforced; null = the highest plan's. */
  defaultBudgetMicros: number | null;
  /** The provider's API key is in the .env. */
  keySet: boolean;
  /** Offices can use the assistant: both switches are on and the key is there. */
  enabled: boolean;
  /** 'env' until someone saves settings in the admin console. */
  source: 'admin' | 'env';
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface PriceRow {
  id: string;
  provider: AiProvider;
  model: string;
  label: string | null;
  inputUsd: number;
  outputUsd: number;
  cacheReadUsd: number;
  cacheWriteUsd: number;
  cacheWrite1hUsd: number;
  longPromptTokens: number | null;
  longPromptMultiplier: number | null;
  updatedAt: string;
}

export interface ModelCheck {
  ok: boolean;
  ms: number;
  /** The provider's own name for the model, when it answered. */
  displayName: string | null;
  message: string | null;
}

/** The result of asking a provider whether a key may use a model: a free lookup, no tokens spent. */
export interface KeyProbe {
  ok: boolean;
  ms: number;
  displayName: string | null;
  /** Why not, when it failed. */
  category: AiErrorCategory | null;
}

/** A model a user may pick for their own key. */
export interface ModelChoice {
  model: string;
  label: string;
}

/** Providers built for users' own keys are kept for reuse, up to this many (one per key, model and effort). */
const MAX_PERSONAL_PROVIDERS = 200;

/** Settings and prices are read again at most this often, so every server picks up a change within seconds. */
const SETTINGS_TTL_MS = 10_000;
const PRICES_TTL_MS = 30_000;

const isProvider = (v: unknown): v is AiProvider => v === 'claude' || v === 'openai';
const isEffort = (v: unknown): v is AiEffort => (AI_EFFORTS as readonly string[]).includes(v as string);

export const toRates = (r: PriceRow): PriceEntry => {
  const base = { input: r.inputUsd, output: r.outputUsd, cacheRead: r.cacheReadUsd, cacheWrite: r.cacheWriteUsd, cacheWrite1h: r.cacheWrite1hUsd };
  const m = r.longPromptMultiplier;
  return {
    model: r.model,
    rates:
      r.longPromptTokens && m && m > 0
        ? {
            ...base,
            longPrompt: {
              tokens: r.longPromptTokens,
              rates: { input: base.input * m, output: base.output * m, cacheRead: base.cacheRead * m, cacheWrite: base.cacheWrite * m, cacheWrite1h: base.cacheWrite1h * m },
            },
          }
        : base,
  };
};

/**
 * The platform-wide setup of Ask RealtyVA that RealtyVA staff change from the admin console without a
 * deploy: the provider and model that answer, Claude's effort, the price list every request is costed
 * with, and the monthly allowances. The .env gives the defaults (and the API keys, which stay there).
 */
@Injectable()
export class AiPlatformService {
  private readonly logger = new Logger(AiPlatformService.name);
  private runtimeCache: { at: number; value: AiRuntime } | null = null;
  private pricesCache: { at: number; rows: PriceRow[]; entries: PriceEntry[] } | null = null;
  private built: { key: string; provider: ModelProvider } | null = null;
  /** Keyed by a hash of provider, model, effort and key, so the key itself is never a map key. */
  private readonly personalBuilt = new Map<string, ModelProvider>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly keys: AiKeys,
  ) {}

  /** The .env's choice, used until the admin console saves its own. */
  envDefaults(): { serverEnabled: boolean; provider: AiProvider; claudeModel: string; openaiModel: string } {
    const provider = this.config.get<string>('AI_PROVIDER');
    return {
      serverEnabled: this.config.get<boolean>('ASSISTANT_ENABLED') === true,
      provider: isProvider(provider) ? provider : 'claude',
      claudeModel: this.config.get<string>('ANTHROPIC_MODEL') || 'claude-sonnet-5-6',
      openaiModel: this.config.get<string>('OPENAI_MODEL') || 'gpt-6.2-sol',
    };
  }

  async runtime(): Promise<AiRuntime> {
    const cached = this.runtimeCache;
    if (cached && Date.now() - cached.at < SETTINGS_TTL_MS) return cached.value;
    const env = this.envDefaults();
    let row: Awaited<ReturnType<PrismaService['aiPlatformSettings']['findUnique']>> = null;
    try {
      row = await this.prisma.aiPlatformSettings.findUnique({ where: { id: 1 } });
    } catch (error) {
      // The assistant keeps running on the .env's choice (or the last one read) when the table cannot be read.
      this.logger.warn(`AI settings unavailable, using ${cached ? 'the last ones read' : 'the .env'}: ${(error as Error).message}`);
      if (cached) return cached.value;
    }
    const provider = isProvider(row?.provider) ? row.provider : env.provider;
    const claudeModel = row?.claudeModel || env.claudeModel;
    const openaiModel = row?.openaiModel || env.openaiModel;
    const adminEnabled = row?.enabled ?? true;
    const keySet = Boolean(this.keys.get(provider));
    const value: AiRuntime = {
      serverEnabled: env.serverEnabled,
      adminEnabled,
      provider,
      model: provider === 'openai' ? openaiModel : claudeModel,
      claudeModel,
      openaiModel,
      effort: isEffort(row?.effort) ? row.effort : DEFAULT_EFFORT,
      defaultBudgetMicros: row?.defaultBudgetMicros == null ? null : Number(row.defaultBudgetMicros),
      keySet,
      enabled: env.serverEnabled && adminEnabled && keySet,
      source: row ? 'admin' : 'env',
      updatedAt: row?.updatedAt.toISOString() ?? null,
      updatedBy: row?.updatedBy ?? null,
    };
    this.runtimeCache = { at: Date.now(), value };
    return value;
  }

  async enabled(): Promise<boolean> {
    return (await this.runtime()).enabled;
  }

  /** The provider that answers now, built again only when the provider, model, effort or key changed. Null when switched off. */
  async provider(): Promise<ModelProvider | null> {
    const rt = await this.runtime();
    if (!rt.enabled) return null;
    const key = this.keys.get(rt.provider);
    if (!key) return null;
    const id = `${rt.provider}|${rt.model}|${rt.effort}|${key}`;
    if (this.built?.key !== id) {
      if (this.built) this.logger.log(`Assistant now answers with ${rt.provider} ${rt.model} (effort ${rt.effort})`);
      this.built = { key: id, provider: rt.provider === 'openai' ? new OpenAIProvider(key, rt.model) : new ClaudeProvider(key, rt.model, undefined, rt.effort) };
    }
    return this.built.provider;
  }

  /**
   * Both on/off switches (the .env's and the admin console's), whether or not RealtyVA's own key is set:
   * what a user who brings their own key needs for the assistant to answer them.
   */
  async switchesOn(): Promise<boolean> {
    const rt = await this.runtime();
    return rt.serverEnabled && rt.adminEnabled;
  }

  /** The model RealtyVA's key answers with for this provider: the default for a user's own key with no model picked. */
  async defaultModel(provider: AiProvider): Promise<string> {
    const rt = await this.runtime();
    return provider === 'openai' ? rt.openaiModel : rt.claudeModel;
  }

  /**
   * A provider that answers with a user's own key. Null when the assistant is switched off. The same
   * effort as RealtyVA's own key applies, so answers behave the same whichever key pays.
   */
  async personalProvider(provider: AiProvider, model: string, apiKey: string): Promise<ModelProvider | null> {
    const rt = await this.runtime();
    if (!rt.serverEnabled || !rt.adminEnabled) return null;
    const id = createHash('sha256').update(`${provider}|${model}|${rt.effort}|${apiKey}`).digest('hex');
    let built = this.personalBuilt.get(id);
    if (built) {
      // Most recently used last, so the oldest is the one dropped.
      this.personalBuilt.delete(id);
    } else {
      built = provider === 'openai' ? new OpenAIProvider(apiKey, model) : new ClaudeProvider(apiKey, model, undefined, rt.effort);
      if (this.personalBuilt.size >= MAX_PERSONAL_PROVIDERS) {
        const oldest = this.personalBuilt.keys().next().value;
        if (oldest !== undefined) this.personalBuilt.delete(oldest);
      }
    }
    this.personalBuilt.set(id, built);
    return built;
  }

  /** The models a user may pick for their own key: the price list's for that provider, the platform's own first. */
  async modelChoices(provider: AiProvider): Promise<ModelChoice[]> {
    const fallback = await this.defaultModel(provider);
    const rows = (await this.prices()).filter((r) => r.provider === provider);
    const listed: ModelChoice[] = rows.length
      ? rows.map((r) => ({ model: r.model, label: r.label || r.model }))
      : BUILT_IN_PRICES.filter((e) => (provider === 'openai' ? e.model.startsWith('gpt-') : e.model.startsWith('claude-'))).map((e) => ({ model: e.model, label: e.model }));
    const first = listed.find((c) => c.model === fallback) ?? { model: fallback, label: fallback };
    return [first, ...listed.filter((c) => c.model !== fallback)];
  }

  /** Asks the provider whether this key may use this model. A free lookup: no tokens are spent. */
  async probeKey(provider: AiProvider, apiKey: string, model: string): Promise<KeyProbe> {
    const started = Date.now();
    try {
      const displayName = await retrieveModel(provider, apiKey, model);
      return { ok: true, ms: Date.now() - started, displayName, category: null };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, displayName: null, category: categorizeAiError(error) };
    }
  }

  /**
   * For staff tools in the admin console (e.g. writing an email): every provider with a key, the
   * chosen one first, each with its saved model. Unlike provider(), the on/off switches (which are
   * about customers' assistant) do not apply.
   */
  async staffProviders(): Promise<{ provider: ModelProvider; label: string }[]> {
    const rt = await this.runtime();
    const order: AiProvider[] = rt.provider === 'openai' ? ['openai', 'claude'] : ['claude', 'openai'];
    return order.flatMap((p) => {
      const key = this.keys.get(p);
      if (!key) return [];
      const model = p === 'openai' ? rt.openaiModel : rt.claudeModel;
      return [{ provider: p === 'openai' ? new OpenAIProvider(key, model) : new ClaudeProvider(key, model, undefined, rt.effort), label: `${p === 'openai' ? 'OpenAI' : 'Claude'} ${model}` }];
    });
  }

  async prices(): Promise<PriceRow[]> {
    return (await this.loadPrices()).rows;
  }

  async costMicros(model: string, usage: TokenUsage): Promise<number> {
    return costMicrosIn((await this.loadPrices()).entries, model, usage);
  }

  /** The allowance RealtyVA staff set for one office, in micro-dollars; null = the plan's. */
  async adminBudgetMicros(orgId: string): Promise<number | null> {
    const row = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { assistantAdminBudgetMicros: true } });
    return row?.assistantAdminBudgetMicros == null ? null : Number(row.assistantAdminBudgetMicros);
  }

  /** After a change in the admin console: this server uses it at once, the others within seconds. */
  invalidate(): void {
    this.runtimeCache = null;
    this.pricesCache = null;
  }

  keyInfo(provider: AiProvider) {
    return this.keys.info(provider);
  }

  /** Asks the provider whether this key can use this model (a free lookup, no tokens spent). */
  async checkModel(provider: AiProvider, model: string): Promise<ModelCheck> {
    const key = this.keys.get(provider);
    const started = Date.now();
    if (!key) return { ok: false, ms: 0, displayName: null, message: `${this.keys.info(provider).variable} is not set in the server's .env.` };
    try {
      const displayName = await retrieveModel(provider, key, model);
      return { ok: true, ms: Date.now() - started, displayName, message: null };
    } catch (error) {
      return { ok: false, ms: Date.now() - started, displayName: null, message: describeCheckError(provider, model, error) };
    }
  }

  private async loadPrices(): Promise<{ rows: PriceRow[]; entries: PriceEntry[] }> {
    const cached = this.pricesCache;
    if (cached && Date.now() - cached.at < PRICES_TTL_MS) return cached;
    try {
      const found = await this.prisma.aiModelPrice.findMany({ orderBy: [{ provider: 'asc' }, { model: 'asc' }] });
      const rows: PriceRow[] = found.flatMap((r) =>
        isProvider(r.provider)
          ? [
              {
                id: r.id,
                provider: r.provider,
                model: r.model,
                label: r.label,
                inputUsd: Number(r.inputUsd),
                outputUsd: Number(r.outputUsd),
                cacheReadUsd: Number(r.cacheReadUsd),
                cacheWriteUsd: Number(r.cacheWriteUsd),
                cacheWrite1hUsd: Number(r.cacheWrite1hUsd),
                longPromptTokens: r.longPromptTokens,
                longPromptMultiplier: r.longPromptMultiplier == null ? null : Number(r.longPromptMultiplier),
                updatedAt: r.updatedAt.toISOString(),
              },
            ]
          : [],
      );
      // An empty list would make every request cost the fallback; the built-in prices are better than that.
      const entries = rows.length ? sortByPrefix(rows.map(toRates)) : BUILT_IN_PRICES;
      this.pricesCache = { at: Date.now(), rows, entries };
      return this.pricesCache;
    } catch (error) {
      this.logger.warn(`AI price list unavailable, using ${cached ? 'the last one read' : 'the built-in prices'}: ${(error as Error).message}`);
      return cached ?? { rows: [], entries: BUILT_IN_PRICES };
    }
  }
}

/** The provider's own name for the model; throws the SDK's error when the key or model is refused. */
async function retrieveModel(provider: AiProvider, apiKey: string, model: string): Promise<string> {
  if (provider === 'claude') {
    const info = await new Anthropic({ apiKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
    return info.display_name;
  }
  const info = await new OpenAI({ apiKey, maxRetries: 0, timeout: 15_000 }).models.retrieve(model);
  return info.id;
}

function describeCheckError(provider: AiProvider, model: string, error: unknown): string {
  if (provider === 'claude') {
    if (error instanceof Anthropic.NotFoundError) return `Anthropic has no model called "${model}" for this key.`;
    if (error instanceof Anthropic.AuthenticationError) return 'Anthropic refused the API key. Check ANTHROPIC_API_KEY in the .env.';
    if (error instanceof Anthropic.PermissionDeniedError) return `This key may not use "${model}".`;
    if (error instanceof Anthropic.RateLimitError) return 'Anthropic is rate limiting this key right now. Try again in a minute.';
    if (error instanceof Anthropic.APIConnectionError) return 'Could not reach Anthropic from the server.';
    if (error instanceof Anthropic.APIError) return `Anthropic answered ${error.status ?? 'an error'}: ${error.message.slice(0, 200)}`;
  } else {
    if (error instanceof OpenAI.NotFoundError) return `OpenAI has no model called "${model}" for this key.`;
    if (error instanceof OpenAI.AuthenticationError) return 'OpenAI refused the API key. Check OPENAI_API_KEY in the .env.';
    if (error instanceof OpenAI.PermissionDeniedError) return `This key may not use "${model}".`;
    if (error instanceof OpenAI.RateLimitError) return 'OpenAI is rate limiting this key right now. Try again in a minute.';
    if (error instanceof OpenAI.APIConnectionError) return 'Could not reach OpenAI from the server.';
    if (error instanceof OpenAI.APIError) return `OpenAI answered ${error.status ?? 'an error'}: ${error.message.slice(0, 200)}`;
  }
  return (error as Error)?.message?.slice(0, 200) ?? 'The check failed.';
}
