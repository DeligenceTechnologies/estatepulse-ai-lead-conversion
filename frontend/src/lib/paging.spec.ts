import { describe, expect, it } from 'vitest';
import { appendPage } from './paging';

const rows = (...ids: string[]) => ids.map((id) => ({ id }));

describe('appendPage', () => {
  it('adds the next page after the rows shown', () => {
    expect(appendPage(rows('a', 'b'), rows('c', 'd')).map((r) => r.id)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('drops rows already shown', () => {
    expect(appendPage(rows('a', 'b'), rows('b', 'c')).map((r) => r.id)).toEqual(['a', 'b', 'c']);
  });

  it('keeps the shown rows when the page is empty', () => {
    const shown = rows('a');
    expect(appendPage(shown, [])).toEqual(shown);
  });
});
