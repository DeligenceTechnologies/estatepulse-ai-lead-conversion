import { describe, expect, it } from 'vitest';
import { mappingKey, shouldAutoReread } from './mappingReread';

describe('mappingKey', () => {
  it('is the same for the same pairs in any order', () => {
    expect(
      mappingKey([
        { fieldKey: 'b', target: 'last_name' },
        { fieldKey: 'a', target: 'first_name' },
      ]),
    ).toBe(
      mappingKey([
        { fieldKey: 'a', target: 'first_name' },
        { fieldKey: 'b', target: 'last_name' },
      ]),
    );
  });

  it('differs when a column maps somewhere else', () => {
    expect(mappingKey([{ fieldKey: 'a', target: 'first_name' }])).not.toBe(mappingKey([{ fieldKey: 'a', target: 'last_name' }]));
  });
});

describe('shouldAutoReread', () => {
  const read = mappingKey([{ fieldKey: 'a', target: 'first_name' }]);
  const changed = mappingKey([{ fieldKey: 'a', target: 'full_name' }]);

  it('reads again after the owner changes the mapping', () => {
    expect(shouldAutoReread(changed, read, null)).toBe(true);
  });

  it('does nothing when the file was already read under this mapping', () => {
    expect(shouldAutoReread(read, read, null)).toBe(false);
  });

  it('never retries a mapping whose read just failed', () => {
    expect(shouldAutoReread(changed, read, changed)).toBe(false);
  });

  it('reads a different mapping even after another one failed', () => {
    const other = mappingKey([{ fieldKey: 'a', target: 'last_name' }]);
    expect(shouldAutoReread(other, read, changed)).toBe(true);
  });
});
