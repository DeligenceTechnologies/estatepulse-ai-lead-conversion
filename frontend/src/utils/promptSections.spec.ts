import { describe, expect, it } from 'vitest';
import {
  BOOKING_SECTION,
  SMS_SECTION,
  isAppVariablesUrl,
  rebuildPrompt,
  sectionOf,
  withSectionFrom,
  withoutSection,
} from './promptSections';

// The markers exactly as the server writes them (booking-prompt.ts, sms-prompt.ts).
const booking = [
  '[RealtyVA: appointment booking — added by In-call booking in AI Settings; turn it off there to remove]',
  '# Booking an appointment',
  'Offer a 30-minute "Intro call".',
  '[End of RealtyVA appointment booking]',
].join('\n');
const sms = [
  '[RealtyVA: text conversations — added by "Let this agent handle SMS" in AI Settings; turn it off there to remove]',
  '# Text conversations',
  'Write like a person texting.',
  '[End of RealtyVA text conversations]',
].join('\n');
const base = 'You are Ava, a buyer agent.\nAsk about budget.';

describe('withoutSection', () => {
  it('takes out a section and nothing else', () => {
    expect(withoutSection(`${base}\n\n${booking}`, BOOKING_SECTION)).toBe(base);
    expect(withoutSection(`${base}\n\n${booking}\n\n${sms}`, BOOKING_SECTION)).toBe(`${base}\n\n${sms}`);
  });

  it('finds sections written before the rename', () => {
    const old = booking.replace('[RealtyVA: ', '[EstatePulse: ').replace('[End of RealtyVA ', '[End of EstatePulse ');
    expect(withoutSection(`${base}\n\n${old}`, BOOKING_SECTION)).toBe(base);
  });

  it('leaves a prompt without the section alone', () => {
    expect(withoutSection(base, SMS_SECTION)).toBe(base);
  });
});

describe('rebuildPrompt', () => {
  const full = `${base}\n\n${booking}\n\n${sms}`;

  it('drops the sections whose switches are off', () => {
    expect(rebuildPrompt(full, { booking: false, sms: false })).toBe(base);
    expect(rebuildPrompt(full, { booking: false, sms: true })).toBe(`${base}\n\n${sms}`);
    expect(rebuildPrompt(full, { booking: true, sms: false })).toBe(`${base}\n\n${booking}`);
  });

  it('leaves the prompt as it is when a switch is on or unknown', () => {
    expect(rebuildPrompt(full, { booking: true, sms: true })).toBe(full);
    expect(rebuildPrompt(full, { booking: null, sms: null })).toBe(full);
  });

  it('keeps the owner’s own edits', () => {
    const edited = `${base}\nNever discuss commission.\n\n${booking}`;
    expect(rebuildPrompt(edited, { booking: false, sms: null })).toBe(`${base}\nNever discuss commission.`);
  });
});

describe('withSectionFrom', () => {
  it('adds the section the server now has, keeping unsaved edits', () => {
    const edited = `${base}\nNever discuss commission.`;
    expect(withSectionFrom(edited, `${base}\n\n${sms}`, SMS_SECTION)).toBe(`${edited}\n\n${sms}`);
  });

  it('takes the section out when the server no longer has it', () => {
    expect(withSectionFrom(`${base}\n\n${sms}`, base, SMS_SECTION)).toBe(base);
  });

  it('replaces the section in place', () => {
    const newer = booking.replace('Intro call', 'Buyer consult');
    const text = `${base}\n\n${booking}\n\nTail.`;
    expect(withSectionFrom(text, newer, BOOKING_SECTION)).toBe(`${base}\n\n${newer}\n\nTail.`);
    expect(sectionOf(withSectionFrom(text, newer, BOOKING_SECTION), BOOKING_SECTION)).toBe(newer);
  });
});

describe('isAppVariablesUrl', () => {
  it('knows RealtyVA’s own lead-details URL', () => {
    expect(isAppVariablesUrl('https://api.realtyva.ai/webhooks/telnyx/assistant-variables')).toBe(true);
    expect(isAppVariablesUrl('https://api.realtyva.ai/webhooks/telnyx/assistant-variables/')).toBe(true);
    expect(isAppVariablesUrl('https://your-portal.com/api/assistant/context')).toBe(false);
    expect(isAppVariablesUrl('')).toBe(false);
  });
});

// QA review, bug 1: an assistant held the "text conversations" section twice (one copy from before
// the rename, one added after it). The box must end with what the server saves: one copy, or none.
describe('a section that is in the prompt twice', () => {
  const old = sms.replace(/RealtyVA/g, 'EstatePulse');
  const twice = `${base}\n\n${old}\n\n${booking}\n\n${sms}`;

  it('switching it off takes out every copy and leaves the rest', () => {
    expect(withoutSection(twice, SMS_SECTION)).toBe(`${base}\n\n${booking}`);
    expect(rebuildPrompt(twice, { booking: true, sms: false })).toBe(`${base}\n\n${booking}`);
  });

  it('bringing in the server’s section leaves one copy, where the first one stood', () => {
    const out = withSectionFrom(twice, `${base}\n\n${sms}`, SMS_SECTION);
    expect(out).toBe(`${base}\n\n${sms}\n\n${booking}`);
    expect(out).not.toContain('EstatePulse');
  });
});
