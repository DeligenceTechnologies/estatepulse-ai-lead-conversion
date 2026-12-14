import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ListPager, pageRange } from './ListPager';
import { LoadError } from './LoadError';

const noop = (): void => {};

describe('LoadError', () => {
  it('says what failed and offers Retry', () => {
    const html = renderToString(<LoadError title="Couldn't load your calls" message="We couldn't reach RealtyVA." onRetry={noop} />);
    expect(html).toContain('role="alert"');
    expect(html).toContain('Couldn&#x27;t load your calls');
    expect(html).toContain('We couldn&#x27;t reach RealtyVA.');
    expect(html).toContain('Retry');
  });

  it('has no button without a way to retry', () => {
    expect(renderToString(<LoadError message="x" />)).not.toContain('<button');
  });

  it('blocks a second retry while one is running', () => {
    const html = renderToString(<LoadError message="x" onRetry={noop} retrying />);
    expect(html).toContain('disabled');
    expect(html).toContain('aria-busy="true"');
  });
});

describe('ListPager', () => {
  const meta = { page: 2, limit: 50, count: 50, total: 342, totalPages: 7, hasNextPage: true, hasPrevPage: true };

  it('says which rows are on screen', () => {
    expect(pageRange(meta)).toBe('51–100 of 342');
    expect(pageRange({ page: 7, limit: 50, count: 42, total: 342 })).toBe('301–342 of 342');
    expect(pageRange({ page: 1, limit: 50, count: 0, total: 0 })).toBe('0 of 0');
  });

  it('shows nothing while everything fits on one page', () => {
    expect(renderToString(<ListPager meta={{ ...meta, page: 1, count: 3, total: 3, totalPages: 1, hasNextPage: false, hasPrevPage: false }} onPageChange={noop} />)).toBe('');
  });

  it('turns pages, and stops at the ends', () => {
    const html = renderToString(<ListPager meta={{ ...meta, page: 1, count: 50, hasPrevPage: false }} onPageChange={noop} labels={{ previous: 'Newer calls', next: 'Older calls' }} />);
    expect(html).toContain('1 / 7');
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="Newer calls"/);
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*aria-label="Older calls"/);
  });
});
