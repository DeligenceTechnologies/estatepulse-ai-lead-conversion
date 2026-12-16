import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AiPlatformService } from '@/assistant/platform/ai-platform.service';
import { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { emailLogoUrl } from '@/common/mail/email-layout';
import { PrismaService } from '@/common/prisma/prisma.service';
import { MailService } from '@/common/service/mail.service';
import { EmailContentDto, MAX_RECIPIENTS, SendEmailDto, WriteEmailDto } from './dto/email.dto';
import { customEmail } from './templates/custom-email';

export const EMAIL_SENT_ACTION = 'admin.email_sent';
/** Where branded emails point when the server has no public https address (development). */
const BRAND_SITE = 'https://realtyva.ai';

const TONE = {
  professional: 'professional and warm, clear and confident',
  friendly: 'friendly and personal, like a helpful person on the RealtyVA team',
  short: 'brief and to the point: a few short sentences',
} as const;

const WRITER_SYSTEM = `You write emails that RealtyVA staff send by hand to customers, prospects and partners.
RealtyVA is an AI lead-conversion platform for real estate teams: it calls and texts new leads within seconds, follows up, books appointments and syncs with the team's CRM.

Write the email the staff member asks for, then call write_email with it. Rules:
- Write in English unless the instructions ask for another language. The instructions may be in Hinglish or Hindi: understand them, write the email in clear English.
- Never invent facts, prices, dates, numbers, links or promises that the instructions do not give. Where a needed detail is missing, write a clear placeholder in square brackets, e.g. [date].
- subject: specific and short (under 70 characters), no ALL CAPS, no spammy words.
- heading: a short greeting or headline for the top of the email, e.g. "Hi Rohit," (empty when the email should start straight away).
- body: the message only, without the heading and without a subject line. Plain text with this formatting only: a blank line between paragraphs, **bold** for a key phrase, "- " bullet lists, [text](https://link) for links the instructions give. Short paragraphs, easy to scan.
- End the body with a sign-off such as "Best regards,\nThe RealtyVA Team" unless the instructions give a name to sign with.
- It is sent from a no-reply address: never ask the reader to reply to this email. Point them to a link, email or phone number the instructions give, or a [contact] placeholder.
- Do not mention that an AI wrote it.`;

const WRITE_TOOL = {
  name: 'write_email',
  description: 'Hand the finished email to the staff member to review. Call it exactly once.',
  inputSchema: {
    type: 'object',
    properties: {
      subject: { type: 'string', description: 'The subject line.' },
      heading: { type: 'string', description: 'Greeting or headline at the top; may be empty.' },
      body: { type: 'string', description: 'The message, in the formatting described.' },
    },
    required: ['subject', 'heading', 'body'],
  },
} as const;
const HISTORY_PAGE_SIZE = 20;

interface SentPayload {
  subject: string;
  heading?: string;
  body: string;
  button?: { label: string; url: string } | null;
  style: 'branded' | 'plain';
  to: string[];
  cc: string[];
  bcc: string[];
  replyTo: string | null;
  separate: boolean;
  sent: number;
  failed: { to: string; error: string }[];
}

/**
 * Emails RealtyVA staff write by hand in the admin console and send through SES, from MAIL_FROM.
 * Every send is kept in the audit log (who, to whom, the whole message, what failed): that is also
 * the Sent list.
 */
@Injectable()
export class AdminEmailService {
  private readonly logger = new Logger(AdminEmailService.name);
  /** The public website the branding links to: APP_URL when it is a real https site, else realtyva.ai. */
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly platform: AiPlatformService,
    config: ConfigService,
  ) {
    const app = config.get<string>('APP_URL')?.trim().replace(/\/+$/, '');
    this.siteUrl = app && /^https:\/\/(?!localhost|127\.)/i.test(app) ? app : BRAND_SITE;
  }

  /** Whether email can go out now: SES's own account state and today's quota. */
  status() {
    return this.mail.accountStatus().then((s) => ({ ...s, maxRecipients: MAX_RECIPIENTS }));
  }

  /** The email exactly as it will be sent. */
  preview(dto: EmailContentDto) {
    return this.render(dto);
  }

  async send(dto: SendEmailDto, auth: AuthContext) {
    if (!this.mail.enabled) throw new AppError('MAIL_DISABLED', 'Email is not set up on this server (MAIL_PROVIDER).', undefined, HttpStatus.SERVICE_UNAVAILABLE);
    if (!dto.subject.trim()) throw new AppError('VALIDATION_ERROR', 'Add a subject.', undefined, HttpStatus.BAD_REQUEST);
    if (!dto.body.trim()) throw new AppError('VALIDATION_ERROR', 'Write a message.', undefined, HttpStatus.BAD_REQUEST);
    const to = dto.to;
    const cc = (dto.cc ?? []).filter((a) => !to.includes(a));
    const bcc = (dto.bcc ?? []).filter((a) => !to.includes(a) && !cc.includes(a));
    const separate = Boolean(dto.separate) && to.length > 1;
    if (separate && (cc.length || bcc.length)) throw new AppError('VALIDATION_ERROR', 'Cc and Bcc cannot be used when each person gets their own copy.', undefined, HttpStatus.BAD_REQUEST);
    if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw new AppError('VALIDATION_ERROR', `At most ${MAX_RECIPIENTS} recipients in one send.`, undefined, HttpStatus.BAD_REQUEST);

    const mail = this.render(dto);
    const replyTo = dto.replyTo ? [dto.replyTo.toLowerCase()] : undefined;
    const failed: { to: string; error: string }[] = [];
    const messageIds: string[] = [];
    // One message to everyone, or one per To address (sent in turn, well under SES's rate).
    const batches = separate ? to.map((a) => ({ to: [a], cc: [], bcc: [] })) : [{ to, cc, bcc }];
    for (const b of batches) {
      try {
        const id = await this.mail.send({ ...mail, to: b.to, cc: b.cc, bcc: b.bcc, replyTo });
        if (id) messageIds.push(id);
      } catch (error) {
        const message = (error as Error).message.replace(/^SES failed: /, '').slice(0, 300);
        this.logger.warn(`Admin email to ${b.to.join(', ')} failed: ${message}`);
        for (const a of b.to) failed.push({ to: a, error: message });
      }
    }
    const sent = separate ? to.length - failed.length : failed.length ? 0 : to.length + cc.length + bcc.length;

    const payload: SentPayload = {
      subject: mail.subject,
      heading: dto.heading?.trim() || undefined,
      body: dto.body,
      button: dto.button?.label && dto.button.url ? { label: dto.button.label, url: dto.button.url } : null,
      style: dto.style,
      to,
      cc,
      bcc,
      replyTo: replyTo?.[0] ?? null,
      separate,
      sent,
      failed,
    };
    const entry = await this.prisma.auditLog.create({
      data: {
        orgId: auth.organizationId,
        actorType: 'user',
        actorId: auth.userId,
        action: EMAIL_SENT_ACTION,
        entityType: 'email',
        payload: { ...payload, messageIds } as unknown as Prisma.InputJsonValue,
      },
      select: { id: true },
    });

    if (!sent) throw new AppError('EMAIL_NOT_SENT', `Not sent: ${failed[0]?.error ?? 'SES refused it.'}`, undefined, HttpStatus.BAD_GATEWAY);
    return { id: entry.id, sent, failed };
  }

  /**
   * The Virtual Assistant writes the email from staff's instructions (or improves the draft). It only
   * writes: nothing is sent, staff read it and press Send themselves.
   */
  async write(dto: WriteEmailDto) {
    if (!dto.instructions.trim() && !dto.body?.trim()) throw new AppError('VALIDATION_ERROR', 'Say what the email should be about.', undefined, HttpStatus.BAD_REQUEST);
    const providers = await this.platform.staffProviders();
    if (!providers.length) throw new AppError('ASSISTANT_OFF', 'No AI key is set on the server (ANTHROPIC_API_KEY or OPENAI_API_KEY).', undefined, HttpStatus.SERVICE_UNAVAILABLE);

    const people = await this.recipientNames(dto.to ?? []);
    const draft = dto.body?.trim() ? `\n\nThe current draft, to improve (keep what is good, fix the rest):\nSubject: ${dto.subject ?? ''}\n${dto.body}` : '';
    const request = [
      dto.instructions.trim() ? `What the email should say:\n${dto.instructions.trim()}` : 'Improve this draft.',
      `Tone: ${TONE[dto.tone]}`,
      people.length ? `It goes to: ${people.join('; ')}.` : 'Greet the reader by the name the instructions give, if any; otherwise without a name.',
      draft,
    ].join('\n\n');

    // The chosen model first; when it fails (retired model, no credit, outage) the other provider writes it.
    let turn: Awaited<ReturnType<(typeof providers)[number]['provider']['complete']>> | null = null;
    const errors: string[] = [];
    for (const { provider, label } of providers) {
      try {
        turn = await provider.complete({
          system: WRITER_SYSTEM,
          tools: [WRITE_TOOL],
          messages: [{ role: 'user', content: [{ type: 'text', text: request }] }],
          onText: () => undefined,
          signal: AbortSignal.timeout(90_000),
        });
        break;
      } catch (error) {
        const known = provider.describe(error);
        const message = known?.message ?? (error as Error).message.split('\n')[0].slice(0, 200);
        this.logger.warn(`Email writer (${label}) failed: ${(error as Error).message}`);
        errors.push(`${label}: ${message}`);
      }
    }
    if (!turn) throw new AppError('ASSISTANT_UNAVAILABLE', `The AI could not write it. ${errors.join(' · ')}`, undefined, HttpStatus.BAD_GATEWAY);
    const call = turn.toolCalls.find((c) => c.name === WRITE_TOOL.name);
    let out = call?.input as Partial<{ subject: string; heading: string; body: string }> | undefined;
    if (!out) {
      // No tool call: take a JSON object from the text, if it wrote one.
      const text = turn.content.map((b) => (b.type === 'text' ? String((b as { text: string }).text) : '')).join('');
      try {
        out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as typeof out;
      } catch {
        out = undefined;
      }
    }
    const subject = String(out?.subject ?? '')
      .trim()
      .slice(0, 200);
    const body = String(out?.body ?? '')
      .trim()
      .slice(0, 20_000);
    if (!subject || !body) throw new AppError('ASSISTANT_UNAVAILABLE', 'The Virtual Assistant did not return an email. Try again.', undefined, HttpStatus.BAD_GATEWAY);
    return {
      subject,
      heading: String(out?.heading ?? '')
        .trim()
        .slice(0, 150),
      body,
      model: turn.model,
    };
  }

  /** "Rohit Yadav <rohit@x.com>" for addresses of people RealtyVA knows, the bare address otherwise. */
  private async recipientNames(to: string[]): Promise<string[]> {
    if (!to.length) return [];
    const users = await this.prisma.user.findMany({ where: { email: { in: to, mode: 'insensitive' } }, select: { email: true, firstName: true, lastName: true } }).catch(() => []);
    const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), `${u.firstName} ${u.lastName}`.trim()]));
    return to.slice(0, 10).map((a) => (byEmail.get(a) ? `${byEmail.get(a)} <${a}>` : a));
  }

  /** Emails sent from the console, newest first; `q` matches the subject or an address. */
  async history(page: number, q: string) {
    const term = q.trim();
    const where: Prisma.AuditLogWhereInput = {
      action: EMAIL_SENT_ACTION,
      ...(term
        ? {
            OR: [
              { payload: { path: ['subject'], string_contains: term, mode: 'insensitive' } },
              { payload: { path: ['to'], array_contains: [term.toLowerCase()] } },
              { payload: { path: ['cc'], array_contains: [term.toLowerCase()] } },
              { payload: { path: ['bcc'], array_contains: [term.toLowerCase()] } },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * HISTORY_PAGE_SIZE,
        take: HISTORY_PAGE_SIZE,
        select: { id: true, actorId: true, payload: true, createdAt: true },
      }),
    ]);
    const actorIds = [...new Set(rows.map((r) => r.actorId).filter((id): id is string => !!id))];
    const actors = actorIds.length ? await this.prisma.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, firstName: true, lastName: true, email: true } }) : [];
    const byId = new Map(actors.map((a) => [a.id, `${a.firstName} ${a.lastName}`.trim() || a.email]));
    return {
      page,
      pageSize: HISTORY_PAGE_SIZE,
      total,
      items: rows.map((r) => {
        const p = (r.payload ?? {}) as Partial<SentPayload>;
        return {
          id: r.id,
          sentAt: r.createdAt.toISOString(),
          by: r.actorId ? (byId.get(r.actorId) ?? null) : null,
          subject: p.subject ?? '',
          heading: p.heading ?? '',
          body: p.body ?? '',
          button: p.button ?? null,
          style: p.style ?? 'branded',
          to: p.to ?? [],
          cc: p.cc ?? [],
          bcc: p.bcc ?? [],
          replyTo: p.replyTo ?? null,
          separate: Boolean(p.separate),
          sent: p.sent ?? 0,
          failed: p.failed ?? [],
        };
      }),
    };
  }

  private render(dto: EmailContentDto) {
    return customEmail({
      subject: dto.subject,
      heading: dto.heading,
      body: dto.body,
      button: dto.button ?? null,
      style: dto.style,
      logoUrl: emailLogoUrl(this.siteUrl),
      siteUrl: this.siteUrl,
    });
  }
}
