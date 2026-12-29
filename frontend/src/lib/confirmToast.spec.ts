import { beforeEach, describe, expect, it, vi } from 'vitest';

const shown: { onClose: () => void }[] = [];
vi.mock('react-toastify', () => ({
  toast: vi.fn((_content: unknown, options: { onClose: () => void }) => {
    shown.push(options);
  }),
}));

import { confirmToast } from './toast';

/** QA L-14: four clicks on Delete stacked four confirm boxes over the buttons. */
describe('confirmToast', () => {
  beforeEach(() => {
    shown.length = 0;
  });

  it('asks the same question once: a second click while it is open adds no box and answers no', async () => {
    const first = confirmToast('Delete this webhook?', 'Delete');
    expect(await confirmToast('Delete this webhook?', 'Delete')).toBe(false);
    expect(shown).toHaveLength(1);
    shown[0].onClose();
    expect(await first).toBe(false);
  });

  it('can be asked again once it was answered or closed, and a different question is its own box', async () => {
    const first = confirmToast('Delete this webhook?');
    void confirmToast('Generate a new secret?');
    expect(shown).toHaveLength(2);
    shown[0].onClose();
    await first;
    void confirmToast('Delete this webhook?');
    expect(shown).toHaveLength(3);
  });
});
