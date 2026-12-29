import { describe, expect, it } from 'vitest';
import { ApiError, errorText } from './api';

/** Error toasts say what is wrong: the server's own sentence, never "Internal server error". */
describe('errorText', () => {
  it('keeps a sentence the server wrote for the person', () => {
    const taken = new ApiError('CONFLICT', 'This phone number is already connected to another RealtyVA office. Pick a different number, or disconnect it from the other office first.', 409);
    expect(errorText(taken)).toContain('already connected to another RealtyVA office');
    const telnyx = new ApiError('UPSTREAM_ERROR', 'Texting was not set up on +12025550123. Nothing was saved.', 502);
    expect(errorText(telnyx, 'Could not save.')).toBe('Texting was not set up on +12025550123. Nothing was saved.');
  });

  it('never shows a crash as "Internal server error": it says what failed and what to do', () => {
    const crash = new ApiError('INTERNAL', 'Internal server error', 500);
    expect(errorText(crash)).toBe('Something went wrong on our end. Please try again.');
    expect(errorText(crash, 'Could not save the tool.')).toBe('Could not save the tool. Something went wrong on our end. Please try again.');
  });

  it('names a dropped connection, and falls back for anything that is not an API error', () => {
    expect(errorText(new ApiError('NETWORK', 'Failed to fetch', 0))).not.toContain('Failed to fetch');
    expect(errorText(new Error('x'), 'Could not save the tool.')).toBe('Could not save the tool.');
  });
});
