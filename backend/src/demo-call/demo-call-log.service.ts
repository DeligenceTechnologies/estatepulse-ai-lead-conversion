import { createHmac } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ipKeyGenerator } from 'express-rate-limit';
import { PrismaService } from '@/common/prisma/prisma.service';

/** Why a request was not dialed. Kept short: it is stored (refusal_reason) and grouped on. */
export type DemoRefusal =
  | 'bot'
  | 'unavailable'
  | 'invalid_name'
  | 'invalid_company'
  | 'invalid_scenario'
  | 'invalid_phone'
  | 'country'
  | 'captcha'
  | 'ip_limit'
  | 'number_limit'
  | 'daily_limit';

/** What the visitor sent, as far as it is worth keeping. */
export interface DemoVisitor {
  firstName?: string;
  lastName?: string;
  company?: string;
  email?: string;
  phone?: string;
  ip?: string;
}

const cut = (value: string | undefined, max: number): string | null => {
  const v = value?.replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
};

/**
 * Writes the homepage demo's history (demo_call_requests) for the admin console.
 *
 * Bookkeeping only: every method swallows its own errors (and logs them), so a database hiccup can
 * never stop a visitor's demo call or turn it into an error.
 */
@Injectable()
export class DemoCallLogService {
  private readonly logger = new Logger(DemoCallLogService.name);
  private readonly ipSecret: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    // Any server-only secret will do: the hash must not be reversible by trying every address.
    this.ipSecret = config.get<string>('JWT_ACCESS_SECRET') ?? 'demo-call';
  }

  /** A request stopped before dialing. */
  async refused(reason: DemoRefusal, visitor: DemoVisitor): Promise<void> {
    await this.write('refused', () =>
      this.prisma.demoCallRequest.create({ data: { ...this.fields(visitor), outcome: 'refused', refusalReason: reason } }),
    );
  }

  /** About to dial: the row the call's events will update. Its id rides along in client_state. Null if it could not be written. */
  async placing(visitor: DemoVisitor): Promise<string | null> {
    const row = await this.write('placing', () =>
      this.prisma.demoCallRequest.create({ data: { ...this.fields(visitor), outcome: 'placed' }, select: { id: true } }),
    );
    return row?.id ?? null;
  }

  /** Telnyx accepted the call. */
  async dialed(id: string | null, callControlId: string | undefined): Promise<void> {
    if (!id || !callControlId) return;
    await this.write('dialed', () => this.prisma.demoCallRequest.update({ where: { id }, data: { callControlId: callControlId.slice(0, 255) } }));
  }

  /** Telnyx refused or could not be reached: nothing was dialed. */
  async failed(id: string | null): Promise<void> {
    if (!id) return;
    await this.write('failed', () => this.prisma.demoCallRequest.update({ where: { id }, data: { outcome: 'failed', refusalReason: 'dial_failed' } }));
  }

  /** The person picked up. Matched on our row id when the event carries it, else on Telnyx's call id. */
  async answered(ref: {id?: string; callControlId?: string}, at = new Date()): Promise<void> {
    const where = this.match(ref);
    if (!where) return;
    await this.write('answered', () => this.prisma.demoCallRequest.updateMany({ where: { ...where, answeredAt: null }, data: { answeredAt: at } }));
  }

  /** The call ended. Talk time runs from the answer; a call nobody answered talked for 0 seconds. */
  async ended(ref: {id?: string; callControlId?: string}, cause: string | undefined, at = new Date()): Promise<void> {
    const where = this.match(ref);
    if (!where) return;
    await this.write('ended', async () => {
      const row = await this.prisma.demoCallRequest.findFirst({ where: { ...where, endedAt: null }, select: { id: true, answeredAt: true } });
      if (!row) return;
      const seconds = row.answeredAt ? Math.max(0, Math.round((at.getTime() - row.answeredAt.getTime()) / 1000)) : 0;
      await this.prisma.demoCallRequest.update({
        where: { id: row.id },
        data: { endedAt: at, durationSeconds: seconds, hangupCause: cause?.slice(0, 64) ?? null },
      });
    });
  }

  private match(ref: {id?: string; callControlId?: string}) {
    if (ref.id) return { id: ref.id };
    if (ref.callControlId) return { callControlId: ref.callControlId };
    return null;
  }

  private fields(v: DemoVisitor) {
    return {
      firstName: cut(v.firstName, 40),
      lastName: cut(v.lastName, 40),
      company: cut(v.company, 40),
      email: cut(v.email, 255)?.toLowerCase() ?? null,
      phone: cut(v.phone, 32),
      ipHash: v.ip ? createHmac('sha256', this.ipSecret).update(ipKeyGenerator(v.ip)).digest('hex') : null,
    };
  }

  private async write<T>(what: string, run: () => Promise<T>): Promise<T | null> {
    try {
      return await run();
    } catch (error) {
      this.logger.warn(`Demo call history (${what}) not saved: ${(error as Error).message}`);
      return null;
    }
  }
}
