import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import { BaseStatus, Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { inUse } from '@/calendar/connection/connection-state';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { DEFAULT_WORKING_HOURS, toWorkingHoursJson, type WorkingDay } from '@/common/utils/working-hours';
import { INACTIVE_STATUSES } from '@/lead/lead-status';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { isLeadTakerRole } from '@/lead/lead-scope';
import { ChatTakeoverService } from '@/telnyx/sms/chat-takeover.service';
import { assertHoursEditable, hoursEditable } from '@/user/member-contact';
import { PutAvailabilityDto } from './dto/availability.dto';
import { SendChatMessageDto } from './dto/chat-message.dto';

/**
 * Who leads can go to, and what one person does for themselves: take a chat over from the AI, and
 * their own hours and calendar (Availability). Their leads, chats and meetings are on the same
 * pages as everyone's (/v1/leads, /v1/conversations, /appointments), limited to their own leads.
 */
@Controller('agents')
export class AgentController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly chats: ChatTakeoverService,
  ) {}

  /**
   * The team with each member's open leads: for whoever sees every lead (lead.view_all) or hands them
   * out (lead.assign). Someone who sees only their own leads does not get the team's contact details.
   */
  @Get()
  @RequirePermissions(PERMISSIONS.LEAD_VIEW)
  async roster(@CurrentAuth() auth: AuthContext) {
    if (!auth.permissions.includes(PERMISSIONS.LEAD_VIEW_ALL) && !auth.permissions.includes(PERMISSIONS.LEAD_ASSIGN)) {
      throw new AppError('FORBIDDEN', 'You do not have permission to perform this action.');
    }
    const orgId = auth.organizationId;
    const [users, active, linkedEmails] = await Promise.all([
      this.prisma.user.findMany({
        where: { orgId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          status: true,
          timezone: true,
          maxActiveLeads: true,
          createdAt: true,
          roles: { select: { role: { select: { isSystem: true, permissions: true } } } },
        },
      }),
      this.prisma.lead.groupBy({
        by: ['assignedToId'],
        where: { orgId, mergedIntoId: null, assignedToId: { not: null }, status: { notIn: INACTIVE_STATUSES } },
        _count: { _all: true },
      }),
      this.calendarEmails(orgId),
    ]);
    const counts = new Map(active.map((g) => [g.assignedToId, g._count._all]));

    return users.map((u) => {
      const owner = u.roles.some(({ role }) => role.isSystem);
      // The same test as lead assignment's (LEAD_TAKER_ROLE_WHERE).
      const takesLeads = u.roles.some(({ role }) => isLeadTakerRole(role));
      return {
        id: u.id,
        firstName: u.firstName,
        lastName: u.lastName,
        email: u.email,
        phone: u.phone,
        role: owner ? 'owner' : 'agent',
        status: u.status === BaseStatus.active ? 'active' : 'suspended',
        memberSince: u.createdAt,
        timezone: u.timezone,
        title: null,
        maxActiveLeads: u.maxActiveLeads,
        hasProfile: takesLeads,
        profileId: takesLeads ? u.id : null,
        takingLeads: takesLeads && u.status === BaseStatus.active,
        activeLeads: counts.get(u.id) ?? 0,
        calendarLinked: linkedEmails !== null && linkedEmails.has(u.email.toLowerCase()),
      };
    });
  }

  /** What taking over would text the lead (the office's greeting, filled in), or null when nothing is sent. Changes nothing. */
  @Get('me/leads/:leadId/takeover')
  @RequirePermissions(PERMISSIONS.CONVERSATION_TAKEOVER)
  takeOverPreview(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.chats.preview(auth, leadId);
  }

  /** Takes over the lead's text chat: the AI stops answering them and no automated call or text reaches them. */
  @Post('me/leads/:leadId/takeover')
  @RequirePermissions(PERMISSIONS.CONVERSATION_TAKEOVER)
  takeOver(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.chats.takeOver(auth, leadId);
  }

  /** Hands the chat back: the AI answers the lead's texts again; automated outreach stays stopped. */
  @Delete('me/leads/:leadId/takeover')
  @RequirePermissions(PERMISSIONS.CONVERSATION_TAKEOVER)
  handBack(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string) {
    return this.chats.handBack(auth, leadId);
  }

  /** Texts the lead, while this agent holds the chat. */
  @Post('me/leads/:leadId/messages')
  @RequirePermissions(PERMISSIONS.CONVERSATION_TAKEOVER)
  sendMessage(@CurrentAuth() auth: AuthContext, @Param('leadId', ParseUUIDPipe) leadId: string, @Body() body: SendChatMessageDto) {
    return this.chats.send(auth, leadId, body);
  }

  @Get('me/availability')
  @RequirePermissions(PERMISSIONS.AVAILABILITY_VIEW)
  async availability(@CurrentAuth() auth: AuthContext) {
    const user = await this.prisma.user.findFirstOrThrow({
      where: { id: auth.userId, orgId: auth.organizationId },
      select: { timezone: true, workingHours: true, source: true },
    });
    return { timezone: user.timezone, days: readWeek(user.workingHours), source: user.source, editable: hoursEditable(user.source) };
  }

  /** Only for a member made in RealtyVA: hours that came from a calendar are not changed here, by anyone. */
  @Put('me/availability')
  @RequirePermissions(PERMISSIONS.AVAILABILITY_EDIT)
  async saveAvailability(@CurrentAuth() auth: AuthContext, @Body() body: PutAvailabilityDto) {
    const me = await this.prisma.user.findFirstOrThrow({ where: { id: auth.userId, orgId: auth.organizationId }, select: { source: true } });
    assertHoursEditable(me.source);
    const user = await this.prisma.user.update({
      where: { id: auth.userId },
      data: { workingHours: toWorkingHoursJson(body.days) },
      select: { timezone: true, workingHours: true, source: true },
    });
    return { timezone: user.timezone, days: readWeek(user.workingHours), source: user.source, editable: hoursEditable(user.source) };
  }

  @Get('me/calendar')
  @RequirePermissions(PERMISSIONS.AVAILABILITY_VIEW)
  async calendar(@CurrentAuth() auth: AuthContext) {
    const [connection, user] = await Promise.all([
      this.prisma.calendarConnection.findFirst({
        where: inUse(auth.organizationId),
        select: { id: true, provider: true, status: true, syncedAt: true },
      }),
      this.prisma.user.findUniqueOrThrow({ where: { id: auth.userId }, select: { email: true } }),
    ]);
    const member = connection
      ? await this.prisma.calendarMember.findFirst({
          where: { connectionId: connection.id, email: { equals: user.email, mode: 'insensitive' } },
          select: { externalId: true, schedulingUrl: true },
        })
      : null;
    return {
      organizationConnected: connection?.status === 'active',
      provider: connection?.provider ?? null,
      syncEnabled: connection?.status === 'active',
      schedulingUserId: member?.externalId ?? null,
      schedulingUrl: member?.schedulingUrl ?? null,
      lastSyncedAt: connection?.syncedAt?.toISOString() ?? null,
    };
  }

  /** Emails of the members of the calendar in use; null when none is connected. */
  private async calendarEmails(orgId: string): Promise<Set<string> | null> {
    const connection = await this.prisma.calendarConnection.findFirst({ where: inUse(orgId), select: { id: true } });
    if (!connection) return null;
    const members = await this.prisma.calendarMember.findMany({
      where: { connectionId: connection.id },
      select: { email: true },
    });
    return new Set(members.map((m) => m.email.toLowerCase()));
  }
}

function readWeek(value: Prisma.JsonValue): WorkingDay[] {
  const days = Array.isArray(value) ? (value as unknown as WorkingDay[]) : [];
  return days.length === 7 ? days : [...DEFAULT_WORKING_HOURS];
}
