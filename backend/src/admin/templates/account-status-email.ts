import { detailRows, escapeHtml, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

/** Who the notice is about: the whole organization, or one member of it. */
export type AccountScope = 'organization' | 'member';

export interface AccountSuspendedEmailInput {
  logoUrl?: string;
  firstName: string;
  organizationName: string;
  scope: AccountScope;
  /** RealtyVA's message to the customer, as staff wrote it. */
  message: string;
  suspendedAt: Date;
  /** The website's contact page; the button is left out when unknown. */
  contactUrl?: string;
}

export interface AccountReactivatedEmailInput {
  logoUrl?: string;
  firstName: string;
  organizationName: string;
  scope: AccountScope;
  signInUrl?: string;
}

const when = (at: Date) =>
  new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' }).format(at);

/** Multi-line text as HTML: escaped, line breaks kept. */
const multiline = (text: string) => escapeHtml(text).replace(/\r?\n/g, '<br>');

/** Sent to every member when RealtyVA suspends their organization, or to one member suspended on their own. */
export function accountSuspendedEmail(input: AccountSuspendedEmailInput): { subject: string; html: string; text: string } {
  const org = input.organizationName;
  const subject = input.scope === 'organization' ? `Your RealtyVA account for ${org} has been suspended` : 'Your RealtyVA account has been suspended';
  const lead =
    input.scope === 'organization'
      ? `RealtyVA has suspended the account for ${org}.`
      : `RealtyVA has suspended your account in ${org}.`;
  const effects =
    input.scope === 'organization'
      ? [
          'No one in your organization can sign in.',
          'AI calls, texts and follow-ups to your leads are paused.',
          'New leads are still saved, and nothing has been deleted.',
        ]
      : ['You cannot sign in.', 'The rest of your organization is not affected.'];

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: lead,
    heading: `Hi ${input.firstName},`,
    bodyHtml:
      paragraph(escapeHtml(lead)) +
      detailRows([
        ['Reason', multiline(input.message)],
        ['Suspended', escapeHtml(when(input.suspendedAt))],
      ]) +
      paragraph(`<strong>While the account is suspended:</strong><br>${effects.map((e) => `• ${escapeHtml(e)}`).join('<br>')}`) +
      paragraph(escapeHtml('If you think this is a mistake, or want to resolve it, contact us and we will help.')),
    ...(input.contactUrl ? { button: { label: 'Contact RealtyVA', url: input.contactUrl } } : {}),
    footer: 'This is a notice about the status of your RealtyVA account. It cannot be turned off.',
  });

  const text = [
    `Hi ${input.firstName},`,
    '',
    lead,
    '',
    `Reason: ${input.message}`,
    `Suspended: ${when(input.suspendedAt)}`,
    '',
    'While the account is suspended:',
    ...effects.map((e) => `- ${e}`),
    '',
    'If you think this is a mistake, or want to resolve it, contact us and we will help.',
    ...(input.contactUrl ? ['', `Contact RealtyVA: ${input.contactUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}

/** Sent when RealtyVA lifts the suspension. */
export function accountReactivatedEmail(input: AccountReactivatedEmailInput): { subject: string; html: string; text: string } {
  const org = input.organizationName;
  const subject = input.scope === 'organization' ? `Your RealtyVA account for ${org} is active again` : 'Your RealtyVA account is active again';
  const lead =
    input.scope === 'organization'
      ? `The account for ${org} is active again. Everyone can sign in, and the calls, texts and follow-ups that were paused carry on.`
      : `Your account in ${org} is active again. You can sign in as usual.`;

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: lead,
    heading: `Hi ${input.firstName},`,
    bodyHtml: paragraph(escapeHtml(lead)) + paragraph(escapeHtml('For your security, sign in again on each device.')),
    ...(input.signInUrl ? { button: { label: 'Sign in', url: input.signInUrl } } : {}),
    footer: 'This is a notice about the status of your RealtyVA account. It cannot be turned off.',
  });

  const text = [`Hi ${input.firstName},`, '', lead, '', 'For your security, sign in again on each device.', ...(input.signInUrl ? ['', `Sign in: ${input.signInUrl}`] : [])].join(
    '\n',
  );
  return { subject, html, text };
}
