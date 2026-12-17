import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '@/common/errors/app-error';
import { openSealed, sealWith } from '@/common/service/secret-box.service';

/**
 * Seals organizations' own AI API keys with AES-256-GCM under AI_KEY_ENCRYPTION_KEY, a key of its own (not the
 * integrations' key), so either can be rotated or leak without exposing the other. The key lives in the
 * server's .env only. A sealed value is bound to its organization and provider (`aad`), so one copied to another
 * row does not open.
 */
@Injectable()
export class AiKeyVault {
  private readonly key?: Buffer;

  constructor(config: ConfigService) {
    const raw = config.get<string>('AI_KEY_ENCRYPTION_KEY');
    const key = raw ? Buffer.from(raw, 'base64') : undefined;
    if (key && key.length !== 32) {
      throw new Error('AI_KEY_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
    }
    this.key = key;
  }

  /** False when AI_KEY_ENCRYPTION_KEY is not set: personal keys cannot be saved or used on this server. */
  get enabled(): boolean {
    return this.key !== undefined;
  }

  /** Throws the "not set up on this server" error when there is no encryption key. */
  assertEnabled(): void {
    this.requireKey();
  }

  seal(apiKey: string, orgId: string, provider: string): string {
    return sealWith(this.requireKey(), apiKey, aad(orgId, provider));
  }

  /** Throws when the value was sealed for another organization or provider, with another key, or was changed. */
  open(sealed: string, orgId: string, provider: string): string {
    return openSealed(this.requireKey(), sealed, aad(orgId, provider));
  }

  private requireKey(): Buffer {
    if (!this.key) {
      throw new AppError('AI_PERSONAL_KEYS_UNAVAILABLE', 'Connecting your own API key is not set up on this server yet. Please contact support.', undefined, 503);
    }
    return this.key;
  }
}

const aad = (orgId: string, provider: string) => `org-ai-key:${orgId}:${provider}`;
