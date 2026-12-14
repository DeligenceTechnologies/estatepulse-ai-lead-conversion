import { HttpException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { LOGIN_LOCK_SECS, LOGIN_MAX_FAILS, LOGIN_MAX_FAILS_ACCOUNT, LoginThrottleService } from './login-throttle.service';

function fakeRedis() {
  const store = new Map<string, Map<string, number>>();
  const ttl = new Map<string, number>();
  return {
    store,
    ttl,
    client: {
      hmget: vi.fn(async (k: string, ...fields: string[]) => fields.map((f) => (store.get(k)?.has(f) ? String(store.get(k)!.get(f)) : null))),
      hincrby: vi.fn(async (k: string, f: string, by: number) => {
        const hash = store.get(k) ?? new Map<string, number>();
        store.set(k, hash);
        const n = (hash.get(f) ?? 0) + by;
        hash.set(f, n);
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
const SAM = 'sam@example.com';
const HOME = '198.51.100.10';

function throttleWith(redis: ReturnType<typeof fakeRedis> | { client: Record<string, unknown> }) {
  return new LoginThrottleService(redis as never, config as never);
}

async function lockedError(throttle: LoginThrottleService, email: string, ip?: string): Promise<HttpException | null> {
  try {
    await throttle.assertNotLocked(email, ip);
    return null;
  } catch (error) {
    return error as HttpException;
  }
}

const fail = async (throttle: LoginThrottleService, times: number, ip: string, email = SAM) => {
  for (let i = 0; i < times; i++) await throttle.recordFailure(email, ip);
};

describe('LoginThrottleService', () => {
  it('locks one address out of an account after the last allowed wrong password, for 15 minutes', async () => {
    const redis = fakeRedis();
    const throttle = throttleWith(redis);

    await fail(throttle, LOGIN_MAX_FAILS - 1, '203.0.113.5');
    expect(await lockedError(throttle, SAM, '203.0.113.5')).toBeNull();

    await fail(throttle, 1, '203.0.113.5');
    const error = await lockedError(throttle, SAM, '203.0.113.5');
    expect(error?.getStatus()).toBe(429);
    expect(error?.getResponse()).toMatchObject({ code: 'LOGIN_LOCKED' });
    expect([...redis.ttl.values()]).toEqual([LOGIN_LOCK_SECS]);
    expect(redis.client.expire).toHaveBeenCalledTimes(1);
  });

  it('does not let one address lock the real user out', async () => {
    const throttle = throttleWith(fakeRedis());
    await fail(throttle, LOGIN_MAX_FAILS * 3, '203.0.113.5');
    expect(await lockedError(throttle, SAM, '203.0.113.5')).not.toBeNull();
    expect(await lockedError(throttle, SAM, HOME)).toBeNull();
  });

  it('locks the account for everyone once guesses spread over many addresses add up', async () => {
    const throttle = throttleWith(fakeRedis());
    const addresses = LOGIN_MAX_FAILS_ACCOUNT / LOGIN_MAX_FAILS;
    for (let a = 0; a < addresses; a++) await fail(throttle, LOGIN_MAX_FAILS, `203.0.113.${a}`);
    expect(await lockedError(throttle, SAM, HOME)).not.toBeNull();
  });

  it('counts per account, whatever the case or spaces of the address', async () => {
    const throttle = throttleWith(fakeRedis());
    for (let i = 0; i < LOGIN_MAX_FAILS; i++) await throttle.recordFailure(i % 2 ? ' Sam@Example.com' : SAM, HOME);

    expect(await lockedError(throttle, 'SAM@example.com ', HOME)).not.toBeNull();
    expect(await lockedError(throttle, 'kim@example.com', HOME)).toBeNull();
  });

  it('keeps no email or network address in Redis and keeps environments apart', async () => {
    const redis = fakeRedis();
    await throttleWith(redis).recordFailure(SAM, HOME);
    const [[key, hash]] = [...redis.store.entries()];
    expect(key).toMatch(/^test-env:login-fails:[0-9a-f]{32}$/);
    expect(key).not.toContain('sam');
    expect([...hash.keys()].join(' ')).not.toContain('198.51');
  });

  it('clear lifts both locks', async () => {
    const throttle = throttleWith(fakeRedis());
    for (let a = 0; a < LOGIN_MAX_FAILS_ACCOUNT / LOGIN_MAX_FAILS; a++) await fail(throttle, LOGIN_MAX_FAILS, `203.0.113.${a}`);
    await throttle.clear(SAM);
    expect(await lockedError(throttle, SAM, '203.0.113.0')).toBeNull();
    expect(await lockedError(throttle, SAM, HOME)).toBeNull();
  });

  it('lets sign-in through when Redis fails', async () => {
    const down = () => Promise.reject(new Error('ECONNREFUSED'));
    const throttle = throttleWith({ client: { hmget: down, hincrby: down, expire: down, del: down } });
    await expect(throttle.recordFailure(SAM, HOME)).resolves.toBeUndefined();
    await expect(throttle.assertNotLocked(SAM, HOME)).resolves.toBeUndefined();
    await expect(throttle.clear(SAM)).resolves.toBeUndefined();
  });

  it('does not wait on a Redis that never answers', async () => {
    vi.useFakeTimers();
    try {
      const hang = () => new Promise(() => undefined);
      const throttle = throttleWith({ client: { hmget: hang } });
      const check = throttle.assertNotLocked(SAM, HOME);
      await vi.advanceTimersByTimeAsync(2_000);
      await expect(check).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
