import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '@/common/service/redis.service';

/** The website pings every 30 seconds while a tab is visible; a visitor silent for longer than this has left. */
export const LIVE_WINDOW_MS = 75_000;
/** Who is here: visitor code → last ping (ms). */
const LIVE_KEY = 'site:live';
/** Where they are: visitor code → page path. */
const PAGE_KEY = 'site:live:page';
/** Redis slower than this counts as down: tracking never holds a request, and the admin read falls back. */
const TIMEOUT_MS = 1_500;
/** Most visitors tracked at once; past it the oldest are dropped (a flood cannot grow Redis without bound). */
const MAX_LIVE = 50_000;

export interface LiveVisitors {
  visitors: number;
  signedIn: number;
  pages: { path: string; visitors: number }[];
}

const withTimeout = <T>(p: Promise<T>): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
};

/**
 * Who is on the website right now, from the tracker's heartbeat. Kept in Redis so every API server
 * sees the same people. A visitor is the same daily code as in site_visits: no cookie, no address.
 */
@Injectable()
export class SiteLiveService {
  private readonly logger = new Logger(SiteLiveService.name);

  constructor(private readonly redis: RedisService) {}

  /** A page view or heartbeat: this visitor is here, on this page. Never throws. */
  seen(visitor: string, path: string, signedIn: boolean): void {
    const now = Date.now();
    const page = `${signedIn ? '1' : '0'}${path}`;
    void withTimeout(
      this.redis.client
        .multi()
        .zadd(LIVE_KEY, now, visitor)
        .hset(PAGE_KEY, visitor, page)
        .zremrangebyrank(LIVE_KEY, 0, -MAX_LIVE - 1)
        .pexpire(LIVE_KEY, LIVE_WINDOW_MS * 4)
        .pexpire(PAGE_KEY, LIVE_WINDOW_MS * 4)
        .exec(),
    ).catch((error: Error) => this.logger.debug(`Live ping not stored: ${error.message}`));
  }

  /** The tab was closed or hidden: this visitor is gone now, not in 75 seconds. Never throws. */
  left(visitor: string): void {
    void withTimeout(this.redis.client.multi().zrem(LIVE_KEY, visitor).hdel(PAGE_KEY, visitor).exec()).catch((error: Error) =>
      this.logger.debug(`Live leave not stored: ${error.message}`),
    );
  }

  /** Everyone seen within the window, and the pages they are on. Null when Redis cannot answer. */
  async current(): Promise<LiveVisitors | null> {
    try {
      const cutoff = Date.now() - LIVE_WINDOW_MS;
      const gone = await withTimeout(this.redis.client.zrangebyscore(LIVE_KEY, '-inf', `(${cutoff}`));
      if (gone.length) {
        await withTimeout(
          this.redis.client
            .multi()
            .zrem(LIVE_KEY, ...gone)
            .hdel(PAGE_KEY, ...gone)
            .exec(),
        );
      }
      const here = await withTimeout(this.redis.client.zrangebyscore(LIVE_KEY, cutoff, '+inf'));
      if (!here.length) return { visitors: 0, signedIn: 0, pages: [] };
      const pages = await withTimeout(this.redis.client.hmget(PAGE_KEY, ...here));
      const byPath = new Map<string, number>();
      let signedIn = 0;
      for (const p of pages) {
        if (!p) continue;
        if (p[0] === '1') signedIn++;
        const path = p.slice(1) || '/';
        byPath.set(path, (byPath.get(path) ?? 0) + 1);
      }
      return {
        visitors: here.length,
        signedIn,
        pages: [...byPath.entries()]
          .map(([path, visitors]) => ({ path, visitors }))
          .sort((a, b) => b.visitors - a.visitors || a.path.localeCompare(b.path))
          .slice(0, 6),
      };
    } catch (error) {
      this.logger.warn(`Live visitors unavailable: ${(error as Error).message}`);
      return null;
    }
  }
}
