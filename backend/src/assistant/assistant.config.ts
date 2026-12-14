import type { ConfigService } from '@nestjs/config';

export type AiProvider = 'claude' | 'openai';

/**
 * About 50k tokens of conversation on top of the 10k-token fixed prompt. Past that, every step pays
 * to re-read old turns and answers get less sharp; the dev chats of November 2026 peaked near 11k.
 */
export const DEFAULT_COMPACT_AT_TOKENS = 60_000;

/**
 * The assistant's .env settings. The provider, model and key here are only the defaults: what answers is
 * decided per request by AiPlatformService (admin console > AI assistant), which reads the keys live.
 */
export class AssistantConfig {
  private constructor(
    readonly enabled: boolean,
    readonly provider: AiProvider,
    readonly model: string,
    readonly apiKey: string | undefined,
    /** Tools switched off without a deploy (ASSISTANT_DISABLED_TOOLS). */
    readonly disabledTools: ReadonlySet<string> = new Set(),
    /** A chat whose last model request reached this many tokens is summarized before its next message. */
    readonly compactAtTokens: number = DEFAULT_COMPACT_AT_TOKENS,
  ) {}

  static fromConfigService(config: ConfigService): AssistantConfig {
    const provider = config.get<AiProvider>('AI_PROVIDER') ?? 'claude';
    return new AssistantConfig(
      config.get<boolean>('ASSISTANT_ENABLED') === true,
      provider,
      provider === 'openai' ? config.get<string>('OPENAI_MODEL')! : config.get<string>('ANTHROPIC_MODEL')!,
      (provider === 'openai' ? config.get<string>('OPENAI_API_KEY') : config.get<string>('ANTHROPIC_API_KEY')) || undefined,
      new Set(
        (config.get<string>('ASSISTANT_DISABLED_TOOLS') ?? '')
          .split(',')
          .map((name) => name.trim())
          .filter(Boolean),
      ),
      Number(config.get('ASSISTANT_COMPACT_AT_TOKENS')) || DEFAULT_COMPACT_AT_TOKENS,
    );
  }
}
