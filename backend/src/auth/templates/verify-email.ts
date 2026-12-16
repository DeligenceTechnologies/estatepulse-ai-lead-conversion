import { escapeHtml, note, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

export interface VerifyEmailInput {
  /** The header logo (emailLogoUrl); the text logo when unset. */
  logoUrl?: string;
  firstName: string;
  organizationName: string;
  verifyUrl: string;
  expiresInHours: number;
}

/**
 * Sent at sign-up, and only to confirm the address: the account cannot be signed into until
 * this link is opened. Opening it confirms the email and nothing more; the owner then signs in
 * from the tab they signed up in. The welcome email follows their first sign-in.
 */
export function verifyEmail(input: VerifyEmailInput): { subject: string; html: string; text: string } {
  const subject = 'Verify your email for RealtyVA';
  const hours = `${input.expiresInHours} hours`;

  const html = renderEmailLayout({
    logoUrl: input.logoUrl,
    subject,
    preheader: `One click to verify your email and activate ${input.organizationName} on RealtyVA.`,
    eyebrow: 'One last step',
    heading: 'Verify your email address',
    bodyHtml:
      paragraph(`Hi ${escapeHtml(input.firstName)},`) +
      paragraph(
        `Please confirm that this is your email address to activate <strong>${escapeHtml(input.organizationName)}</strong> on RealtyVA.`,
      ) +
      paragraph(
        'Once it is verified, go back to the tab where you signed up and sign in with your email and password.',
      ),
    button: { label: 'Verify email', url: input.verifyUrl },
    afterButtonHtml: note(
      `This link works once and expires in <strong>${escapeHtml(hours)}</strong>. ` +
        'If you did not sign up for RealtyVA, you can safely ignore this email: no account will be activated.',
    ),
    footer: 'You received this email because this address was used to create a RealtyVA account.',
  });

  const text = [
    `Hi ${input.firstName},`,
    '',
    `Please confirm that this is your email address to activate ${input.organizationName} on RealtyVA.`,
    '',
    `Verify your email (the link works once and expires in ${hours}):`,
    input.verifyUrl,
    '',
    'Once it is verified, go back to the tab where you signed up and sign in with your email and password.',
    '',
    'If you did not sign up for RealtyVA, you can safely ignore this email: no account will be activated.',
  ].join('\n');

  return { subject, html, text };
}
