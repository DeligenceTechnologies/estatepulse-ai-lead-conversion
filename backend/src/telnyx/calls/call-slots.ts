import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@/common/service/redis.service';
import type { QueueEnv } from '@/common/utils/interface';

const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZSCORE', KEYS[1], ARGV[3]) then return 1 end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[3])
return 1
`;

const RENAME = `
local score = redis.call('ZSCORE', KEYS[1], ARGV[1])
if not score then return 0 end
redis.call('ZREM', KEYS[1], ARGV[1])
redis.call('ZADD', KEYS[1], score, ARGV[2])
return 1
`;

// The dial claim on one phone number: taken if free or already this holder's, kept for ttl ms.
const CLAIM_NUMBER = `
local holder = redis.call('GET', KEYS[1])
if holder and holder ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
return 1
`;

const RELEASE_NUMBER = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0
`;

/**
 * How long a dial claim on a number lasts when it is not released: longer than a dial takes, so a
 * server that stopped mid-dial still keeps a second job off the number until the call's own record
 * (from its webhooks) holds it instead.
 */
export const NUMBER_CLAIM_MS = 2 * 60_000;

@Injectable()
export class CallSlots {
  private readonly ttlMs: number;
  private readonly prefix: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService<QueueEnv, true>,
  ) {
    this.ttlMs = config.get('CALL_SLOT_TTL_MS', { infer: true });
    this.prefix = config.get('QUEUE_PREFIX', { infer: true });
  }

  private key(orgId: string): string {
    return `${this.prefix}:calls:active:${orgId}`;
  }

  async acquire(orgId: string, slotId: string, limit: number): Promise<boolean> {
    const now = Date.now();
    const taken = await this.redis.client.eval(ACQUIRE, 1, this.key(orgId), now, limit, slotId, now + this.ttlMs);
    return Number(taken) === 1;
  }

  async rename(orgId: string, from: string, to: string): Promise<void> {
    await this.redis.client.eval(RENAME, 1, this.key(orgId), from, to);
  }

  async extend(orgId: string, slotId: string): Promise<void> {
    await this.redis.client.zadd(this.key(orgId), 'XX', Date.now() + this.ttlMs, slotId);
  }

  async release(orgId: string, slotId: string): Promise<void> {
    await this.redis.client.zrem(this.key(orgId), slotId);
  }

  private numberKey(orgId: string, number: string): string {
    return `${this.prefix}:calls:dialing:${orgId}:${number}`;
  }

  /**
   * Claims the right to dial one number, so two jobs for the same person (a callback and a sequence
   * call, or two leads sharing a phone) can't both pass the "no live call" check and ring them at
   * once. The holder is the job id; its own retry gets the claim again.
   */
  async claimNumber(orgId: string, number: string, holder: string, ttlMs = NUMBER_CLAIM_MS): Promise<boolean> {
    const taken = await this.redis.client.eval(CLAIM_NUMBER, 1, this.numberKey(orgId, number), holder, ttlMs);
    return Number(taken) === 1;
  }

  /** Lets the number go, only if this holder still has it. */
  async releaseNumber(orgId: string, number: string, holder: string): Promise<void> {
    await this.redis.client.eval(RELEASE_NUMBER, 1, this.numberKey(orgId, number), holder);
  }

  async inUse(orgId: string): Promise<number> {
    const key = this.key(orgId);
    await this.redis.client.zremrangebyscore(key, '-inf', Date.now());
    return this.redis.client.zcard(key);
  }
}
