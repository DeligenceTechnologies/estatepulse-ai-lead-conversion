import { useEffect, useRef } from 'react';
import { useInView } from 'motion/react';
import { useTheme } from '../../../lib/theme';

/** The home page's two colour sets; tokens live in landing.css under `.lp[data-look]`. */
export type LandingLook = 'midnight' | 'beige';

/** Page background per look, mirrored onto <body> so overscroll matches. */
const PAGE_BG: Record<LandingLook, string> = { midnight: '#07080b', beige: '#f1f0eb' };

/**
 * The home page look is the app theme under another name: beige is light,
 * midnight is dark. Flipping it here flips sign-in and the app too, and
 * Settings → Appearance flips it back, all through one saved setting.
 */
export function useLandingLook() {
  const [theme, toggle] = useTheme();
  const look: LandingLook = theme === 'light' ? 'beige' : 'midnight';

  useEffect(() => {
    const body = document.body.style;
    const previous = body.backgroundColor;
    body.backgroundColor = PAGE_BG[look];
    return () => {
      body.backgroundColor = previous;
    };
  }, [look]);

  return { look, toggle };
}

/**
 * Ref + class name that pauses a section's CSS animations while it is off
 * screen, so loops (orb, waveform, marquee) cost nothing when not visible.
 */
export function usePauseOffscreen<T extends Element>() {
  const ref = useRef<T>(null);
  const inView = useInView(ref, { margin: '120px 0px' });
  return { ref, pausedClass: inView ? '' : 'lp-paused' };
}
