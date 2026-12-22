import { Controller, Header, Sse, type MessageEvent } from '@nestjs/common';
import { EMPTY, NEVER, Observable, concat, concatMap, exhaustMap, filter, from, interval, map, merge, of, takeUntil } from 'rxjs';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { canReadAllLeads, seesWholeOffice } from '@/lead/lead-scope';
import { PERMISSIONS } from '@/role/permissions';
import { EventsBus, type LiveEvent } from './events.bus';

const HEARTBEAT_MS = 25_000;
const SESSION_RECHECK_MS = 60_000;

@Controller('v1/events')
export class EventsController {
  constructor(
    private readonly bus: EventsBus,
    private readonly prisma: PrismaService,
  ) {}

  @Sse()
  @Header('X-Accel-Buffering', 'no')
  @Header('Cache-Control', 'no-cache, no-transform')
  stream(@CurrentAuth() auth: AuthContext): Observable<MessageEvent> {
    const ready = of<MessageEvent>({ data: { type: 'ready', at: new Date().toISOString() } });
    const changes = this.bus.forOrganization(auth.organizationId).pipe(
      concatMap((event) => from(this.forCaller(auth, event)).pipe(concatMap((shown) => (shown ? of(shown) : EMPTY)))),
      map(({ organizationId: _org, ...event }): MessageEvent => ({ data: event })),
    );
    const heartbeat = interval(HEARTBEAT_MS).pipe(
      map((): MessageEvent => ({ data: { type: 'ping', at: new Date().toISOString() } })),
    );
    // The stream outlives the request that opened it, so a logout or a
    // revoked session ends it here instead of at the next reconnect.
    const sessionEnded = auth.sessionId
      ? interval(SESSION_RECHECK_MS).pipe(
          exhaustMap(() => this.sessionLive(auth.sessionId).catch(() => true)),
          filter((live) => !live),
        )
      : NEVER;
    return concat(ready, merge(changes, heartbeat)).pipe(takeUntil(sessionEnded));
  }

  /**
   * The event as the caller may see it, or null. Someone who sees the whole office gets every event.
   * Anyone else gets an event about a lead only when the lead is assigned to them now, and the rest
   * without the lead source: an agent must not learn when another agent's lead texts in or is edited.
   */
  private async forCaller(auth: AuthContext, event: LiveEvent): Promise<LiveEvent | null> {
    const wholeOffice =
      event.type === 'conversation.updated' ? seesWholeOffice(auth, PERMISSIONS.CONVERSATION_VIEW_ALL) : canReadAllLeads(auth);
    if (wholeOffice) return event;
    if (!event.leadId) return { ...event, leadSourceId: null };
    const own = await this.prisma.lead
      .count({ where: { id: event.leadId, orgId: auth.organizationId, assignedToId: auth.userId } })
      .catch(() => 0);
    return own > 0 ? { ...event, leadSourceId: null } : null;
  }

  private async sessionLive(sessionId: string): Promise<boolean> {
    const session = await this.prisma.userSession.findUnique({
      where: { id: sessionId },
      select: { revokedAt: true, expiresAt: true },
    });
    return Boolean(session && !session.revokedAt && session.expiresAt.getTime() > Date.now());
  }
}
