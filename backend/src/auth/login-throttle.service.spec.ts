import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { LOGIN_LOCK_SECS, LOGIN_MAX_FAILS, LoginThrottleService } from './login-throttle.service';

function fakeRedis() {
  const store = new Map<string, number>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    client: {
      get: vi.fn(async (k: string) => (store.has(k) ? String(store.get(k)) : null)),
      incr: vi.fn(async (k: string) => {
        const n = (store.get(k) ?? 0) + 1;
        store.set(k, n);
        return n;
      }),
      expire: vi.fn(async (k: string, secs: number) => {
        ttl.set(k, secs);
        return 1;
      }),
      del: vi.fn(async (k: string) => Number(store.delete(k))),
    },
  };
}

const config = { get: () => 'test-env' };

function throttleWith(redis: ReturnType<typeof fakeRedis> | { client: Record<string, unknown> }) {
  return new LoginThrottleService(redis as never, config as never);
}

async function lockedError(throttle: LoginThrottleService, email: string): Promise<HttpException | null> {
  try {
    await throttle.assertNotLocked(email);
    return null;
  } catch (error) {
    return error as HttpException;
  }
}

describe('LoginThrottleService', () => {
  it('locks an account after the last allowed wrong password, for 15 minutes', async () => {
    const redis = fakeRedis();
    const throttle = throttleWith(redis);

    for (let i = 0; i < LOGIN_MAX_FAILS - 1; i++) await throttle.recordFailure('sam@example.com');
    expect(await lockedError(throttle, 'sam@example.com')).toBeNull();

    await throttle.recordFailure('sam@example.com');
    const error = await lockedError(throttle, 'sam@example.com');
    expect(error?.getStatus()).toBe(429);
    expect(error?.getResponse()).toMatchObject({ code: 'LOGIN_LOCKED' });
    expect([...redis.ttl.values()]).toEqual([LOGIN_LOCK_SECS]);
    expect(redis.client.expire).toHaveBeenCalledTimes(1);
  });

  it('counts per account, whatever the case or spaces of the address', async () => {
    const redis = fakeRedis();
    const throttle = throttleWith(redis);
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) await throttle.recordFailure(i % 2 ? ' Sam@Example.com' : 'sam@example.com');

    expect(await lockedError(throttle, 'SAM@example.com ')).not.toBeNull();
    expect(await lockedError(throttle, 'kim@example.com')).toBeNull();
  });

  it('keeps no address in Redis and keeps environments apart', async () => {
    const redis = fakeRedis();
    await throttleWith(redis).recordFailure('sam@example.com');
    const [key] = [...redis.store.keys()];
    expect(key).toMatch(/^test-env:login-fail:[0-9a-f]{32}$/);
    expect(key).not.toContain('sam');
  });

  it('clear lifts the lock', async () => {
    const redis = fakeRedis();
    const throttle = throttleWith(redis);
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) await throttle.recordFailure('sam@example.com');
    await throttle.clear('sam@example.com');
    expect(await lockedError(throttle, 'sam@example.com')).toBeNull();
  });

  it('lets sign-in through when Redis fails', async () => {
    const down = () => Promise.reject(new Error('ECONNREFUSED'));
    const throttle = throttleWith({ client: { get: down, incr: down, expire: down, del: down } });
    await expect(throttle.recordFailure('sam@example.com')).resolves.toBeUndefined();
    await expect(throttle.assertNotLocked('sam@example.com')).resolves.toBeUndefined();
    await expect(throttle.clear('sam@example.com')).resolves.toBeUndefined();
  });

  it('does not wait on a Redis that never answers', async () => {
    vi.useFakeTimers();
    try {
      const hang = () => new Promise(() => undefined);
      const throttle = throttleWith({ client: { get: hang } });
      const check = throttle.assertNotLocked('sam@example.com');
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(check).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
