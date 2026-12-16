import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, type SupportTicket } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { heartbeat } from '@/common/service/system-telemetry';
import { PERMISSIONS } from '@/role/permissions';
import type { CreateSupportTicketDto } from './dto/support.dto';
import { SupportNotifier } from './support-notifier.service';
import { AUTO_CLOSE_DAYS, DAILY_TICKET_LIMIT, firstResponseDue, IMPACT_PRIORITY, STATUS_LABEL } from './support.constants';

export type CustomerTicketFilter = 'active' | 'closed' | 'all';

const DAY = 86_400_000;

/** What the customer sees of a ticket: never the assignee, internal notes or staff-only changes. */
const LIST_SELECT = {
  id: true,
  number: true,
  subject: true,
  topic: true,
  priority: true,
  status: true,
  requesterId: true,
  requesterName: true,
  customerUnread: true,
  createdAt: true,
  updatedAt: true,
  lastStaffAt: true,
  lastCustomerAt: true,
} satisfies Prisma.SupportTicketSelect;

/**
 * Help & support in the customer app: an office's requests to RealtyVA support.
 *
 * Who sees what: someone who may change the organization (Owner, Admin) sees every request of the
 * office; anyone else sees the ones they sent. Staff answer in the admin console (AdminSupportService).
 */
@Injectable()
export class SupportService {
  private readonly logger = new Logger(SupportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: SupportNotifier,
  ) {}

  private scope(auth: AuthContext): Prisma.SupportTicketWhereInput {
    return auth.permissions.includes(PERMISSIONS.ORGANIZATION_UPDATE) ? { orgId: auth.organizationId } : { orgId: auth.organizationId, requesterId: auth.userId };
  }

  private async find(auth: AuthContext, id: string): Promise<SupportTicket> {
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id, ...this.scope(auth) },
    });
    if (!ticket) throw new AppError('NOT_FOUND', 'That request was not found.', undefined, HttpStatus.NOT_FOUND);
    return ticket;
  }

  async list(auth: AuthContext, filter: CustomerTicketFilter) {
    const where: Prisma.SupportTicketWhereInput = {
      ...this.scope(auth),
      ...(filter === 'active' ? { status: { in: ['open', 'pending', 'resolved'] } } : filter === 'closed' ? { status: 'closed' } : {}),
    };
    const [tickets, counts] = await Promise.all([
      this.prisma.supportTicket.findMany({
        where,
        select: LIST_SELECT,
        orderBy: [{ updatedAt: 'desc' }],
        take: 200,
      }),
      this.summary(auth),
    ]);
    return {
      tickets: tickets.map((t) => ({
        ...t,
        mine: t.requesterId === auth.userId,
      })),
      ...counts,
      seesWholeOffice: auth.permissions.includes(PERMISSIONS.ORGANIZATION_UPDATE),
    };
  }

  /** For the sidebar badge: requests with an answer not read yet, and how many are open. */
  async summary(auth: AuthContext) {
    const scope = this.scope(auth);
    const [unread, active] = await Promise.all([
      this.prisma.supportTicket.count({
        where: { ...scope, requesterId: auth.userId, customerUnread: true },
      }),
      this.prisma.supportTicket.count({
        where: { ...scope, status: { in: ['open', 'pending'] } },
      }),
    ]);
    return { unread, active };
  }

  async get(auth: AuthContext, id: string) {
    const ticket = await this.find(auth, id);
    const messages = await this.prisma.supportMessage.findMany({
      where: { ticketId: id, internal: false },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        authorType: true,
        authorId: true,
        authorName: true,
        body: true,
        createdAt: true,
      },
    });
    if (ticket.customerUnread && ticket.requesterId === auth.userId)
      await this.prisma.supportTicket.update({
        where: { id },
        data: { customerUnread: false },
      });
    return {
      ticket: {
        id: ticket.id,
        number: ticket.number,
        subject: ticket.subject,
        topic: ticket.topic,
        priority: ticket.priority,
        status: ticket.status,
        requesterName: ticket.requesterName,
        mine: ticket.requesterId === auth.userId,
        createdAt: ticket.createdAt,
        updatedAt: ticket.updatedAt,
        closedAt: ticket.closedAt,
      },
      // Staff are shown by first name and "RealtyVA support", the way the emails sign them.
      messages: messages.map((m) => ({
        ...m,
        mine: m.authorId === auth.userId,
        authorName: m.authorType === 'staff' ? `${m.authorName.split(' ')[0]} · RealtyVA support` : m.authorType === 'system' ? 'RealtyVA' : m.authorName,
      })),
    };
  }

  async create(auth: AuthContext, dto: CreateSupportTicketDto, userAgent?: string) {
    const since = new Date(Date.now() - DAY);
    const recent = await this.prisma.supportTicket.count({
      where: { requesterId: auth.userId, createdAt: { gte: since } },
    });
    if (recent >= DAILY_TICKET_LIMIT)
      throw new AppError('RATE_LIMITED', `You can send up to ${DAILY_TICKET_LIMIT} requests a day. Reply on an open one instead, or try again tomorrow.`, undefined, HttpStatus.TOO_MANY_REQUESTS);

    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        organization: {
          select: {
            name: true,
            subscription: { select: { plan: true, status: true } },
          },
        },
      },
    });
    const now = new Date();
    const priority = IMPACT_PRIORITY[dto.impact];
    const name = `${user.firstName} ${user.lastName}`.trim() || user.email;
    const ticket = await this.prisma.$transaction(async (tx) => {
      const t = await tx.supportTicket.create({
        data: {
          orgId: auth.organizationId,
          requesterId: auth.userId,
          requesterName: name,
          requesterEmail: user.email,
          subject: dto.subject,
          topic: dto.topic,
          priority,
          source: 'app',
          context: {
            impact: dto.impact,
            page: dto.page ?? null,
            userAgent: userAgent?.slice(0, 300) ?? null,
            plan: user.organization.subscription?.plan ?? 'FREE',
            subscriptionStatus: user.organization.subscription?.status ?? null,
          },
          firstResponseDueAt: firstResponseDue(now, priority),
          lastCustomerAt: now,
        },
      });
      const m = await tx.supportMessage.create({
        data: {
          ticketId: t.id,
          authorType: 'customer',
          authorId: auth.userId,
          authorName: name,
          body: dto.message,
        },
      });
      await this.audit.record(
        {
          orgId: auth.organizationId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'support.ticket_created',
          entityType: 'support_ticket',
          entityId: t.id,
          payload: { number: t.number, topic: t.topic, priority },
        },
        tx,
      );
      return { ...t, messageId: m.id };
    });
    this.notifier.toStaff('new', { ...ticket, organizationName: user.organization.name }, dto.message, ticket.messageId);
    return { id: ticket.id, number: ticket.number };
  }

  async reply(auth: AuthContext, id: string, message: string) {
    const ticket = await this.find(auth, id);
    if (ticket.status === 'closed') throw new AppError('TICKET_CLOSED', 'This request is closed. Open a new one and mention its number.', undefined, HttpStatus.CONFLICT);
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: {
        firstName: true,
        lastName: true,
        email: true,
        organization: { select: { name: true } },
      },
    });
    const name = `${user.firstName} ${user.lastName}`.trim() || user.email;
    const now = new Date();
    const reopened = ticket.status !== 'open';
    const m = await this.prisma.$transaction(async (tx) => {
      const created = await tx.supportMessage.create({
        data: {
          ticketId: id,
          authorType: 'customer',
          authorId: auth.userId,
          authorName: name,
          body: message,
        },
      });
      if (ticket.status === 'resolved')
        await tx.supportMessage.create({
          data: {
            ticketId: id,
            authorType: 'system',
            authorName: 'RealtyVA',
            body: `Reopened by ${name}'s reply.`,
          },
        });
      await tx.supportTicket.update({
        where: { id },
        data: {
          status: 'open',
          lastCustomerAt: now,
          resolvedAt: null,
          ...(ticket.requesterId === auth.userId ? { customerUnread: false } : {}),
        },
      });
      return created;
    });
    this.notifier.toStaff('reply', { ...ticket, organizationName: user.organization.name }, message, m.id);
    return { reopened };
  }

  /** The customer says it is sorted: the request closes straight away. */
  async resolve(auth: AuthContext, id: string) {
    const ticket = await this.find(auth, id);
    if (ticket.status === 'closed') return { status: ticket.status };
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: { firstName: true, lastName: true },
    });
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.supportMessage.create({
        data: {
          ticketId: id,
          authorType: 'system',
          authorName: 'RealtyVA',
          body: `Marked as solved and closed by ${`${user.firstName} ${user.lastName}`.trim()}.`,
        },
      }),
      this.prisma.supportTicket.update({
        where: { id },
        data: { status: 'closed', resolvedAt: ticket.resolvedAt ?? now, closedAt: now },
      }),
    ]);
    return { status: 'closed' as const };
  }

  /** Solved requests nobody touched for AUTO_CLOSE_DAYS close themselves. */
  @Cron(CronExpression.EVERY_HOUR, { name: 'support-auto-close' })
  async autoClose(now = new Date()): Promise<number> {
    heartbeat('support-auto-close', 3_600_000);
    const before = new Date(now.getTime() - AUTO_CLOSE_DAYS * DAY);
    try {
      const due = await this.prisma.supportTicket.findMany({
        where: { status: 'resolved', updatedAt: { lt: before } },
        select: { id: true },
        take: 500,
      });
      if (!due.length) return 0;
      const ids = due.map((d) => d.id);
      await this.prisma.$transaction([
        this.prisma.supportMessage.createMany({
          data: ids.map((ticketId) => ({
            ticketId,
            authorType: 'system' as const,
            authorName: 'RealtyVA',
            body: `Closed after ${AUTO_CLOSE_DAYS} days as ${STATUS_LABEL.resolved.toLowerCase()}.`,
          })),
        }),
        this.prisma.supportTicket.updateMany({
          where: { id: { in: ids }, status: 'resolved' },
          data: { status: 'closed', closedAt: now },
        }),
      ]);
      return ids.length;
    } catch (error) {
      this.logger.warn(`Support auto-close failed: ${(error as Error).message}`);
      return 0;
    }
  }
}
