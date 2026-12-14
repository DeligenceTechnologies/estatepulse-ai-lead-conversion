import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@/common/service/redis.service';
import { sha256Hex } from '@/common/utils/crypto';
import type { QueueEnv } from '@/common/utils/interface';
import { AuthErrorCode, authError } from './auth.constants';

/** Wrong passwords one account takes from one network address before that address is locked out of it for LOGIN_LOCK_SECS. */
export const LOGIN_MAX_FAILS = 10;
/** Wrong passwords one account takes from all addresses together before it is locked for everyone. */
export const LOGIN_MAX_FAILS_ACCOUNT = 50;
export const LOGIN_LOCK_SECS = 15 * 60;
/** A Redis call slower than this counts as Redis being down. */
const REDIS_TIMEOUT_MS = 1_500;

/** The hash field holding the count over all addresses. */
const ALL = 'all';

export const LOGIN_LOCKED_MESSAGE =
  'Too many wrong passwords for this account. Try again in 15 minutes, or use Forgot password to set a new one.';

/**
 * Failed sign-ins per account, counted two ways in one Redis hash per account:
 *
 *  - per network address: 10 wrong passwords lock that address out of the
 *    account. One address alone can no longer lock the real user out, which
 *    anyone who knew their email could do when the count was per account only.
 *  - all addresses together: 50 lock the account for everyone, because the
 *    per-IP limit in server.ts does nothing against guesses spread over many
 *    addresses. Reaching it now takes at least five of them.
 *
 * The window starts at the first wrong password; a right one, or a password
 * reset, clears both counts. Addresses with no account are counted the same
 * way, so a lock tells nobody which addresses have one. When Redis is down
 * nothing is counted and nobody is locked: the per-IP limit still stands.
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
    // `login-fails` (a hash) rather than the old `login-fail` (a counter), so a counter left from before cannot clash with it.
    return `${this.prefix}:login-fails:${sha256Hex(email.trim().toLowerCase()).slice(0, 32)}`;
  }

  /** The hash field for one address; hashed so no address is kept in Redis either. */
  private field(ip: string | null | undefined): string {
    return `ip:${sha256Hex(ip?.trim() || 'unknown').slice(0, 24)}`;
  }

  async assertNotLocked(email: string, ip?: string | null): Promise<void> {
    const counts = await this.call('read', () => this.redis.client.hmget(this.key(email), ALL, this.field(ip)));
    const [all, mine] = (counts ?? []).map((n) => Number(n ?? 0));
    if ((all ?? 0) >= LOGIN_MAX_FAILS_ACCOUNT || (mine ?? 0) >= LOGIN_MAX_FAILS) {
      throw authError(HttpStatus.TOO_MANY_REQUESTS, LOGIN_LOCKED_MESSAGE, AuthErrorCode.LOGIN_LOCKED);
    }
  }

  async recordFailure(email: string, ip?: string | null): Promise<void> {
    const key = this.key(email);
    const counts = await this.call('count', async () => {
      const all = await this.redis.client.hincrby(key, ALL, 1);
      if (all === 1) await this.redis.client.expire(key, LOGIN_LOCK_SECS);
      const mine = await this.redis.client.hincrby(key, this.field(ip), 1);
      return { all, mine };
    });
    if (counts?.mine === LOGIN_MAX_FAILS) {
      this.logger.warn(`Sign-in locked for one address for ${LOGIN_LOCK_SECS / 60} min after ${LOGIN_MAX_FAILS} wrong passwords (${key})`);
    }
    if (counts?.all === LOGIN_MAX_FAILS_ACCOUNT) {
      this.logger.warn(`Sign-in locked for every address for ${LOGIN_LOCK_SECS / 60} min after ${LOGIN_MAX_FAILS_ACCOUNT} wrong passwords (${key})`);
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
