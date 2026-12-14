import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { EmailQueue } from '@/queue/email/email.queue';
import { TOPIC_LABEL, ticketRef } from './support.constants';
import { supportReplyEmail, supportStaffEmail } from './templates/support-emails';
import type { SupportPriority, SupportTopic } from '@prisma/client';

interface TicketFacts {
  id: string;
  number: number;
  subject: string;
  topic: SupportTopic;
  priority: SupportPriority;
  requesterName: string;
  requesterEmail: string;
  organizationName: string;
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * Support emails through SES (the email queue): customers hear when RealtyVA answers, and
 * SUPPORT_NOTIFY_EMAIL hears about new requests and customer replies. Never fails the request
 * that caused it: with email off or the queue down, the ticket is still saved and seen in the apps.
 */
@Injectable()
export class SupportNotifier {
  private readonly logger = new Logger(SupportNotifier.name);
  private readonly appUrl?: string;
  private readonly adminUrl?: string;
  private readonly staffTo: string[];

  constructor(
    config: ConfigService,
    private readonly email: EmailQueue,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.replace(/\/+$/, '');
    this.adminUrl = config.get<string>('ADMIN_URL')?.replace(/\/+$/, '');
    this.staffTo = (config.get<string>('SUPPORT_NOTIFY_EMAIL') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }

  /** The customer app's page for one request. */
  customerUrl(ticketId: string) {
    return this.appUrl ? `${this.appUrl}/support?ticket=${encodeURIComponent(ticketId)}` : undefined;
  }

  toStaff(kind: 'new' | 'reply', t: TicketFacts, message: string, messageId: string) {
    if (!this.staffTo.length) return;
    this.send(
      {
        kind: `support.staff_${kind}`,
        to: this.staffTo,
        ...supportStaffEmail({
          logoUrl: emailLogoUrl(this.appUrl),
          kind,
          ref: ticketRef(t.number),
          subject: t.subject,
          organization: t.organizationName,
          requester: `${t.requesterName} <${t.requesterEmail}>`,
          topic: TOPIC_LABEL[t.topic],
          priority: cap(t.priority),
          message,
          url: this.adminUrl ? `${this.adminUrl}/support?t=${encodeURIComponent(t.id)}` : undefined,
        }),
      },
      `support:${messageId}:staff`,
    );
  }

  toCustomer(t: TicketFacts, staffName: string, message: string, messageId: string, openedByStaff = false) {
    this.send(
      {
        kind: 'support.reply',
        to: t.requesterEmail,
        ...supportReplyEmail({
          logoUrl: emailLogoUrl(this.appUrl),
          firstName: t.requesterName.split(' ')[0] || 'there',
          ref: ticketRef(t.number),
          subject: t.subject,
          staffName,
          message,
          url: this.customerUrl(t.id),
          openedByStaff,
        }),
      },
      `support:${messageId}:customer`,
    );
  }

  private send(data: Parameters<EmailQueue['enqueue']>[0], dedupeKey: string) {
    this.email.enqueue(data, { dedupeKey }).catch((error) => this.logger.warn(`Support email (${data.kind}) not queued: ${(error as Error).message}`));
  }
}
