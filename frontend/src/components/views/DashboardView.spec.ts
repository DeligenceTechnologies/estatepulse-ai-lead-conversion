import { describe, expect, it } from 'vitest';
import { formatDuration } from './DashboardView';
import { share } from '../dashboard/charts';

describe('dashboard numbers as the reader sees them', () => {
  it('writes speed to lead in two units at most', () => {
    expect(formatDuration(38)).toBe('38s');
    expect(formatDuration(525)).toBe('8m 45s');
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe('3h 20m');
    expect(formatDuration(187_400)).toBe('2d 4h');
  });

  it('never shows 0% for a part that holds something', () => {
    expect(share(1, 500)).toBe('<1%');
    expect(share(0, 500)).toBe('0%');
    expect(share(33, 64)).toBe('52%');
    expect(share(0, 0)).toBe('—');
  });
});
