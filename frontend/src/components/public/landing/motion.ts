import { useEffect, useRef, useState } from 'react';
import { useInView, useReducedMotion } from 'motion/react';

/**
 * The home page's one easing curve (expo out): quick to start, long soft
 * landing. CSS uses the same curve as `--ease` in landing.css.
 */
export const EASE_OUT = [0.16, 1, 0.3, 1] as const;

/**
 * Plays a scripted scene one step at a time while it is on screen.
 *
 * `delays[i]` is how long to wait before step i + 1 appears, so a scene with
 * five delays goes 0 → 5. After the last step it holds for `hold` ms and starts
 * again. It restarts from 0 each time it comes back into view, and with reduced
 * motion it shows the finished scene and never moves.
 */
export function useSceneSteps(delays: readonly number[], hold = 4000) {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.35 });
  const last = delays.length;
  const [step, setStep] = useState(reduce ? last : 0);
  const [cycle, setCycle] = useState(0);

  useEffect(() => {
    if (reduce) {
      setStep(last);
      return;
    }
    if (!inView) return;
    setStep(0);
    const timers: number[] = [];
    let t = 0;
    delays.forEach((d, i) => {
      t += d;
      timers.push(window.setTimeout(() => setStep(i + 1), t));
    });
    timers.push(window.setTimeout(() => setCycle((c) => c + 1), t + hold));
    return () => timers.forEach(clearTimeout);
    // `delays` is a module constant in every caller, so it is left out.
  }, [inView, reduce, cycle, last, hold]);

  return { ref, step, cycle, reduce: !!reduce };
}

/**
 * Counts from where it is to `to` over `ms` (eased), e.g. a score adding up
 * reason by reason. Drops back to 0 when `run` turns false; with reduced motion
 * it shows `to` at once.
 */
export function useCountUp(to: number, run: boolean, ms = 900) {
  const reduce = useReducedMotion();
  const [value, setValue] = useState(reduce ? to : 0);
  const current = useRef(value);

  useEffect(() => {
    const target = run ? to : 0;
    if (reduce) {
      current.current = to;
      setValue(to);
      return;
    }
    const from = current.current;
    if (from === target) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      const v = Math.round(from + (target - from) * (1 - Math.pow(1 - p, 3)));
      current.current = v;
      setValue(v);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [to, run, ms, reduce]);

  return value;
}
