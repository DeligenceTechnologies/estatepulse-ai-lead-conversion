import { detailRows, escapeHtml, note, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

/** Plain text as email HTML: escaped, line breaks kept. */
const body = (text: string) => escapeHtml(text.length > 4000 ? `${text.slice(0, 3999).trimEnd()}…` : text).replace(/\n/g, '<br>');

const quote = (text: string) =>
  `<div style="margin:0 0 16px;padding:12px 16px;background:#f8fafc;border-left:3px solid #059669;border-radius:4px;font-size:14px;line-height:22px;color:#0f172a;">${body(text)}</div>`;

interface Mail {
  subject: string;
  html: string;
  text: string;
}

/** To the customer: RealtyVA answered their request (or opened one for them). */
export function supportReplyEmail(i: { logoUrl?: string; firstName: string; ref: string; subject: string; staffName: string; message: string; url?: string; openedByStaff?: boolean }): Mail {
  const subject = i.openedByStaff ? `[${i.ref}] RealtyVA support opened a request for you: ${i.subject}` : `[${i.ref}] New reply from RealtyVA support: ${i.subject}`;
  const lead = i.openedByStaff ? `${i.staffName} from RealtyVA support opened a request for you.` : `${i.staffName} from RealtyVA support replied to your request.`;
  return {
    subject,
    html: renderEmailLayout({
      logoUrl: i.logoUrl,
      subject,
      preheader: i.message.slice(0, 120),
      heading: `${i.ref} · ${i.subject}`,
      bodyHtml: paragraph(`Hi ${escapeHtml(i.firstName)},`) + paragraph(escapeHtml(lead)) + quote(i.message),
      button: i.url ? { label: 'View and reply', url: i.url } : undefined,
      afterButtonHtml: note('Reply in RealtyVA (Help &amp; support) so the whole conversation stays in one place. Replies to this email are not read.'),
      footer: 'You get this email because you asked RealtyVA support for help.',
    }),
    text: `Hi ${i.firstName},\n\n${lead}\n\n${i.message}\n\n${i.url ? `View and reply: ${i.url}\n\n` : ''}Reply in RealtyVA (Help & support). Replies to this email are not read.`,
  };
}

/** To RealtyVA support: a new request, or a customer reply on one. */
export function supportStaffEmail(i: {
  logoUrl?: string;
  kind: 'new' | 'reply';
  ref: string;
  subject: string;
  organization: string;
  requester: string;
  topic: string;
  priority: string;
  message: string;
  url?: string;
}): Mail {
  const subject =
    i.kind === 'new'
      ? `[${i.ref}] New ${i.priority === 'High' || i.priority === 'Urgent' ? `${i.priority.toLowerCase()} ` : ''}support request: ${i.subject}`
      : `[${i.ref}] Customer replied: ${i.subject}`;
  return {
    subject,
    html: renderEmailLayout({
      logoUrl: i.logoUrl,
      subject,
      preheader: `${i.organization}: ${i.message.slice(0, 100)}`,
      heading: `${i.ref} · ${i.subject}`,
      bodyHtml:
        detailRows([
          ['Office', escapeHtml(i.organization)],
          ['From', escapeHtml(i.requester)],
          ['Topic', escapeHtml(i.topic)],
          ['Priority', escapeHtml(i.priority)],
        ]) + quote(i.message),
      button: i.url ? { label: 'Open in the admin console', url: i.url } : undefined,
      footer: 'RealtyVA support notification (SUPPORT_NOTIFY_EMAIL).',
    }),
    text: `${subject}\n\nOffice: ${i.organization}\nFrom: ${i.requester}\nTopic: ${i.topic}\nPriority: ${i.priority}\n\n${i.message}\n\n${i.url ?? ''}`,
  };
}
