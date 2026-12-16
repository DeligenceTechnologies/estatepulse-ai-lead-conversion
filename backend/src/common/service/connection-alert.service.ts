import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { connectionBrokenEmail } from '@/common/mail/templates/connection-broken-email';
import { webhookPausedEmail } from '@/common/mail/templates/webhook-paused-email';
import { PrismaService } from '@/common/prisma/prisma.service';
import { MailService } from '@/common/service/mail.service';
import type { AppEnv } from '@/common/utils/interface';
import { EmailQueue } from '@/queue/email/email.queue';
import { SlackAlerts } from '@/slack/alerts/slack-alerts.service';

export interface ConnectionBrokenEvent {
  orgId: string;
  /** The integration / calendar connection row; with `brokenAt`, makes the email once per break. */
  connectionId: string;
  providerLabel: string;
  account?: string | null;
  impact: string;
  /** App path the button opens, e.g. "/settings". */
  reconnectPath: string;
  brokenAt: Date;
}

/**
 * Emails the organization's active owners (and posts to the office's Slack
 * alerts channel, when it picked one) when a connection goes from working
 * to broken. Callers invoke it only on that transition, so a dead credential
 * hit many times alerts once. Fire-and-forget: never fails the caller.
 */
@Injectable()
export class ConnectionAlertService {
  private readonly logger = new Logger(ConnectionAlertService.name);
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly emailQueue: EmailQueue,
    config: ConfigService<AppEnv, true>,
    private readonly slack: SlackAlerts,
  ) {
    this.appUrl = config.get('APP_URL', { infer: true })?.replace(/\/+$/, '');
  }

  connectionBroken(event: ConnectionBrokenEvent): void {
    this.slack.connectionBroken(event);
    if (!this.mail.enabled) return;
    void this.send(event).catch((error) =>
      this.logger.error(`Could not queue the connection alert for ${event.connectionId}: ${(error as Error).message}`),
    );
  }

  /** A custom webhook paused itself after an unusual flood of deliveries. Once per pause; never fails the caller. */
  webhookAutoPaused(event: { orgId: string; webhookId: string; webhookName: string; perHour: number; pausedAt: Date }): void {
    if (!this.mail.enabled) return;
    void this.sendWebhookPaused(event).catch((error) =>
      this.logger.error(`Could not queue the webhook pause alert for ${event.webhookId}: ${(error as Error).message}`),
    );
  }

  private async sendWebhookPaused(event: { orgId: string; webhookId: string; webhookName: string; perHour: number; pausedAt: Date }): Promise<void> {
    const { org, owners } = await this.ownersOf(event.orgId);
    if (!org || !owners.length) return;
    for (const owner of owners) {
      await this.emailQueue.enqueue(
        {
          kind: 'custom_webhook.auto_paused',
          to: owner.email,
          ...webhookPausedEmail({
            logoUrl: emailLogoUrl(this.appUrl),
            firstName: owner.firstName,
            organizationName: org.name,
            webhookName: event.webhookName,
            perHour: event.perHour,
            reviewUrl: this.appUrl ? `${this.appUrl}/integrations` : undefined,
          }),
        },
        { dedupeKey: `custom_webhook.auto_paused:${event.webhookId}:${event.pausedAt.getTime()}:${owner.id}` },
      );
    }
    this.logger.log(`Webhook pause alert queued for ${owners.length} owner(s) of organization ${event.orgId}`);
  }

  private async ownersOf(orgId: string) {
    const [org, owners] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
      this.prisma.user.findMany({
        where: { orgId, status: 'active', organization: { status: 'active' }, roles: { some: { role: { isSystem: true } } } },
        select: { id: true, email: true, firstName: true },
      }),
    ]);
    return { org, owners };
  }

  private async send(event: ConnectionBrokenEvent): Promise<void> {
    const [org, owners] = await Promise.all([
      this.prisma.organization.findUnique({ where: { id: event.orgId }, select: { name: true } }),
      this.prisma.user.findMany({
        where: { orgId: event.orgId, status: 'active', organization: { status: 'active' }, roles: { some: { role: { isSystem: true } } } },
        select: { id: true, email: true, firstName: true },
      }),
    ]);
    if (!org || !owners.length) return;

    const reconnectUrl = this.appUrl ? `${this.appUrl}${event.reconnectPath}` : undefined;
    for (const owner of owners) {
      await this.emailQueue.enqueue(
        {
          kind: 'connection.broken',
          to: owner.email,
          ...connectionBrokenEmail({
            logoUrl: emailLogoUrl(this.appUrl),
            firstName: owner.firstName,
            organizationName: org.name,
            providerLabel: event.providerLabel,
            account: event.account ?? null,
            impact: event.impact,
            reconnectUrl,
          }),
        },
        { dedupeKey: `connection.broken:${event.connectionId}:${event.brokenAt.getTime()}:${owner.id}` },
      );
    }
    this.logger.log(`${event.providerLabel} disconnect alert queued for ${owners.length} owner(s) of organization ${event.orgId}`);
  }
}
