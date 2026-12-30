import { describe, expect, it } from 'vitest';
import { accountSwitchQuestion, buyNumberQuestion, createAiQuestion, numberPrice, prettyNumber, switchAiQuestion, switchNumberQuestion } from './callAssistantCopy';

describe('the price of a number for sale', () => {
  // As Telnyx sends them: seven and five decimals.
  const telnyx = { upfront_cost: '1.0000000', monthly_cost: '1.00000', currency: 'USD' };

  it('shows two decimals and says which amount is paid once and which every month', () => {
    expect(numberPrice(telnyx)).toBe('$1.00 to buy + $1.00 a month');
  });

  it('keeps a fraction of a cent instead of rounding it away', () => {
    expect(numberPrice({ upfront_cost: '0', monthly_cost: '0.0050000' })).toBe('$0.00 to buy + $0.005 a month');
  });

  it('names another currency, and shows a dash when Telnyx gives no price', () => {
    expect(numberPrice({ upfront_cost: '1.5', monthly_cost: '2', currency: 'CAD' })).toBe('1.50 CAD to buy + 2.00 CAD a month');
    expect(numberPrice({})).toBe('—');
  });

  it('the buy question names the price, the new number and the number it replaces', () => {
    const q = buyNumberQuestion({ number: '+14185550142', cost: telnyx, current: '+14155550123' });
    expect(q).toContain('Buy +1 (418) 555-0142?');
    expect(q).toContain('Telnyx charges your account $1.00 now and $1.00 every month.');
    expect(q).toContain('The AI will call and text from +1 (418) 555-0142, not from +1 (415) 555-0123.');
    expect(q).toContain('Texts that leads send to +1 (415) 555-0123 will no longer be read here.');
  });

  it('with no number in use there is no old number to name', () => {
    const q = buyNumberQuestion({ number: '+14185550142', cost: {}, current: '' });
    expect(q).toContain('Telnyx did not give a price for this number.');
    expect(q).not.toContain('not from');
  });

  it('the switch question names both numbers', () => {
    const q = switchNumberQuestion({ to: '+12895550167', from: '+14155550123' });
    expect(q).toContain('Switch to +1 (289) 555-0167?');
    expect(q).toContain('not from +1 (415) 555-0123');
  });
});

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
  });

  it('says texts move with it, and the two things that do not: booking and documents', () => {
    expect(q).toContain('If the AI answers texts, the new AI answers them too.');
    expect(q).toMatch(/Not moved: in-call booking .*documents or websites/);
    expect(q).not.toMatch(/Not moved: texts/);
  });

  it('warns about unsaved edits only when there are some', () => {
    expect(q).not.toContain('unsaved');
    expect(switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside', unsaved: true })).toContain('Your unsaved changes on this page will be lost.');
  });

  it('still reads as a sentence when a name is missing', () => {
    expect(switchAiQuestion({ to: '', from: null })).toContain('Use this AI for your calls');
  });
});

describe('the switch question and an address for lead details the office set itself (bug 13)', () => {
  it('says nothing about it when the new AI has none, or the AI does not answer texts', () => {
    expect(switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside' })).not.toMatch(/web address/);
  });

  it('says the switch replaces it and does not bring it back, as the last line (the address is shown right under it)', () => {
    const q = switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside', unsaved: true, ownUrl: 'has' });
    expect(q).toMatch(/replaces the web address for lead details saved on "Maple Homes"\. It is not brought back later\. Copy it now if you still need it:$/);
  });

  it('says so when it could not be checked, and does not claim there is one', () => {
    const q = switchAiQuestion({ to: 'Maple Homes', from: 'Lakeside', ownUrl: 'unknown' });
    expect(q).toContain('Could not check whether "Maple Homes" has its own web address for lead details.');
    expect(q).not.toMatch(/Copy it now/);
  });
});

describe('the question before a new AI is created over the one in use', () => {
  it('says it takes the calls at once and that the current one is kept', () => {
    const q = createAiQuestion({ name: 'Maple Homes', from: 'Lakeside' });
    expect(q).toContain('Create "Maple Homes" and use it for your calls from the next call?');
    expect(q).toContain('"Lakeside" is kept and you can switch back.');
    expect(q).toMatch(/Not moved: in-call booking/);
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
