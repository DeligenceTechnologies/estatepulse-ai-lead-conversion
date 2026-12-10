import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import type { QueueEnv } from '@/common/utils/interface';
import { AuthErrorCode, authError } from './auth.constants';

/** Wrong passwords one account takes before it is locked for LOGIN_LOCK_SECS. */
export const LOGIN_MAX_FAILS = 10;
export const LOGIN_LOCK_SECS = 15 * 60;
/** A Redis call slower than this counts as Redis being down. */
const REDIS_TIMEOUT_MS = 1_500;

export const LOGIN_LOCKED_MESSAGE =
  'Too many wrong passwords for this account. Try again in 15 minutes, or use Forgot password to set a new one.';

/**
 * Failed sign-ins per account, whatever addresses they come from: the per-IP
 * limit in server.ts does nothing against guesses spread over many IPs. The
 * window starts at the first wrong password; a right one, or a password reset,
 * clears it. Addresses with no account are counted the same way, so a lock
 * tells nobody which addresses have one. When Redis is down nothing is
 * counted and nobody is locked: the per-IP limit still stands.
 */
@Injectable()
export class LoginThrottleService {
  private readonly logger = new Logger(LoginThrottleService.name);
  private readonly prefix: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<QueueEnv, true>,
  ) {
    // Environments that share one Redis keep their own counts.
    this.prefix = config.get('QUEUE_PREFIX', { infer: true }) ?? 'realtyva';
  }

  private key(email: string): string {
    return `${this.prefix}:login-fail:${sha256Hex(email.trim().toLowerCase()).slice(0, 32)}`;
  }

  async assertNotLocked(email: string): Promise<void> {
    const fails = Number(await this.call('read', () => this.redis.client.get(this.key(email))));
    if (fails >= LOGIN_MAX_FAILS) {
      throw authError(HttpStatus.TOO_MANY_REQUESTS, LOGIN_LOCKED_MESSAGE, AuthErrorCode.LOGIN_LOCKED);
    }
  }

  async recordFailure(email: string): Promise<void> {
    const key = this.key(email);
    const fails = await this.call('count', async () => {
      const n = await this.redis.client.incr(key);
      if (n === 1) await this.redis.client.expire(key, LOGIN_LOCK_SECS);
      return n;
    });
    if (fails === LOGIN_MAX_FAILS) {
      this.logger.warn(`Sign-in locked for ${LOGIN_LOCK_SECS / 60} min after ${fails} wrong passwords (${key})`);
    }
  }

  async clear(email: string): Promise<void> {
    await this.call('clear', () => this.redis.client.del(this.key(email)));
  }

  /** null when Redis fails or is slow: sign-in never waits on it or breaks because of it. */
  private async call<T>(what: string, work: () => Promise<T>): Promise<T | null> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        work(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`no answer in ${REDIS_TIMEOUT_MS} ms`)), REDIS_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      this.logger.warn(`Sign-in limit ${what} failed: ${(error as Error)?.message ?? String(error)}`);
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
