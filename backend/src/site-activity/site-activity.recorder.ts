import { createHmac } from 'node:crypto';
import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, SecurityEventKind } from '@prisma/client';
import { ipKeyGenerator } from 'express-rate-limit';
import { PrismaService } from '@/common/prisma/prisma.service';

/** Writes go out in batches this often, so a busy site or an attack costs one insert per table per tick. */
const FLUSH_MS = 5_000;
/** Most page views held between flushes; past it they are dropped (and counted in the log). */
const MAX_VISITS = 5_000;
/** Most distinct security events held between flushes. Repeats of one are folded into its count, never dropped. */
const MAX_EVENTS = 2_000;

export interface SecurityHit {
  kind: SecurityEventKind;
  ip: string | null;
  method: string;
  path: string;
  status: number;
  email: string | null;
  userAgent: string | null;
}

type PendingEvent = SecurityHit & { count: number; createdAt: Date; lastAt: Date };

/**
 * Buffers page views and security events in memory and writes them in batches.
 *
 * Bookkeeping only: nothing here can slow a request down or fail it. A write that fails is logged
 * and its batch dropped; the buffers are capped, so a flood cannot grow memory without bound.
 */
@Injectable()
export class SiteActivityRecorder implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SiteActivityRecorder.name);
  private readonly secret: string;
  private visits: Prisma.SiteVisitCreateManyInput[] = [];
  private events = new Map<string, PendingEvent>();
  private droppedVisits = 0;
  private droppedEvents = 0;
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private dayKey: { day: string; key: Buffer } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.secret = config.get<string>('JWT_ACCESS_SECRET') ?? 'site-activity';
  }

  onModuleInit() {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  /**
   * A code for one visitor that holds for one UTC day: the address (IPv6 per /56) and browser,
   * keyed with a secret that changes daily. Neither is stored, and tomorrow's code cannot be tied to today's.
   */
  visitorHash(ip: string | undefined, userAgent: string | undefined, now = new Date()): string {
    const day = now.toISOString().slice(0, 10);
    if (this.dayKey?.day !== day) this.dayKey = { day, key: createHmac('sha256', this.secret).update(`site-visit:${day}`).digest() };
    return createHmac('sha256', this.dayKey.key)
      .update(`${ip ? ipKeyGenerator(ip) : 'unknown'}|${userAgent ?? ''}`)
      .digest('hex')
      .slice(0, 32);
  }

  visit(row: Prisma.SiteVisitCreateManyInput): void {
    if (this.visits.length >= MAX_VISITS) {
      this.droppedVisits++;
      return;
    }
    this.visits.push(row);
  }

  security(hit: SecurityHit): void {
    const key = [hit.kind, hit.ip, hit.method, hit.path, hit.status, hit.email].join('|');
    const now = new Date();
    const known = this.events.get(key);
    if (known) {
      known.count++;
      known.lastAt = now;
      return;
    }
    if (this.events.size >= MAX_EVENTS) {
      this.droppedEvents++;
      return;
    }
    this.events.set(key, { ...hit, count: 1, createdAt: now, lastAt: now });
  }

  /** Writes what is buffered. One flush at a time; a caller during one waits for it. */
  flush(): Promise<void> {
    this.flushing ??= this.write().finally(() => (this.flushing = null));
    return this.flushing;
  }

  private async write(): Promise<void> {
    const visits = this.visits;
    const events = [...this.events.values()];
    this.visits = [];
    this.events = new Map();
    if (this.droppedVisits || this.droppedEvents) {
      this.logger.warn(`Site activity buffer full: dropped ${this.droppedVisits} page views and ${this.droppedEvents} security events`);
      this.droppedVisits = 0;
      this.droppedEvents = 0;
    }
    if (visits.length) {
      await this.prisma.siteVisit.createMany({ data: visits }).catch((error: Error) => {
        this.logger.warn(`${visits.length} page views not saved: ${error.message}`);
      });
    }
    if (events.length) {
      await this.prisma.securityEvent.createMany({ data: events }).catch((error: Error) => {
        this.logger.warn(`${events.length} security events not saved: ${error.message}`);
      });
    }
  }
}
