import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, type SupportPriority, type SupportTicket, type SupportTicketStatus } from '@prisma/client';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { effectivePermissions, PERMISSIONS } from '@/role/permissions';
import type { StaffCreateTicketDto, StaffSupportMessageDto, SupportMacroDto, UpdateSupportTicketDto } from '@/support/dto/support.dto';
import { SupportNotifier } from '@/support/support-notifier.service';
import { FIRST_RESPONSE_MS, firstResponseDue, STATUS_LABEL, TOPIC_LABEL } from '@/support/support.constants';
import { PLATFORM_ADMIN_PERMISSION } from './platform-admin';

export const SUPPORT_VIEWS = ['open', 'mine', 'unassigned', 'overdue', 'pending', 'resolved', 'closed', 'all'] as const;
export type SupportView = (typeof SUPPORT_VIEWS)[number];
export const SUPPORT_PAGE_SIZES = [25, 50, 100] as const;
export const ENQUIRY_FILTERS = ['new', 'handled', 'all'] as const;
export type EnquiryFilter = (typeof ENQUIRY_FILTERS)[number];

const DAY = 86_400_000;
const ACTIVE: SupportTicketStatus[] = ['open', 'pending'];

/** Where a ticket stands against its first-response target. */
export type SlaState = 'met' | 'late' | 'overdue' | 'due_soon' | 'on_track' | 'none';

export function slaState(t: Pick<SupportTicket, 'status' | 'priority' | 'firstResponseDueAt' | 'firstRespondedAt'>, now = Date.now()): SlaState {
  if (t.firstRespondedAt) return t.firstRespondedAt <= t.firstResponseDueAt ? 'met' : 'late';
  if (t.status === 'resolved' || t.status === 'closed') return 'none';
  const left = t.firstResponseDueAt.getTime() - now;
  if (left < 0) return 'overdue';
  return left < FIRST_RESPONSE_MS[t.priority] * 0.25 ? 'due_soon' : 'on_track';
}

const STAFF = {
  roles: {
    some: { role: { permissions: { has: PLATFORM_ADMIN_PERMISSION } } },
  },
} as const satisfies Prisma.UserWhereInput;
const fullName = (u: { firstName: string; lastName: string; email?: string }) => `${u.firstName} ${u.lastName}`.trim() || u.email || 'RealtyVA';

const LIST_SELECT = {
  id: true,
  number: true,
  subject: true,
  topic: true,
  priority: true,
  status: true,
  source: true,
  requesterName: true,
  requesterEmail: true,
  assigneeId: true,
  firstResponseDueAt: true,
  firstRespondedAt: true,
  lastCustomerAt: true,
  lastStaffAt: true,
  createdAt: true,
  updatedAt: true,
  organization: { select: { id: true, name: true } },
  _count: {
    select: {
      messages: { where: { internal: false, authorType: { not: 'system' } } },
    },
  },
} satisfies Prisma.SupportTicketSelect;

/**
 * The admin console's Support inbox: every office's requests, answered by RealtyVA staff.
 * Replies reach the customer in the app and by email (SES); notes and staff-only changes never do.
 * Every change is in the ticket's thread and in the audit log.
 */
@Injectable()
export class AdminSupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifier: SupportNotifier,
  ) {}

  // ------------------------------------------------------------------ inbox

  private viewWhere(view: SupportView, auth: AuthContext): Prisma.SupportTicketWhereInput {
    switch (view) {
      case 'open':
        return { status: 'open' };
      case 'mine':
        return { assigneeId: auth.userId, status: { in: ACTIVE } };
      case 'unassigned':
        return { assigneeId: null, status: { in: ACTIVE } };
      case 'overdue':
        return {
          status: 'open',
          firstRespondedAt: null,
          firstResponseDueAt: { lt: new Date() },
        };
      case 'pending':
      case 'resolved':
      case 'closed':
        return { status: view };
      default:
        return {};
    }
  }

  async counts(auth: AuthContext) {
    const entries = await Promise.all(
      SUPPORT_VIEWS.map(
        async (v) =>
          [
            v,
            await this.prisma.supportTicket.count({
              where: this.viewWhere(v, auth),
            }),
          ] as const,
      ),
    );
    const enquiries = await this.prisma.contactMessage.count({
      where: { handledAt: null },
    });
    return { ...Object.fromEntries(entries), enquiries } as Record<SupportView | 'enquiries', number>;
  }

  async list(
    auth: AuthContext,
    o: {
      view: SupportView;
      q: string;
      topic: string | null;
      priority: string | null;
      page: number;
      pageSize: number;
    },
  ) {
    const and: Prisma.SupportTicketWhereInput[] = [this.viewWhere(o.view, auth)];
    if (o.topic) and.push({ topic: o.topic as never });
    if (o.priority) and.push({ priority: o.priority as SupportPriority });
    const q = o.q.trim();
    if (q) {
      const n = Number(q.replace(/^#/, ''));
      and.push({
        OR: [
          ...(Number.isInteger(n) && n > 0 && n < 2 ** 31 ? [{ number: n }] : []),
          { subject: { contains: q, mode: 'insensitive' } },
          { requesterName: { contains: q, mode: 'insensitive' } },
          { requesterEmail: { contains: q, mode: 'insensitive' } },
          { organization: { name: { contains: q, mode: 'insensitive' } } },
        ],
      });
    }
    const where: Prisma.SupportTicketWhereInput = { AND: and };
    // Waiting on us first, most urgent and longest overdue first; the rest by latest activity.
    const orderBy: Prisma.SupportTicketOrderByWithRelationInput[] =
      o.view === 'open' || o.view === 'overdue' || o.view === 'unassigned' || o.view === 'mine'
        ? [{ priority: 'desc' }, { firstResponseDueAt: 'asc' }, { updatedAt: 'desc' }]
        : [{ updatedAt: 'desc' }];
    const [total, rows, counts, staff] = await Promise.all([
      this.prisma.supportTicket.count({ where }),
      this.prisma.supportTicket.findMany({
        where,
        orderBy,
        select: LIST_SELECT,
        skip: (o.page - 1) * o.pageSize,
        take: o.pageSize,
      }),
      this.counts(auth),
      this.staff(),
    ]);
    const names = new Map(staff.map((s) => [s.id, s.name]));
    return {
      total,
      page: o.page,
      pageSize: o.pageSize,
      counts,
      tickets: rows.map(({ _count, ...t }) => ({
        ...t,
        replies: _count.messages,
        sla: slaState(t),
        assigneeName: t.assigneeId ? (names.get(t.assigneeId) ?? 'Former staff') : null,
        /** The customer spoke last and waits on us. */
        awaitingUs: t.status === 'open',
      })),
    };
  }

  /** Numbers for the inbox header: workload now and how fast we are over 30 days. */
  async stats() {
    const since = new Date(Date.now() - 30 * DAY);
    const [[row], byTopic, created] = await Promise.all([
      this.prisma.$queryRaw<
        {
          responded: bigint;
          met: bigint;
          avg_first: number | null;
          avg_resolve: number | null;
          resolved: bigint;
        }[]
      >`
        SELECT count(*) FILTER (WHERE first_responded_at IS NOT NULL AND source <> 'staff') AS responded,
               count(*) FILTER (WHERE first_responded_at IS NOT NULL AND source <> 'staff' AND first_responded_at <= first_response_due_at) AS met,
               avg(EXTRACT(EPOCH FROM first_responded_at - created_at)) FILTER (WHERE first_responded_at IS NOT NULL AND source <> 'staff') AS avg_first,
               avg(EXTRACT(EPOCH FROM resolved_at - created_at)) FILTER (WHERE resolved_at IS NOT NULL) AS avg_resolve,
               count(*) FILTER (WHERE resolved_at IS NOT NULL) AS resolved
        FROM support_tickets WHERE created_at >= ${since}`,
      this.prisma.supportTicket.groupBy({
        by: ['topic'],
        where: { status: { in: ACTIVE } },
        _count: true,
      }),
      this.prisma.$queryRaw<{ day: Date; n: bigint }[]>`
        SELECT date_trunc('day', created_at) AS day, count(*) AS n FROM support_tickets WHERE created_at >= ${new Date(Date.now() - 14 * DAY)} GROUP BY 1 ORDER BY 1`,
    ]);
    const responded = Number(row?.responded ?? 0);
    return {
      firstResponseSec: row?.avg_first === null || row?.avg_first === undefined ? null : Math.round(Number(row.avg_first)),
      resolveSec: row?.avg_resolve === null || row?.avg_resolve === undefined ? null : Math.round(Number(row.avg_resolve)),
      slaMetPct: responded ? Math.round((Number(row!.met) / responded) * 100) : null,
      resolved30d: Number(row?.resolved ?? 0),
      byTopic: byTopic
        .map((t) => ({
          topic: t.topic,
          label: TOPIC_LABEL[t.topic],
          count: t._count,
        }))
        .sort((a, b) => b.count - a.count),
      created: created.map((c) => ({
        day: c.day.toISOString(),
        count: Number(c.n),
      })),
    };
  }

  /** RealtyVA staff, for assigning. */
  async staff() {
    const users = await this.prisma.user.findMany({
      where: { ...STAFF, status: 'active' },
      select: { id: true, firstName: true, lastName: true, email: true },
      orderBy: { firstName: 'asc' },
    });
    return users.map((u) => ({ id: u.id, name: fullName(u), email: u.email }));
  }

  // ------------------------------------------------------------------ one ticket

  private async ticket(id: string) {
    const t = await this.prisma.supportTicket.findUnique({
      where: { id },
      include: { organization: { select: { id: true, name: true } } },
    });
    if (!t) throw new AppError('NOT_FOUND', 'That ticket was not found.', undefined, HttpStatus.NOT_FOUND);
    return t;
  }

  async get(id: string) {
    const t = await this.ticket(id);
    const [messages, org, requester, others, staff] = await Promise.all([
      this.prisma.supportMessage.findMany({
        where: { ticketId: id },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.organization.findUnique({
        where: { id: t.orgId },
        select: {
          id: true,
          name: true,
          status: true,
          createdAt: true,
          subscription: {
            select: { plan: true, status: true, currentPeriodEnd: true },
          },
          _count: { select: { users: true, leads: true } },
          accountSuspensions: {
            where: { liftedAt: null },
            select: { userId: true, reason: true, suspendedAt: true },
          },
        },
      }),
      t.requesterId
        ? this.prisma.user.findUnique({
            where: { id: t.requesterId },
            select: {
              id: true,
              email: true,
              firstName: true,
              lastName: true,
              status: true,
              lastLoginAt: true,
              roles: { select: { role: { select: { name: true } } } },
            },
          })
        : null,
      this.prisma.supportTicket.findMany({
        where: { orgId: t.orgId, id: { not: id } },
        select: {
          id: true,
          number: true,
          subject: true,
          status: true,
          createdAt: true,
        },
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
      this.staff(),
    ]);
    return {
      ticket: {
        ...t,
        sla: slaState(t),
        assigneeName: t.assigneeId ? (staff.find((s) => s.id === t.assigneeId)?.name ?? 'Former staff') : null,
      },
      messages,
      organization: org
        ? {
            ...org,
            suspended: org.accountSuspensions.some((s) => s.userId === null),
            requesterSuspended: !!t.requesterId && org.accountSuspensions.some((s) => s.userId === t.requesterId),
            accountSuspensions: undefined,
          }
        : null,
      requester: requester
        ? {
            ...requester,
            name: fullName(requester),
            roles: requester.roles.map((r) => r.role.name),
          }
        : null,
      otherTickets: others,
      staff,
    };
  }

  private async staffName(auth: AuthContext) {
    const u = await this.prisma.user.findUniqueOrThrow({
      where: { id: auth.userId },
      select: { firstName: true, lastName: true, email: true },
    });
    return fullName(u);
  }

  async reply(auth: AuthContext, id: string, dto: StaffSupportMessageDto) {
    const t = await this.ticket(id);
    const name = await this.staffName(auth);
    const now = new Date();
    const internal = !!dto.internal;
    const next: SupportTicketStatus = internal ? (dto.status ?? t.status) : (dto.status ?? 'pending');
    const message = await this.prisma.$transaction(async (tx) => {
      const m = await tx.supportMessage.create({
        data: {
          ticketId: id,
          authorType: 'staff',
          authorId: auth.userId,
          authorName: name,
          body: dto.message,
          internal,
        },
      });
      if (next !== t.status)
        await tx.supportMessage.create({
          data: {
            ticketId: id,
            authorType: 'system',
            authorName: name,
            body: `${STATUS_LABEL[t.status]} → ${STATUS_LABEL[next]}`,
            internal: false,
          },
        });
      await tx.supportTicket.update({
        where: { id },
        data: {
          status: next,
          ...(internal
            ? {}
            : {
                lastStaffAt: now,
                customerUnread: true,
                ...(t.firstRespondedAt ? {} : { firstRespondedAt: now }),
              }),
          ...(t.assigneeId ? {} : { assigneeId: auth.userId }),
          ...stamps(t.status, next, now),
        },
      });
      await this.audit.record(
        {
          orgId: t.orgId,
          actorType: 'user',
          actorId: auth.userId,
          action: internal ? 'support.note_added' : 'support.replied',
          entityType: 'support_ticket',
          entityId: id,
          payload: { number: t.number, status: next },
        },
        tx,
      );
      return m;
    });
    if (!internal) this.notifier.toCustomer({ ...t, organizationName: t.organization.name }, name, dto.message, message.id);
    return this.get(id);
  }

  async update(auth: AuthContext, id: string, dto: UpdateSupportTicketDto) {
    const t = await this.ticket(id);
    const name = await this.staffName(auth);
    const now = new Date();
    const events: { body: string; internal: boolean }[] = [];
    const data: Prisma.SupportTicketUpdateInput = {};
    const changes: Record<string, unknown> = {};

    if (dto.status && dto.status !== t.status) {
      events.push({
        body: `${STATUS_LABEL[t.status]} → ${STATUS_LABEL[dto.status]}`,
        internal: false,
      });
      Object.assign(data, { status: dto.status }, stamps(t.status, dto.status, now));
      changes.status = [t.status, dto.status];
    }
    if (dto.priority && dto.priority !== t.priority) {
      events.push({
        body: `Priority ${t.priority} → ${dto.priority}`,
        internal: true,
      });
      data.priority = dto.priority;
      // The target follows the priority until we have answered.
      if (!t.firstRespondedAt) data.firstResponseDueAt = firstResponseDue(t.createdAt, dto.priority);
      changes.priority = [t.priority, dto.priority];
    }
    if (dto.topic && dto.topic !== t.topic) {
      events.push({
        body: `Topic ${TOPIC_LABEL[t.topic]} → ${TOPIC_LABEL[dto.topic]}`,
        internal: true,
      });
      data.topic = dto.topic;
      changes.topic = [t.topic, dto.topic];
    }
    if (dto.assigneeId !== undefined && dto.assigneeId !== t.assigneeId) {
      let to = 'nobody';
      if (dto.assigneeId) {
        const staff = await this.prisma.user.findFirst({
          where: { id: dto.assigneeId, ...STAFF, status: 'active' },
          select: { firstName: true, lastName: true, email: true },
        });
        if (!staff) throw new AppError('VALIDATION_ERROR', 'Tickets can only be assigned to active RealtyVA staff.', undefined, HttpStatus.UNPROCESSABLE_ENTITY);
        to = dto.assigneeId === auth.userId ? 'themselves' : fullName(staff);
      }
      events.push({
        body: dto.assigneeId ? `${name} assigned it to ${to}` : `${name} unassigned it`,
        internal: true,
      });
      data.assigneeId = dto.assigneeId;
      changes.assigneeId = [t.assigneeId, dto.assigneeId];
    }
    if (!events.length) return this.get(id);

    await this.prisma.$transaction(async (tx) => {
      await tx.supportMessage.createMany({
        data: events.map((e) => ({
          ticketId: id,
          authorType: 'system' as const,
          authorId: auth.userId,
          authorName: name,
          body: e.body,
          internal: e.internal,
        })),
      });
      await tx.supportTicket.update({ where: { id }, data });
      await this.audit.record(
        {
          orgId: t.orgId,
          actorType: 'user',
          actorId: auth.userId,
          action: 'support.ticket_updated',
          entityType: 'support_ticket',
          entityId: id,
          payload: { number: t.number, changes } as Prisma.InputJsonObject,
        },
        tx,
      );
    });
    return this.get(id);
  }

  /** The people of an office, for "open a ticket for…". */
  async members(orgId: string) {
    const users = await this.prisma.user.findMany({
      where: { orgId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        status: true,
        extraPermissions: true,
        roles: {
          select: { role: { select: { isSystem: true, permissions: true } } },
        },
      },
      orderBy: { createdAt: 'asc' },
      take: 200,
    });
    return users.map((u) => ({
      id: u.id,
      name: fullName(u),
      email: u.email,
      status: u.status,
      admin: effectivePermissions(u.roles.map((r) => r.role), u.extraPermissions).includes(PERMISSIONS.ORGANIZATION_EDIT),
    }));
  }

  async create(auth: AuthContext, dto: StaffCreateTicketDto) {
    const org = await this.prisma.organization.findUnique({
      where: { id: dto.orgId },
      select: { id: true, name: true },
    });
    if (!org) throw new AppError('NOT_FOUND', 'That organization was not found.', undefined, HttpStatus.NOT_FOUND);
    const members = await this.members(dto.orgId);
    const requester = dto.requesterId ? members.find((m) => m.id === dto.requesterId) : (members.find((m) => m.admin && m.status === 'active') ?? members[0]);
    if (!requester) throw new AppError('VALIDATION_ERROR', 'Pick someone in that office to open the ticket for.', undefined, HttpStatus.UNPROCESSABLE_ENTITY);
    const name = await this.staffName(auth);
    const now = new Date();
    const created = await this.prisma.$transaction(async (tx) => {
      const t = await tx.supportTicket.create({
        data: {
          orgId: org.id,
          requesterId: requester.id,
          requesterName: requester.name,
          requesterEmail: requester.email,
          subject: dto.subject,
          topic: dto.topic,
          priority: dto.priority,
          status: 'pending',
          source: dto.enquiryId ? 'website' : 'staff',
          assigneeId: auth.userId,
          context: {
            openedBy: name,
            ...(dto.enquiryId ? { enquiryId: dto.enquiryId } : {}),
          },
          firstResponseDueAt: firstResponseDue(now, dto.priority),
          firstRespondedAt: now,
          lastStaffAt: now,
          customerUnread: true,
        },
      });
      const m = await tx.supportMessage.create({
        data: {
          ticketId: t.id,
          authorType: 'staff',
          authorId: auth.userId,
          authorName: name,
          body: dto.message,
        },
      });
      if (dto.enquiryId)
        await tx.contactMessage.updateMany({
          where: { id: dto.enquiryId, handledAt: null },
          data: { handledAt: now, handledById: auth.userId },
        });
      await this.audit.record(
        {
          orgId: org.id,
          actorType: 'user',
          actorId: auth.userId,
          action: 'support.ticket_opened_by_staff',
          entityType: 'support_ticket',
          entityId: t.id,
          payload: { number: t.number, requesterId: requester.id },
        },
        tx,
      );
      return { t, m };
    });
    if (dto.notify !== false) this.notifier.toCustomer({ ...created.t, organizationName: org.name }, name, dto.message, created.m.id, true);
    return { id: created.t.id, number: created.t.number };
  }

  // ------------------------------------------------------------------ saved replies

  macros() {
    return this.prisma.supportMacro.findMany({ orderBy: { title: 'asc' } });
  }

  async createMacro(auth: AuthContext, dto: SupportMacroDto) {
    const m = await this.prisma.supportMacro.create({
      data: { ...dto, createdById: auth.userId },
    });
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'support.macro_created',
      entityType: 'support_macro',
      entityId: m.id,
      payload: { title: m.title },
    });
    return m;
  }

  async updateMacro(auth: AuthContext, id: string, dto: SupportMacroDto) {
    const found = await this.prisma.supportMacro.findUnique({ where: { id } });
    if (!found) throw new AppError('NOT_FOUND', 'That saved reply was not found.', undefined, HttpStatus.NOT_FOUND);
    const m = await this.prisma.supportMacro.update({
      where: { id },
      data: dto,
    });
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'support.macro_updated',
      entityType: 'support_macro',
      entityId: id,
      payload: { title: m.title },
    });
    return m;
  }

  async deleteMacro(auth: AuthContext, id: string) {
    const { count } = await this.prisma.supportMacro.deleteMany({
      where: { id },
    });
    if (!count) throw new AppError('NOT_FOUND', 'That saved reply was not found.', undefined, HttpStatus.NOT_FOUND);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'support.macro_deleted',
      entityType: 'support_macro',
      entityId: id,
    });
    return { deleted: true };
  }

  // ------------------------------------------------------------------ website enquiries

  /** Contact us messages from the website, with the RealtyVA account the sender has, if any. */
  async enquiries(o: { filter: EnquiryFilter; topic: string | null; q: string; page: number; pageSize: number }) {
    const and: Prisma.ContactMessageWhereInput[] = [];
    if (o.filter === 'new') and.push({ handledAt: null });
    if (o.filter === 'handled') and.push({ handledAt: { not: null } });
    if (o.topic) and.push({ topic: o.topic as never });
    const q = o.q.trim();
    if (q)
      and.push({
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { company: { contains: q, mode: 'insensitive' } },
          { message: { contains: q, mode: 'insensitive' } },
        ],
      });
    const where: Prisma.ContactMessageWhereInput = { AND: and };
    const [total, rows, newCount] = await Promise.all([
      this.prisma.contactMessage.count({ where }),
      this.prisma.contactMessage.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (o.page - 1) * o.pageSize,
        take: o.pageSize,
      }),
      this.prisma.contactMessage.count({ where: { handledAt: null } }),
    ]);
    const emails = [...new Set(rows.map((r) => r.email.toLowerCase()))];
    const [accounts, handlers] = await Promise.all([
      emails.length
        ? this.prisma.user.findMany({
            where: { email: { in: emails, mode: 'insensitive' } },
            select: {
              id: true,
              email: true,
              orgId: true,
              organization: { select: { name: true } },
            },
          })
        : [],
      this.staff(),
    ]);
    const byEmail = new Map(accounts.map((a) => [a.email.toLowerCase(), a]));
    return {
      total,
      page: o.page,
      pageSize: o.pageSize,
      newCount,
      enquiries: rows.map((r) => {
        const a = byEmail.get(r.email.toLowerCase());
        return {
          ...r,
          handledByName: r.handledById ? (handlers.find((h) => h.id === r.handledById)?.name ?? 'Former staff') : null,
          account: a
            ? {
                userId: a.id,
                orgId: a.orgId,
                organizationName: a.organization.name,
              }
            : null,
        };
      }),
    };
  }

  async setEnquiryHandled(auth: AuthContext, id: string, handled: boolean) {
    const { count } = await this.prisma.contactMessage.updateMany({
      where: { id },
      data: handled ? { handledAt: new Date(), handledById: auth.userId } : { handledAt: null, handledById: null },
    });
    if (!count) throw new AppError('NOT_FOUND', 'That enquiry was not found.', undefined, HttpStatus.NOT_FOUND);
    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: handled ? 'support.enquiry_handled' : 'support.enquiry_reopened',
      entityType: 'contact_message',
      entityId: id,
    });
    return { handled };
  }
}

/** resolvedAt and closedAt follow the status. */
function stamps(from: SupportTicketStatus, to: SupportTicketStatus, now: Date): Prisma.SupportTicketUpdateInput {
  if (from === to) return {};
  return {
    // Closing a solved ticket keeps when it was solved.
    ...(from === 'resolved' && to === 'closed' ? {} : { resolvedAt: to === 'resolved' || to === 'closed' ? now : null }),
    closedAt: to === 'closed' ? now : null,
  };
}
