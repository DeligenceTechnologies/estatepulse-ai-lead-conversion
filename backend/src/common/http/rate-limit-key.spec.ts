import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { makeRateLimitKey } from './rate-limit-key';

const SECRET = 'a'.repeat(40);
const key = makeRateLimitKey(SECRET);
const req = (authorization?: string) => ({ headers: authorization ? { authorization } : {}, ip: '203.0.113.7' }) as any;
const sign = (secret: string, expiresIn = 600) => new JwtService({ secret }).sign({ sub: 'u-1', orgId: 'o-1', sid: 's-1' }, { expiresIn });

describe('makeRateLimitKey', () => {
  it('counts a valid token against its user, whatever the token string', () => {
    expect(key(req(`Bearer ${sign(SECRET)}`), 's')).toBe('s:u:u-1');
    expect(key(req(`Bearer ${sign(SECRET, 900)}`), 's')).toBe('s:u:u-1');
  });

  it('counts made-up, foreign-signed and expired tokens against the address', () => {
    const byIp = key(req(), 's');
    expect(byIp).toMatch(/^s:i:/);
    expect(key(req('Bearer made-up-1'), 's')).toBe(byIp);
    expect(key(req('Bearer made-up-2'), 's')).toBe(byIp);
    expect(key(req(`Bearer ${sign('b'.repeat(40))}`), 's')).toBe(byIp);
    expect(key(req(`Bearer ${sign(SECRET, -10)}`), 's')).toBe(byIp);
  });

  it('keeps each limiter in its own namespace', () => {
    expect(key(req(), 'b')).toMatch(/^b:i:/);
    expect(key(req(`Bearer ${sign(SECRET)}`), 'n')).toBe('n:u:u-1');
  });
});
