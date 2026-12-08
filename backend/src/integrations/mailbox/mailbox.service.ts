import { Injectable } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { PERMISSIONS } from '@/role/permissions';
import { CUSTOM_EMAIL_PROVIDER } from '../adapters/custom-email/custom-email.types';
import { ImapMailboxService } from '../adapters/custom-email/imap-mailbox.service';
import { GMAIL_PROVIDER, GmailMailboxService } from '../adapters/gmail/gmail-mailbox.service';
import { ProviderClient } from '../adapters/provider-client';
import { NangoService } from '../nango/nango.service';
import { MAILBOX_PROVIDERS, type Mailbox, type MailDetail, type MailSummary, type OutgoingMail } from './mailbox.types';

interface MailboxRow {
  connectionId: string;
  address: string;
  provider: string;
  mine: boolean;
  status: string;
}

/**
 * The office's mailboxes for the assistant (Gmail and custom IMAP/SMTP), and
 * the one place that decides who may use which.
 *
 * Who may use a mailbox: the person who connected it, and people who manage the
 * office's integrations (integration.update). Anyone else gets NOT_FOUND, the
 * same answer as for a mailbox that does not exist. assistant-ref.service.ts
 * applies the same rule to email refs.
 */
@Injectable()
export class MailboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly nango: NangoService,
    private readonly gmail: GmailMailboxService,
    private readonly imap: ImapMailboxService,
  ) {}

  /** The mailboxes this user may use, theirs first. */
  async mailboxes(auth: AuthContext): Promise<MailboxRow[]> {
    const manager = auth.permissions.includes(PERMISSIONS.INTEGRATION_UPDATE);
    const rows = await this.prisma.integrationConnection.findMany({
      where: {
        orgId: auth.organizationId,
        provider: { in: [...MAILBOX_PROVIDERS] },
        status: { not: 'disconnected' },
        ...(manager ? {} : { connectedById: auth.userId }),
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, provider: true, accountEmail: true, accountName: true, connectedById: true, status: true },
    });
    return rows
      .map((r) => ({
        connectionId: r.id,
        address: (r.accountEmail ?? r.accountName ?? 'mailbox').toLowerCase(),
        provider: r.provider,
        mine: r.connectedById === auth.userId,
        status: r.status,
      }))
      .sort((a, b) => Number(b.mine) - Number(a.mine));
  }

  async canUse(auth: AuthContext, connectionId: string): Promise<boolean> {
    return (await this.mailboxes(auth)).some((m) => m.connectionId === connectionId);
  }

  /**
   * The mailbox to use: the one named, else the user's own, else the only one.
   * Errors say what to do: connect a mailbox, reconnect, or name the mailbox.
   */
  async pick(auth: AuthContext, address?: string | null): Promise<Mailbox> {
    const all = await this.mailboxes(auth);
    if (!all.length) throw new AppError('NOT_FOUND', 'No email account is connected for this user. Connect Gmail or another mailbox on the Lead Integrations page first.');
    let chosen = all;
    if (address) {
      chosen = all.filter((m) => m.address === address.trim().toLowerCase());
      if (!chosen.length) throw new AppError('NOT_FOUND', `${address} is not a connected mailbox this user can use. Connected: ${all.map((m) => m.address).join(', ')}.`);
    } else if (all.length > 1) {
      const mine = all.filter((m) => m.mine);
      if (mine.length === 1) chosen = mine;
      else throw new AppError('VALIDATION_ERROR', `Several mailboxes are connected (${all.map((m) => m.address).join(', ')}). Say which mailbox to use.`);
    }
    return this.open(auth.organizationId, chosen[0]);
  }

  /** The mailbox behind a connection id from a ref. */
  async byConnection(auth: AuthContext, connectionId: string): Promise<Mailbox> {
    const m = (await this.mailboxes(auth)).find((x) => x.connectionId === connectionId);
    if (!m) throw new AppError('NOT_FOUND', 'That email is in a mailbox this user can no longer use.');
    return this.open(auth.organizationId, m);
  }

  async search(box: Mailbox, query: string, limit: number): Promise<{ emails: MailSummary[]; ignored: string[] }> {
    if (box.kind === 'imap') return this.imap.search(box, query, limit);
    return { emails: await this.gmail.search(box, query, limit), ignored: [] };
  }

  read(box: Mailbox, id: string): Promise<MailDetail> {
    return box.kind === 'imap' ? this.imap.read(box, id) : this.gmail.read(box, id);
  }

  prepare(box: Mailbox, mail: OutgoingMail): Promise<OutgoingMail & { threadId: string | null }> {
    return box.kind === 'imap' ? this.imap.prepare(box, mail) : this.gmail.prepare(box, mail);
  }

  send(box: Mailbox, mail: OutgoingMail): Promise<{ id: string | null; threadId: string | null }> {
    return box.kind === 'imap' ? this.imap.send(box, mail) : this.gmail.send(box, mail);
  }

  private async open(orgId: string, m: MailboxRow): Promise<Mailbox> {
    if (m.status === 'reauth_required') {
      throw new AppError(
        'CONFLICT',
        m.provider === GMAIL_PROVIDER
          ? `Gmail access for ${m.address} has expired. Reconnect it on the Lead Integrations page.`
          : `The mail server no longer accepts the login for ${m.address}. Update the password on the Lead Integrations page.`,
      );
    }
    if (m.provider === CUSTOM_EMAIL_PROVIDER) return { kind: 'imap', connectionId: m.connectionId, orgId, address: m.address };
    if (!this.nango.configured) throw new AppError('UPSTREAM_ERROR', 'Integrations are not configured on this server.');
    const row = await this.prisma.integrationConnection.findUniqueOrThrow({ where: { id: m.connectionId }, select: { providerConfigKey: true, nangoConnectionId: true } });
    return { kind: 'gmail', connectionId: m.connectionId, orgId, address: m.address, client: new ProviderClient(this.nango, row.providerConfigKey, row.nangoConnectionId) };
  }
}
