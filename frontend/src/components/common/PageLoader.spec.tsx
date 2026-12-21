import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BOOT_FADE_MS, LoaderMark, PageLoader, screenDelayMs } from './PageLoader';

const indexHtml = readFileSync(fileURLToPath(new URL('../../../index.html', import.meta.url)), 'utf8');
const css = indexHtml.slice(indexHtml.indexOf('<style>'), indexHtml.indexOf('</style>'));
const root = indexHtml.slice(indexHtml.indexOf('<div id="root">'), indexHtml.indexOf('<noscript>'));

describe('the copy in index.html', () => {
  it('draws the same mark as the component, so nothing jumps when the app takes over', () => {
    expect(root).toContain(renderToString(<LoaderMark />));
  });

  it('is the full-screen loader, announced to screen readers', () => {
    expect(root).toContain('<div role="status" class="rv-loader rv-loader--screen">');
    expect(root).toContain('<span class="rv-loader-sr">Loading RealtyVA</span>');
    expect(root).toContain('rv-loader-bar');
  });

  it('has a style for every class the component uses', () => {
    const used = new Set<string>();
    for (const html of [
      renderToString(<PageLoader fullScreen />),
      renderToString(<PageLoader label="Loading leads" />),
      renderToString(<PageLoader size="sm" label="Loading calls" />),
      renderToString(<PageLoader />),
    ]) {
      for (const [, list] of html.matchAll(/class="([^"]+)"/g)) for (const c of list.split(/\s+/)) if (c.startsWith('rv-')) used.add(c);
    }
    used.add('rv-loader--now');
    for (const c of used) expect(css, c).toContain(`.${c}`);
  });

  it('stops moving for people who ask for reduced motion', () => {
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });
});

describe('PageLoader', () => {
  it("says what is loading under the mark, and screen readers hear it", () => {
    const html = renderToString(<PageLoader label="Loading appointments" />);
    expect(html).toContain('role="status"');
    expect(html).toContain('rv-loader--page');
    expect(html).toContain('<p class="rv-loader-label">Loading appointments</p>');
  });

  it('has a smaller size for a list or panel, and a hidden "Loading" when there is no label', () => {
    expect(renderToString(<PageLoader size="sm" label="Loading calls" />)).toContain('rv-loader--sm');
    expect(renderToString(<PageLoader />)).toContain('<span class="rv-loader-sr">Loading</span>');
  });

  it('full screen: the progress bar, and a word only on a slow load', () => {
    const html = renderToString(<PageLoader fullScreen />);
    expect(html).toContain('rv-loader--screen');
    expect(html).toContain('rv-loader-bar');
    expect(html).toContain('rv-loader-later');
  });
});

describe('when the full-screen loader fades in', () => {
  it("keeps index.html's timing while the app starts, so the copy on screen does not blink", () => {
    expect(screenDelayMs(0)).toBe(BOOT_FADE_MS);
    expect(screenDelayMs(100)).toBe(BOOT_FADE_MS - 100);
    // Already showing: no second fade.
    expect(screenDelayMs(BOOT_FADE_MS)).toBe(0);
    expect(screenDelayMs(4000)).toBe(0);
  });

  it('later, a part of the app downloading waits like any loader, so a quick one shows nothing', () => {
    expect(screenDelayMs(60_000)).toBeNull();
  });
});
