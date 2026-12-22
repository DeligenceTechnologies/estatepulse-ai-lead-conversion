import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DEMO_BOOKING_URL } from '@/auth/templates/owner-welcome-email';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { PrismaService } from '@/common/prisma/prisma.service';
import { MailService } from '@/common/service/mail.service';
import { EmailQueue } from '@/queue/email/email.queue';
import { accessEmail, type AccessEmailKind } from './templates/access-email';

/** Emails an organization's owners about their time on RealtyVA. */
@Injectable()
export class TrialMailService {
  private readonly appUrl?: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly queue: EmailQueue,
    config: ConfigService,
  ) {
    this.appUrl = config.get<string>('APP_URL')?.trim().replace(/\/+$/, '') || undefined;
  }

  get enabled(): boolean {
    return this.mail.enabled;
  }

  /** Queues one email per active owner and returns how many. Throws when the queue is down; a repeat never doubles one (dedupe key). */
  async send(orgId: string, kind: AccessEmailKind, access: { endsAt: Date; trial: boolean; daysLeft?: number }): Promise<number> {
    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      select: {
        name: true,
        settings: { select: { timezone: true } },
        users: {
          where: { status: 'active', roles: { some: { role: { isSystem: true } } } },
          select: { id: true, email: true, firstName: true },
        },
      },
    });
    if (!org) return 0;
    for (const owner of org.users) {
      await this.queue.enqueue(
        {
          kind: `access.${kind}`,
          to: owner.email,
          ...accessEmail({
            kind,
            logoUrl: emailLogoUrl(this.appUrl),
            firstName: owner.firstName,
            organizationName: org.name,
            timezone: org.settings?.timezone ?? 'UTC',
            demoUrl: DEMO_BOOKING_URL,
            appUrl: this.appUrl,
            ...access,
          }),
        },
        { dedupeKey: `access.${kind}:${owner.id}:${access.endsAt.getTime()}:${access.daysLeft === 1 ? '1d' : ''}` },
      );
    }
    return org.users.length;
  }
}
