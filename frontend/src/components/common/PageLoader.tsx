import React, { useState } from 'react';

/*
 * The app's loader: the roof and four-pane window of the RealtyVA mark, the panes lighting up one
 * after another like lights coming on in a house. One loader for every page:
 *
 *   <PageLoader fullScreen />           the app starting: signing in, downloading the app
 *   <PageLoader label="Loading …" />    a page's first load, in the page's content area
 *   <PageLoader size="sm" label="…" />  a list or panel inside a page
 *
 * Small spinners stay where they are: inside buttons, on a refresh icon, in one card's corner.
 *
 * It fades in only after a moment (0.2 s), so a page that loads quickly shows no flash. Its CSS is in
 * index.html, along with a copy of the full-screen loader that shows before any script has loaded;
 * the full-screen loader here takes over from that copy without fading in a second time.
 */

/** The roof, as in the logo: one stroke over the window. */
const ROOF = 'M7 33 32 10 57 33';
/** The window's panes in the order they light up: top left, top right, bottom right, bottom left. */
const PANES: readonly (readonly [number, number])[] = [
  [21.25, 33.5],
  [33.25, 33.5],
  [33.25, 45.5],
  [21.25, 45.5],
];

/** The mark alone. index.html holds the same markup (a test keeps the two equal). */
export const LoaderMark: React.FC = () => (
  <span className="rv-loader-mark" aria-hidden="true">
    <svg viewBox="0 0 64 64" focusable="false">
      <path className="rv-loader-roof" d={ROOF} />
      {PANES.map(([x, y], i) => (
        <rect key={i} className={`rv-loader-pane rv-${i + 1}`} x={x} y={y} width="9.5" height="9.5" rx="2" />
      ))}
    </svg>
  </span>
);

/** index.html's copy fades in this long after the page starts loading. */
export const BOOT_FADE_MS = 250;
/** Within this long of the page loading, the full-screen loader is the app starting up. */
const STARTUP_MS = 10_000;

/**
 * For the full-screen loader: how long to wait before fading in. While the app starts, it keeps
 * index.html's timing, so a copy already on screen stays on screen (0: no fade at all) and one not
 * shown yet appears when it would have. Later (a part of the app downloading) it waits as any loader.
 */
export function screenDelayMs(sincePageLoad: number): number | null {
  if (sincePageLoad >= STARTUP_MS) return null;
  return Math.max(0, BOOT_FADE_MS - sincePageLoad);
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : STARTUP_MS);

export interface PageLoaderProps {
  /** What is loading, shown under the mark ("Loading appointments"). Read out by screen readers. */
  label?: string;
  /** `sm` for a list or panel inside a page. */
  size?: 'md' | 'sm';
  /** Covers the whole window, while the app starts or a part of it downloads. */
  fullScreen?: boolean;
  className?: string;
}

export const PageLoader: React.FC<PageLoaderProps> = ({ label, size = 'md', fullScreen = false, className = '' }) => {
  const [delay] = useState(() => (fullScreen ? screenDelayMs(now()) : null));
  const variant = fullScreen ? 'screen' : size === 'sm' ? 'sm' : 'page';
  const classes = ['rv-loader', `rv-loader--${variant}`, delay === 0 ? 'rv-loader--now' : '', className].filter(Boolean).join(' ');
  const style = delay ? ({ '--rv-delay': `${delay}ms` } as React.CSSProperties) : undefined;
  return (
    <div role="status" className={classes} style={style}>
      <LoaderMark />
      {fullScreen ? (
        <>
          <p className="rv-loader-word" aria-hidden="true">
            Realty<span>VA</span>
          </p>
          <span className="rv-loader-bar" aria-hidden="true">
            <span />
          </span>
          {/* Only after a few seconds: a slow connection gets a word, a fast one never sees it. */}
          <p className="rv-loader-label rv-loader-later" aria-hidden="true">
            Just a moment…
          </p>
          <span className="rv-loader-sr">{label ?? 'Loading RealtyVA'}</span>
        </>
      ) : label ? (
        <p className="rv-loader-label">{label}</p>
      ) : (
        <span className="rv-loader-sr">Loading</span>
      )}
    </div>
  );
};
