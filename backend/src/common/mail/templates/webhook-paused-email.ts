import { detailRows, escapeHtml, note, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

export interface WebhookPausedEmailInput {
  /** The header logo (emailLogoUrl); the text logo when unset. */
  logoUrl?: string;
  firstName: string;
  organizationName: string;
  /** The webhook's name, as the owner gave it. */
  webhookName: string;
  /** The hourly limit it went past. */
  perHour: number;
  reviewUrl?: string;
}

/** Tells an owner a custom webhook paused itself because it received far more than a real lead source sends. */
export function webhookPausedEmail(input: WebhookPausedEmailInput): { subject: string; html: string; text: string } {
  const subject = `Action needed: the "${input.webhookName}" webhook was paused`;
  const intro =
    `Your "${input.webhookName}" webhook received more than ${input.perHour} leads in one hour, far more than usual, so we paused it. ` +
    'This can mean the webhook URL was shared by mistake, or the app sending to it is stuck in a loop.';
  const held = 'New leads from it are kept, but nobody is called or texted until you resume it.';
  const advice = 'Check the latest deliveries. If they are real leads, resume the webhook. If not, delete it and create a new one with a secret.';

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: held,
    heading: `Hi ${input.firstName},`,
    bodyHtml:
      paragraph(escapeHtml(intro)) +
      detailRows([
        ['Webhook', `<strong>${escapeHtml(input.webhookName)}</strong>`],
        ['Paused', escapeHtml(held)],
      ]) +
      paragraph(escapeHtml(advice)),
    ...(input.reviewUrl ? { button: { label: 'Review the webhook', url: input.reviewUrl } } : {}),
    afterButtonHtml: note('Nothing is lost: resuming processes the kept leads in the order they arrived.'),
    footer: `You received this email because you are an owner of ${input.organizationName} on RealtyVA.`,
  });

  const text = [
    `Hi ${input.firstName},`,
    '',
    intro,
    '',
    held,
    advice,
    ...(input.reviewUrl ? ['', `Review the webhook: ${input.reviewUrl}`] : []),
  ].join('\n');

  return { subject, html, text };
}
