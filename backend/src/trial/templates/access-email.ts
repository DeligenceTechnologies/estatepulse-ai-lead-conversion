import { escapeHtml, paragraph, renderEmailLayout } from '@/common/mail/email-layout';

export type AccessEmailKind = 'ending' | 'ended' | 'granted';

export interface AccessEmailInput {
  kind: AccessEmailKind;
  logoUrl?: string;
  firstName: string;
  organizationName: string;
  /** The free month, or time RealtyVA staff gave them. Changes the wording only. */
  trial: boolean;
  endsAt: Date;
  /** The office's IANA zone, for the date. */
  timezone: string;
  /** For `ending`. */
  daysLeft?: number;
  demoUrl: string;
  /** Set when a plan can be bought in the app: the emails then point there instead of at a demo. */
  plansUrl?: string;
  /** For `granted`: where the app is. */
  appUrl?: string;
}

function longDate(at: Date, timeZone: string): string {
  const options = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' } as const;
  try {
    return at.toLocaleDateString('en-US', { ...options, timeZone });
  } catch {
    return at.toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });
  }
}

/** The owner's emails about their time on RealtyVA: ending soon, ended, or staff gave them more. */
export function accessEmail(input: AccessEmailInput): { subject: string; html: string; text: string } {
  const what = input.trial ? 'free trial' : 'access';
  const day = longDate(input.endsAt, input.timezone);
  const inDays = input.daysLeft === 1 ? 'within a day' : `in ${input.daysLeft} days`;
  const org = input.organizationName;

  const copy = {
    ending: {
      subject: `Your RealtyVA ${what} ends ${input.daysLeft === 1 ? 'tomorrow' : inDays}`,
      heading: `Your ${what} ends ${inDays}`,
      lines: [
        `The RealtyVA ${what} for ${org} ends on ${day}.`,
        'After that, AI calls, texts and follow-ups pause. Your leads and history stay safe, and new leads are still saved.',
        input.plansUrl ? 'To carry on without a break, choose a plan. It takes a minute, and you can cancel any time.' : 'To carry on without a break, book a quick call with our team.',
      ],
    },
    ended: {
      subject: `Your RealtyVA ${what} has ended`,
      heading: `Your ${what} has ended`,
      lines: [
        `The RealtyVA ${what} for ${org} has ended, so AI calls, texts and follow-ups are paused.`,
        'Nothing is deleted. You can still sign in and see your leads and history, and new leads are still saved.',
        input.plansUrl ? 'Choose a plan to switch everything back on.' : 'Book a quick call with our team to switch everything back on.',
      ],
    },
    granted: {
      subject: 'Your RealtyVA account is active',
      heading: 'You’re all set',
      lines: [`RealtyVA is active for ${org} until ${day}.`, 'Calls, texts and follow-ups that were waiting carry on by themselves.'],
    },
  }[input.kind];

  const button =
    input.kind === 'granted'
      ? input.appUrl
        ? { label: 'Open RealtyVA', url: input.appUrl }
        : null
      : input.plansUrl
        ? { label: 'Choose a Plan', url: input.plansUrl }
        : { label: 'Book a Demo', url: input.demoUrl };
  return {
    subject: copy.subject,
    html: renderEmailLayout({
      logoUrl: input.logoUrl,
      subject: copy.subject,
      preheader: copy.lines[0],
      eyebrow: 'Your account',
      heading: copy.heading,
      bodyHtml: [`Hi ${input.firstName},`, ...copy.lines].map((l) => paragraph(escapeHtml(l))).join(''),
      button,
      footer: 'You received this email because you own a RealtyVA workspace.',
    }),
    text: [`Hi ${input.firstName},`, '', ...copy.lines.flatMap((l) => [l, '']), ...(button ? [`${button.label}: ${button.url}`, ''] : []), 'Team RealtyVA'].join('\n'),
  };
}
