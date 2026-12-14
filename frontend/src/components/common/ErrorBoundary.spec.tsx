import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ErrorBoundary, isStaleChunkError } from './ErrorBoundary';

/** A boundary that caught `error`, as React leaves it after getDerivedStateFromError. */
const caught = (error: unknown, props: Partial<ErrorBoundary['props']> = {}) => {
  const b = new ErrorBoundary({ children: 'page', ...props });
  b.state = ErrorBoundary.getDerivedStateFromError(error);
  return b;
};

describe('ErrorBoundary', () => {
  it('renders the page while nothing has failed', () => {
    expect(renderToString(<>{new ErrorBoundary({ children: 'the page' }).render()}</>)).toBe('the page');
  });

  it('shows a message and a Reload button instead of a blank screen', () => {
    const html = renderToString(<>{caught(new TypeError("Cannot read properties of undefined (reading 'map')")).render()}</>);
    expect(html).toContain('Something went wrong');
    expect(html).toContain('Reload');
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('reading');
  });

  it('says a new version is out when a code chunk from before a deploy is gone', () => {
    const html = renderToString(
      <>{caught(new TypeError('Failed to fetch dynamically imported module: https://realtyva.ai/assets/RoleShell-abc123.js')).render()}</>,
    );
    expect(html).toContain('A new version of RealtyVA is out');
  });

  it('tries the page again when the user moves to another one', () => {
    const b = caught(new Error('boom'), { resetKey: 'leads' });
    b.setState = vi.fn();
    b.componentDidUpdate({ children: 'page', resetKey: 'leads' });
    expect(b.setState).not.toHaveBeenCalled();
    (b as { props: ErrorBoundary['props'] }).props = { children: 'page', resetKey: 'dashboard' };
    b.componentDidUpdate({ children: 'page', resetKey: 'leads' });
    expect(b.setState).toHaveBeenCalledWith({ error: null });
  });
});

describe('isStaleChunkError', () => {
  it("knows each browser's words for a missing chunk", () => {
    expect(isStaleChunkError(new TypeError('Failed to fetch dynamically imported module: https://x/a.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('Importing a module script failed.'))).toBe(true);
    expect(isStaleChunkError(new Error('error loading dynamically imported module: https://x/a.js'))).toBe(true);
    expect(isStaleChunkError(new TypeError('x is not a function'))).toBe(false);
  });
});
