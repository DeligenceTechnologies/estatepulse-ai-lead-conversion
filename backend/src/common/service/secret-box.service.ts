import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { IntegrationEnv } from '@/common/utils/interface';

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12;

/**
 * AES-256-GCM with a random IV: "v1.<iv>.<tag>.<data>" (base64url). `aad` binds the ciphertext to the
 * row it belongs to; pass the same value to `openSealed`. Shared by every service that seals secrets.
 */
export function sealWith(key: Buffer, plaintext: string, aad?: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  if (aad) cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const parts = [iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url'));
  return [VERSION, ...parts].join('.');
}

/** Throws when the value was not sealed with this key and `aad`, or was changed since. */
export function openSealed(key: Buffer, sealed: string, aad?: string): string {
  const [version, iv, tag, data] = sealed.split('.');
  if (version !== VERSION || !iv || !tag || data === undefined) {
    throw new Error('Unrecognised sealed secret');
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, 'base64url'));
  if (aad) decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

@Injectable()
export class SecretBoxService {
  private readonly key?: Buffer;

  constructor(config: ConfigService<IntegrationEnv, true>) {
    const raw = config.get('INTEGRATION_ENCRYPTION_KEY', { infer: true });
    const key = raw ? Buffer.from(raw, 'base64') : undefined;
    if (key && key.length !== 32) {
      throw new Error('INTEGRATION_ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');
    }
    this.key = key;
  }

  get enabled(): boolean {
    return this.key !== undefined;
  }

  /** `aad` binds the ciphertext to the row it belongs to; pass the same value to `open`. */
  seal(plaintext: string, aad?: string): string {
    return sealWith(this.requireKey(), plaintext, aad);
  }

  open(sealed: string, aad?: string): string {
    return openSealed(this.requireKey(), sealed, aad);
  }

  private requireKey(): Buffer {
    if (!this.key) {
      throw new ServiceUnavailableException('Integrations are not configured on this server (INTEGRATION_ENCRYPTION_KEY is missing).');
    }
    return this.key;
  }
}
