import { escapeHtml, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

/** The team's "Book a demo" calendar; the same link as the website's Book a demo (frontend landing/demo.ts). */
export const DEMO_BOOKING_URL = 'https://calendly.com/deligence/meeting';

export interface OwnerWelcomeEmailInput {
  /** The header logo (emailLogoUrl); the text logo when unset. */
  logoUrl?: string;
  firstName: string;
  /** Where "Book a Free Setup & Demo Call" goes. */
  demoUrl: string;
  /**
   * Whether replies reach the team (the email carries a Reply-To). Without one it comes from a
   * no-reply address, so it does not ask them to reply.
   */
  repliesWelcome: boolean;
}

const HELP = [
  'Help you integrate RealtyVA with your existing tools and CRM.',
  'Walk you through how the platform works.',
  'Give you a personal demo and show you how it can fit into your day-to-day operations.',
  'Answer any questions or clear up any doubts you may have.',
] as const;

const TAGLINE = 'Leads Managed. Daily Work Handled.';

/**
 * Sent once, after the owner who created the workspace signs in for the first time: a welcome,
 * and an offer of a free setup and demo call with the team.
 */
export function ownerWelcomeEmail(input: OwnerWelcomeEmailInput): { subject: string; html: string; text: string } {
  const subject = 'Welcome to RealtyVA.ai!';
  const helpLine = input.repliesWelcome
    ? "We're always happy to help, so feel free to reply to this email if you have any questions."
    : "We're always happy to help with any questions you have.";

  const list = `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:25px;color:#334155;">${HELP.map(
    (item) => `<li style="margin:0 0 6px;">${escapeHtml(item)}</li>`,
  ).join('')}</ul>`;

  const freeNote = `
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:4px 0 16px;background:#f0fbf9;border:1px solid #c7ece6;border-radius:12px;">
                <tr>
                  <td style="padding:16px 20px;font-size:14px;line-height:22px;color:#334155;">
                    <strong style="color:#021e40;">There's absolutely no cost for this help or demo.</strong>
                    We simply want to make sure you understand the platform, get comfortable using it, and see how it can help your business.
                  </td>
                </tr>
              </table>`;

  const signOff = `
              <p style="margin:28px 0 0;font-size:15px;line-height:25px;color:#334155;">${escapeHtml(helpLine)}</p>
              <p style="margin:16px 0 0;font-size:15px;line-height:25px;color:#334155;">Looking forward to helping you get started!</p>
              <p style="margin:20px 0 0;font-size:15px;line-height:25px;color:#334155;">Best regards,<br><strong style="color:#0f172a;">Team RealtyVA</strong></p>
              <p style="margin:6px 0 0;font-size:13px;line-height:20px;color:#64748b;">RealtyVA | ${escapeHtml(TAGLINE)}</p>`;

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: "Thanks for signing up! Book a free setup & demo call: we'll help you get the most out of RealtyVA.",
    eyebrow: 'Welcome aboard',
    heading: 'Welcome to RealtyVA.ai!',
    bodyHtml:
      paragraph(`Hi ${escapeHtml(input.firstName)},`) +
      paragraph("Thanks for signing up. We're excited to have you on board!") +
      paragraph(
        "We'd love to help you get the most out of RealtyVA and make sure everything works smoothly for your business.",
      ) +
      paragraph("If you'd like, we'd be happy to:") +
      list +
      freeNote +
      paragraph('You can book a quick call with us at a time that works best for you:'),
    button: { label: 'Book a Free Setup & Demo Call', url: input.demoUrl },
    afterButtonHtml: signOff,
    footer: 'You received this email because you signed up for RealtyVA.',
  });

  const text = [
    `Hi ${input.firstName},`,
    '',
    'Welcome to RealtyVA.ai!',
    '',
    "Thanks for signing up. We're excited to have you on board!",
    '',
    "We'd love to help you get the most out of RealtyVA and make sure everything works smoothly for your business.",
    '',
    "If you'd like, we'd be happy to:",
    ...HELP.map((item) => `- ${item}`),
    '',
    "There's absolutely no cost for this help or demo. We simply want to make sure you understand the platform, get comfortable using it, and see how it can help your business.",
    '',
    'You can book a quick call with us at a time that works best for you:',
    `Book a Free Setup & Demo Call: ${input.demoUrl}`,
    '',
    helpLine,
    '',
    'Looking forward to helping you get started!',
    '',
    'Best regards,',
    'Team RealtyVA',
    `RealtyVA | ${TAGLINE}`,
  ].join('\n');

  return { subject, html, text };
}
