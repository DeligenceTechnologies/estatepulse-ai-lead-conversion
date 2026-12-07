import { describe, expect, it } from 'vitest';
import { pathForView, viewForPath } from './AppContext';

describe('view <-> path', () => {
  it('round-trips every view, underscores as hyphens', () => {
    expect(pathForView('my_availability')).toBe('/my-availability');
    expect(viewForPath('/my-availability')).toBe('my_availability');
    expect(viewForPath('/leads/')).toBe('leads');
    expect(pathForView('assistant')).toBe('/assistant');
    expect(viewForPath('/assistant')).toBe('assistant');
  });

  it('rejects paths that are not a view', () => {
    for (const p of ['/', '/xyz', '/availability', '/my_availability/extra']) {
      expect(viewForPath(p)).toBeNull();
    }
  });
});
