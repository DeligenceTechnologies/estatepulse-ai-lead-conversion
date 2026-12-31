import { beforeEach, describe, expect, it, vi } from 'vitest';

const confirmToast = vi.fn(async (..._args: unknown[]) => true);
const getOwnLeadDetailsUrl = vi.fn();
vi.mock('../lib/toast', () => ({ confirmToast: (...args: unknown[]) => confirmToast(...args) }));
vi.mock('./smsConversationApi', () => ({ getOwnLeadDetailsUrl: (...args: unknown[]) => getOwnLeadDetailsUrl(...args) }));

import { askSwitchAi, askTextsOn } from './assistantSwitch';

const OWN = 'https://crm.office.example/lead-context';
const APP = 'https://api.example.com/webhooks/telnyx/assistant-variables';

beforeEach(() => {
  confirmToast.mockClear();
  confirmToast.mockResolvedValue(true);
  getOwnLeadDetailsUrl.mockReset();
});

describe('before "Let the AI answer texts from leads" is turned on (bug 13)', () => {
  it('asks nothing when the AI has no address of its own', async () => {
    getOwnLeadDetailsUrl.mockResolvedValue({ textsOn: false, url: null });
    expect(await askTextsOn('')).toBe(true);
    expect(confirmToast).not.toHaveBeenCalled();
  });

  it('shows the saved address to copy and goes on only on yes', async () => {
    getOwnLeadDetailsUrl.mockResolvedValue({ textsOn: false, url: OWN });
    confirmToast.mockResolvedValueOnce(false);
    expect(await askTextsOn('')).toBe(false);
    expect(confirmToast).toHaveBeenCalledWith(expect.stringContaining('Turning texts off later does not bring it back'), 'Turn on', OWN);
    expect(await askTextsOn('')).toBe(true);
  });

  it('cannot read the saved address: falls back to the one in the page field', async () => {
    getOwnLeadDetailsUrl.mockRejectedValue(new Error('Telnyx unreachable'));
    expect(await askTextsOn(` ${OWN} `)).toBe(true);
    expect(confirmToast).toHaveBeenCalledWith(expect.any(String), 'Turn on', OWN);
  });

  it('cannot read it and the field is empty or holds the app\'s own address: nothing to warn about', async () => {
    getOwnLeadDetailsUrl.mockRejectedValue(new Error('Telnyx unreachable'));
    expect(await askTextsOn('')).toBe(true);
    expect(await askTextsOn(APP)).toBe(true);
    expect(confirmToast).not.toHaveBeenCalled();
  });
});

describe('before another AI is put in use (bug 13)', () => {
  const ask = () => askSwitchAi({ id: 'assistant-2', to: 'Maple Homes', from: 'Lakeside' });

  it('asks about the AI being switched to', async () => {
    getOwnLeadDetailsUrl.mockResolvedValue({ textsOn: true, url: null });
    await ask();
    expect(getOwnLeadDetailsUrl).toHaveBeenCalledWith('assistant-2');
  });

  it('texts on and the new AI has its own address: the question says so and shows it to copy', async () => {
    getOwnLeadDetailsUrl.mockResolvedValue({ textsOn: true, url: OWN });
    await ask();
    expect(confirmToast).toHaveBeenCalledWith(expect.stringContaining('Copy it now if you still need it:'), 'Switch AI', OWN);
  });

  it('texts off: the switch does not touch that address, so nothing is said or shown', async () => {
    getOwnLeadDetailsUrl.mockResolvedValue({ textsOn: false, url: OWN });
    await ask();
    const [question, , copy] = confirmToast.mock.calls[0];
    expect(question).not.toMatch(/web address/);
    expect(copy).toBeNull();
  });

  it('the check fails: the switch is still asked, with a line that it could not be checked', async () => {
    getOwnLeadDetailsUrl.mockRejectedValue(new Error('Telnyx unreachable'));
    confirmToast.mockResolvedValueOnce(false);
    expect(await ask()).toBe(false);
    const [question, , copy] = confirmToast.mock.calls[0];
    expect(question).toContain('Could not check whether "Maple Homes" has its own web address');
    expect(copy).toBeNull();
  });
});
