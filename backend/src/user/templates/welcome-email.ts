import { detailRows, escapeHtml, note, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

export interface WelcomeEmailInput {
  firstName: string;
  organizationName: string;
  roleName: string;
  email: string;
  /** The one-time link where they choose their password (the reset page, in its invite wording). */
  setPasswordUrl: string;
  /** How long that link works. */
  expiresInDays: number;
  /** The header logo (emailLogoUrl); the text logo when unset. */
  logoUrl?: string;
}

/**
 * The account-created email: who added them, the email they sign in with, and
 * a one-time link to choose their own password. No password is ever in it: a
 * mailbox keeps a password readable for years, a used or expired link is
 * worth nothing.
 */
export function welcomeEmail(input: WelcomeEmailInput): { subject: string; html: string; text: string } {
  const organization = escapeHtml(input.organizationName);
  const days = `${input.expiresInDays} day${input.expiresInDays === 1 ? '' : 's'}`;
  const subject = `Your ${input.organizationName} account on RealtyVA`;

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: `You have been added to ${input.organizationName} on RealtyVA. Choose your password to get started.`,
    eyebrow: "You're invited",
    heading: `Welcome, ${input.firstName}!`,
    bodyHtml:
      paragraph(
        `An account has been created for you at <strong>${organization}</strong> as <strong>${escapeHtml(input.roleName)}</strong>. ` +
          'Choose your password to get started.',
      ) + detailRows([['You sign in with', escapeHtml(input.email)]]),
    button: { label: 'Choose your password', url: input.setPasswordUrl },
    afterButtonHtml: note(
      `The link works once and expires in ${escapeHtml(days)}. If it has expired, use <em>Forgot password</em> on the sign-in page to get a new one.`,
    ),
    footer: `You received this email because an administrator of ${input.organizationName} added you. If you were not expecting it, you can ignore it.`,
  });

  const text = [
    `Welcome, ${input.firstName}!`,
    '',
    `An account has been created for you at ${input.organizationName} as ${input.roleName}.`,
    '',
    `You sign in with: ${input.email}`,
    '',
    `Choose your password: ${input.setPasswordUrl}`,
    '',
    `The link works once and expires in ${days}. If it has expired, use Forgot password on the sign-in page to get a new one.`,
  ].join('\n');

  return { subject, html, text };
}
