import { CanActivate, ExecutionContext, HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { isPlatformAdmin } from '@/admin/platform-admin';
import type { AuthContext } from '@/auth/auth.types';
import { httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { trialMode } from '@/common/utils/org-access';
import { isAccessEnded } from '@/common/utils/org-suspension';
import { ALLOW_WITHOUT_ACCESS_KEY } from './allow-without-access.decorator';

export const ACCESS_ENDED_CODE = 'ACCESS_ENDED';
export const ACCESS_ENDED_MESSAGE = 'Your free trial has ended. Book a demo to keep using RealtyVA.';
export const ACCESS_ENDED_BUY_MESSAGE = 'Your free trial has ended. Choose a plan in Plans & Billing to keep using RealtyVA.';
/** What the refusal says: "choose a plan" once plans can be bought in the app (BILLING_CHECKOUT_ENABLED). */
export const accessEndedMessage = (): string => (/^(1|true|yes|on)$/i.test(process.env.BILLING_CHECKOUT_ENABLED ?? '') ? ACCESS_ENDED_BUY_MESSAGE : ACCESS_ENDED_MESSAGE);

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOG_EVERY_MS = 60 * 60_000;

/**
 * The lock on the API once an organization's time is up. Global, after JwtAuthGuard and
 * PermissionsGuard: reading stays open, and every change is refused unless its route is marked
 * @AllowWithoutAccess(). The browser's lock screen is only a courtesy; this is the lock.
 *
 * Public routes (webhooks, lead forms) carry no session and are not touched: new leads are still
 * saved. Calls and texts are stopped where they are sent (common/utils/org-suspension.ts).
 */
@Injectable()
export class AccessGuard implements CanActivate {
  private readonly logger = new Logger('AccessGuard');
  private readonly logged = new Map<string, number>();

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const mode = trialMode();
    if (mode === 'off') return true;
    const request = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    if (READS.has(request.method) || !request.auth || isPlatformAdmin(request.auth.permissions)) return true;
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_ACCESS_KEY, [context.getHandler(), context.getClass()])) return true;

    const orgId = request.auth.organizationId;
    if (!(await isAccessEnded(this.prisma, orgId))) return true;
    if (mode === 'observe') {
      this.note(orgId, `${request.method} ${context.getClass().name}.${context.getHandler().name}`);
      return true;
    }
    throw httpError(HttpStatus.FORBIDDEN, ACCESS_ENDED_CODE, accessEndedMessage());
  }

  /** Once an hour per organization, so a busy office does not fill the log. */
  private note(orgId: string, what: string): void {
    const now = Date.now();
    if (now - (this.logged.get(orgId) ?? 0) < LOG_EVERY_MS) return;
    if (this.logged.size > 5_000) this.logged.clear();
    this.logged.set(orgId, now);
    this.logger.warn(`[observe] organization ${orgId} would be blocked: its access ended (${what})`);
  }
}
