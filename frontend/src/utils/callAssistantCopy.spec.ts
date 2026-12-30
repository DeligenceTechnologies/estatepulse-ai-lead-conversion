import { describe, expect, it } from 'vitest';
import { accountSwitchQuestion, createAiQuestion, prettyNumber, switchAiQuestion } from './callAssistantCopy';

describe('prettyNumber', () => {
  it('spaces a North American number the way people read it', () => {
    expect(prettyNumber('+14155550123')).toBe('+1 (415) 555-0123');
  });

  it('shows another country in its international form, and anything unreadable as typed', () => {
    expect(prettyNumber('+442071838750')).toBe('+44 20 7183 8750');
    expect(prettyNumber('not a number')).toBe('not a number');
    expect(prettyNumber(null)).toBe('');
  });
});

describe('the question before another AI is put in use', () => {
  const q = switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside' });

  it('names the AI that takes the calls and the one that had them', () => {
    expect(q).toContain('Use "Maple Homes" for your calls from the next call?');
    expect(q).toContain('"Lakeside" keeps answering them');
  });

  it('says the three things that do not move: texts, booking, documents', () => {
    expect(q).toMatch(/Not moved: texts .*in-call booking .*documents or websites/);
  });

  it('warns about unsaved edits only when there are some', () => {
    expect(q).not.toContain('unsaved');
    expect(switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside', unsaved: true })).toContain('Your unsaved changes on this page will be lost.');
  });

  it('still reads as a sentence when a name is missing', () => {
    expect(switchAiQuestion({ to: '', from: null })).toContain('Use this AI for your calls');
  });
});

describe('the question before a new AI is created over the one in use', () => {
  it('says it takes the calls at once and that the current one is kept', () => {
    const q = createAiQuestion({ name: 'Maple Homes', from: 'Lakeside' });
    expect(q).toContain('Create "Maple Homes" and use it for your calls from the next call?');
    expect(q).toContain('"Lakeside" is kept and you can switch back.');
    expect(q).toMatch(/Not moved: texts/);
  });
});

describe('the question before a saved Telnyx account is put in use', () => {
  it('names the new number and the one it replaces', () => {
    const q = accountSwitchQuestion({ name: 'West office', number: '+14165550199', hasAi: true, currentNumber: '+14155550123' });
    expect(q).toContain('Switch to the Telnyx account "West office"?');
    expect(q).toContain('every call and text comes from +1 (416) 555-0199, not from +1 (415) 555-0123.');
    expect(q).toContain('The AI saved on that account takes your calls.');
  });

  it('says when the account has no number or no AI yet', () => {
    const q = accountSwitchQuestion({ name: '', number: '', hasAi: false, currentNumber: '+14155550123' });
    expect(q).toContain('This account has no number yet');
    expect(q).toContain('It has no AI yet');
  });
});
