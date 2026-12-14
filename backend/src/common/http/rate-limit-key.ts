import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';

/**
 * The bucket a request counts against. A signed-in caller is counted per user,
 * but only once the access token's signature checks out. Keying on the raw
 * Bearer value let a made-up token per request open a fresh bucket each time,
 * so a script skipped the limit and every request still reached the database.
 * Anything unsigned, expired or malformed counts against the caller's address.
 *
 * Verifying is one HMAC per request, far cheaper than the database work the
 * limit protects.
 */
export function makeRateLimitKey(accessSecret: string): (req: Pick<Request, 'headers' | 'ip'>, prefix: string) => string {
  const jwt = new JwtService({ secret: accessSecret });
  return (req, prefix) => {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      try {
        const { sub } = jwt.verify<{ sub?: unknown }>(auth.slice(7));
        if (typeof sub === 'string' && sub) return `${prefix}:u:${sub}`;
      } catch {
        // Not a token we issued, or no longer valid: counted by address below.
      }
    }
    return `${prefix}:i:${ipKeyGenerator(req.ip ?? '')}`;
  };
}
