import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, describe, expect, it } from 'vitest';
import { RedisService } from '@/common/service/redis.service';
import { CallSlots } from './call-slots';

/**
 * The dial claim on a phone number, on the Redis in backend/.env (local Docker for a dev Mac). Keys
 * live under a prefix made for this run and are deleted afterwards; nothing else is touched.
 * Run: npx vitest run -c vitest.integration.config.ts src/telnyx/calls/call-slots.int.ts
 */
const prefix = `int-test-${randomUUID()}`;
const config = {
  getOrThrow: () => process.env.REDIS_URL,
  get: (key: string) => (key === 'QUEUE_PREFIX' ? prefix : key === 'CALL_SLOT_TTL_MS' ? 60_000 : undefined),
} as unknown as ConfigService;
const redis = new RedisService(config as never);
const slots = new CallSlots(redis, config as never);

afterAll(async () => {
  const keys = await redis.client.keys(`${prefix}:*`);
  if (keys.length) await redis.client.del(...keys);
  await redis.client.quit();
});

describe('the dial claim on a number (real Redis)', () => {
  it('one holder at a time; the holder gets it again; a release by another holder does nothing', async () => {
    const number = '+12895550100';
    const results = await Promise.all(['job-a', 'job-b', 'job-c'].map((job) => slots.claimNumber('org-1', number, job)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const holder = ['job-a', 'job-b', 'job-c'][results.indexOf(true)];
    const other = holder === 'job-a' ? 'job-b' : 'job-a';

    expect(await slots.claimNumber('org-1', number, holder)).toBe(true);
    await slots.releaseNumber('org-1', number, other);
    expect(await slots.claimNumber('org-1', number, other)).toBe(false);

    await slots.releaseNumber('org-1', number, holder);
    expect(await slots.claimNumber('org-1', number, other)).toBe(true);
  });

  it('a claim nobody lets go lapses on its own; other numbers and other offices are not held by it', async () => {
    expect(await slots.claimNumber('org-1', '+14165550111', 'job-a', 300)).toBe(true);
    expect(await slots.claimNumber('org-1', '+14165550112', 'job-b')).toBe(true);
    expect(await slots.claimNumber('org-2', '+14165550111', 'job-b')).toBe(true);
    expect(await slots.claimNumber('org-1', '+14165550111', 'job-b')).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await slots.claimNumber('org-1', '+14165550111', 'job-b')).toBe(true);
  });
});
