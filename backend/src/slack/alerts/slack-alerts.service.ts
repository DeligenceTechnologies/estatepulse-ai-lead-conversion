import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@/common/prisma/prisma.service';
import { isTimeZone } from '@/common/utils/zoned-time';
import type { DailySummaryStats } from '@/daily-summary/daily-summary.stats';
import { readAlertSettings, SLACK_DM_ALERT_KINDS, type SlackAlertKind } from '@/integrations/adapters/slack/slack-alert-settings';
import { SLACK_PROVIDER } from '@/integrations/adapters/slack/slack.constants';
import { fullName } from '@/lead/lead-scope';
import { nextMeeting } from '@/lead/upcoming-meeting';
import { SlackQueue } from '@/queue/slack/slack.queue';
import {
  agentChatMessages,
  connectionBrokenMessages,
  dailySummaryMessages,
  leadAssignedMessages,
  leadHotMessages,
  leadRepliedMessages,
  meetingBookedMessages,
  meetingCanceledMessages,
  transferMissedMessages,
  type AlertMessages,
  type LeadRef,
} from './slack-messages';

/** Several texts in a row from one lead make one alert per window. */
const REPLY_WINDOW_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;

/** What an office's Slack wants for one alert kind. */
interface Wanted {
  connectionId: string;
  /** The channel picked for this alert, if any. */
  channel: string | null;
  /** Whether the agent the lead belongs to gets it as a DM. */
  dm: boolean;
}

/**
 * Turns things that happen in RealtyVA into Slack posts, by the office's
 * choice on its Slack connection: each alert kind goes to the channel picked
 * for it (or nowhere), and the agent a lead belongs to gets their own alerts
 * as a DM. Everything is queued (SlackQueue) and posted by SlackPostWorker.
 *
 * Every public method but the daily summary's is fire-and-forget: it never
 * throws and never slows down what triggered it. An office without Slack
 * costs one indexed read.
 */
@Injectable()
export class SlackAlerts {
  private readonly logger = new Logger(SlackAlerts.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: SlackQueue,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.replace(/\/+$/, '') || undefined;
  }

  leadAssigned(e: { orgId: string; leadId: string; agentId: string; actorId: string | null; assignedAt: Date }): void {
    this.fire('lead_assigned', e.orgId, async (want) => {
      const [lead, agent, actor] = await Promise.all([
        this.lead(e.orgId, e.leadId),
        this.prisma.user.findFirst({ where: { id: e.agentId, orgId: e.orgId }, select: { firstName: true, lastName: true } }),
        e.actorId ? this.prisma.user.findFirst({ where: { id: e.actorId, orgId: e.orgId }, select: { firstName: true, lastName: true } }) : null,
      ]);
      if (!lead || !agent || lead.assignedToId !== e.agentId) return;
      // "assigned to Sam by Sam" says nothing: a self-assignment names only the agent.
      const byName = actor && e.actorId !== e.agentId ? fullName(actor.firstName, actor.lastName, 'A teammate') : null;
      const messages = leadAssignedMessages(lead.ref, fullName(agent.firstName, agent.lastName, 'an agent'), byName);
      // Nobody needs a DM about a lead they just took themselves.
      const dmTo = e.actorId === e.agentId ? [] : [e.agentId];
      await this.post('lead_assigned', e.orgId, want, messages, dmTo, `lead_assigned:${e.leadId}:${e.agentId}:${e.assignedAt.getTime()}`);
    });
  }

  /** A text a person has to answer (the AI is off for the lead): the channel, and the lead's agent with the text. */
  leadReplied(orgId: string, leadId: string, text: string, at = new Date()): void {
    this.fire('lead_replied', orgId, async (want) => {
      const lead = await this.lead(orgId, leadId);
      if (!lead) return;
      const window = Math.floor(at.getTime() / REPLY_WINDOW_MS);
      await this.post('lead_replied', orgId, want, leadRepliedMessages(lead.ref, text), [lead.assignedToId], `lead_replied:${leadId}:${window}`);
    });
  }

  /** A text in a chat an agent took over: only that agent, by DM. */
  agentChatReply(orgId: string, leadId: string, text: string, at = new Date()): void {
    this.fire('lead_replied', orgId, async (want) => {
      const lead = await this.lead(orgId, leadId);
      if (!lead?.takenOverById) return;
      const window = Math.floor(at.getTime() / REPLY_WINDOW_MS);
      await this.post('lead_replied', orgId, { ...want, channel: null }, agentChatMessages(lead.ref, text), [lead.takenOverById], `agent_chat:${leadId}:${window}`);
    });
  }

  leadHot(orgId: string, leadId: string): void {
    this.fire('lead_hot', orgId, async (want) => {
      const lead = await this.lead(orgId, leadId);
      if (!lead) return;
      const hour = Math.floor(Date.now() / HOUR_MS);
      await this.post('lead_hot', orgId, want, leadHotMessages(lead.ref, lead.aiSummary), [lead.assignedToId], `lead_hot:${leadId}:${hour}`);
    });
  }

  meetingBooked(orgId: string, leadId: string): void {
    this.fire('meeting_booked', orgId, async (want) => {
      const [lead, meeting, timeZone] = await Promise.all([this.lead(orgId, leadId), nextMeeting(this.prisma, orgId, leadId), this.timeZone(orgId)]);
      if (!lead) return;
      const when = meeting ? meetingTime(meeting.startsAt, timeZone) : null;
      const host = meeting?.hostUser ? fullName(meeting.hostUser.firstName, meeting.hostUser.lastName) || null : null;
      const hostId = meeting ? await this.hostId(orgId, leadId, meeting.startsAt) : null;
      const key = `meeting_booked:${leadId}:${meeting?.startsAt.getTime() ?? Math.floor(Date.now() / HOUR_MS)}`;
      await this.post('meeting_booked', orgId, want, meetingBookedMessages(lead.ref, when, host), [hostId ?? lead.assignedToId], key);
    });
  }

  meetingCanceled(orgId: string, leadId: string): void {
    this.fire('meeting_canceled', orgId, async (want) => {
      const lead = await this.lead(orgId, leadId);
      if (!lead) return;
      const hour = Math.floor(Date.now() / HOUR_MS);
      await this.post('meeting_canceled', orgId, want, meetingCanceledMessages(lead.ref), [lead.assignedToId], `meeting_canceled:${leadId}:${hour}`);
    });
  }

  transferMissed(orgId: string, leadId: string, transferId: string): void {
    this.fire('transfer_missed', orgId, async (want) => {
      const lead = await this.lead(orgId, leadId);
      if (!lead) return;
      await this.post('transfer_missed', orgId, want, transferMissedMessages(lead.ref), [lead.assignedToId], `transfer_missed:${transferId}`);
    });
  }

  connectionBroken(e: { orgId: string; connectionId: string; providerLabel: string; account?: string | null; impact: string; reconnectPath: string; brokenAt: Date }): void {
    this.fire('connection_broken', e.orgId, async (want) => {
      const reconnectUrl = this.appUrl ? `${this.appUrl}${e.reconnectPath}` : undefined;
      const messages = connectionBrokenMessages(e.providerLabel, e.account ?? null, e.impact, reconnectUrl);
      await this.post('connection_broken', e.orgId, want, messages, [], `connection_broken:${e.connectionId}:${e.brokenAt.getTime()}`);
    });
  }

  /** The offices among `orgIds` that picked a channel for the daily summary. */
  async dailySummaryOrgs(orgIds: string[]): Promise<Set<string>> {
    if (!orgIds.length) return new Set();
    const rows = await this.prisma.integrationConnection.findMany({
      where: { orgId: { in: orgIds }, provider: SLACK_PROVIDER, status: 'connected' },
      select: { orgId: true, settings: true },
    });
    return new Set(rows.filter((r) => readAlertSettings(r.settings).channels.daily_summary).map((r) => r.orgId));
  }

  /**
   * Queues the day's summary for the office's summary channel. Awaited by the
   * daily summary runner, so a failure retries with the email. True when queued.
   */
  async dailySummary(orgId: string, input: { date: string; dayLabel: string; coverage: string; stats: DailySummaryStats }): Promise<boolean> {
    const want = await this.wanted('daily_summary', orgId);
    if (!want?.channel) return false;
    const messages = dailySummaryMessages({ ...input, dashboardUrl: this.appUrl ? `${this.appUrl}/dashboard` : undefined });
    await this.post('daily_summary', orgId, want, messages, [], `daily_summary:${orgId}:${input.date}`);
    return true;
  }

  // ─── Internals ──────────────────────────────────────────────────────────────────────────

  private fire(kind: SlackAlertKind, orgId: string, work: (want: Wanted) => Promise<void>): void {
    void (async () => {
      const want = await this.wanted(kind, orgId);
      if (want) await work(want);
    })().catch((error) => this.logger.warn(`Slack ${kind} alert for organization ${orgId} was not queued: ${(error as Error).message}`));
  }

  /** Null when the office has no working Slack, or wants this alert nowhere. */
  private async wanted(kind: SlackAlertKind, orgId: string): Promise<Wanted | null> {
    const row = await this.prisma.integrationConnection.findFirst({
      where: { orgId, provider: SLACK_PROVIDER, status: 'connected' },
      orderBy: { createdAt: 'desc' },
      select: { id: true, settings: true },
    });
    if (!row) return null;
    const settings = readAlertSettings(row.settings);
    const channel = settings.channels[kind]?.id ?? null;
    const dm = settings.dmAgents && SLACK_DM_ALERT_KINDS.has(kind);
    return channel || dm ? { connectionId: row.id, channel, dm } : null;
  }

  private async post(kind: SlackAlertKind, orgId: string, want: Wanted, messages: AlertMessages, dmTo: (string | null | undefined)[], dedupeKey: string): Promise<void> {
    const base = { kind, orgId, connectionId: want.connectionId };
    if (want.channel && messages.channel) {
      await this.queue.enqueue({ ...base, to: { channel: want.channel }, ...messages.channel }, { dedupeKey: `${dedupeKey}:channel` });
    }
    const ids = [...new Set(dmTo.filter((id): id is string => Boolean(id)))];
    if (!want.dm || !messages.dm || !ids.length) return;
    const agents = await this.prisma.user.findMany({ where: { id: { in: ids }, orgId, status: 'active' }, select: { id: true, email: true } });
    for (const agent of agents) {
      await this.queue.enqueue({ ...base, to: { userId: agent.id, email: agent.email }, ...messages.dm }, { dedupeKey: `${dedupeKey}:dm:${agent.id}` });
    }
  }

  private async lead(orgId: string, leadId: string) {
    const lead = await this.prisma.lead.findFirst({
      where: { id: leadId, orgId },
      select: {
        firstName: true,
        lastName: true,
        assignedToId: true,
        takenOverById: true,
        aiSummary: true,
        leadSource: { select: { name: true } },
      },
    });
    if (!lead) return null;
    const ref: LeadRef = {
      name: fullName(lead.firstName, lead.lastName, 'Unnamed lead'),
      source: lead.leadSource?.name ?? null,
      url: this.appUrl ? `${this.appUrl}/leads?lead=${encodeURIComponent(leadId)}` : undefined,
    };
    return { ...lead, ref };
  }

  /** The agent hosting the lead's meeting at `startsAt`, when RealtyVA knows them. */
  private async hostId(orgId: string, leadId: string, startsAt: Date): Promise<string | null> {
    const meeting = await this.prisma.calendarMeeting.findFirst({ where: { orgId, leadId, startsAt }, select: { hostUserId: true } });
    return meeting?.hostUserId ?? null;
  }

  private async timeZone(orgId: string): Promise<string> {
    const row = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { timezone: true } });
    return isTimeZone(row?.timezone) ? row!.timezone : 'UTC';
  }
}

/** "Tue, Dec 8, 3:00 PM EST" in the office's time zone. */
function meetingTime(startsAt: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
    timeZoneName: 'short',
  }).format(startsAt);
}
