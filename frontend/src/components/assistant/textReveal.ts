import { useEffect, useMemo, useRef } from 'react';

/*
 * Shows a reply as it is written, a few words at a time, the way Claude and ChatGPT do.
 *
 * The server already streams the reply, but the words arrive in bursts: nothing while the model
 * thinks or looks things up, then several lines within a second. Shown the moment they arrive, a
 * short answer lands as one block. Here the words wait in a queue and come out at a steady pace:
 * at least MIN_CHARS_PER_SEC, faster when more is waiting, so the text is never more than about
 * CATCH_UP_SEC behind what has arrived. Whole words only, so half a word, half a **bold** or half
 * a [L1] ref never shows.
 */

/** The slowest pace, about 25 words a second: reads as typing without holding anyone up. */
export const MIN_CHARS_PER_SEC = 150;
/** While the reply is still arriving, the queue empties within about this long. */
export const CATCH_UP_SEC = 0.5;
/** Once all of it has arrived, the rest comes out faster. */
export const FINISH_SEC = 0.25;
/** And after this long whatever is left shows at once. */
export const FINISH_MAX_MS = 1500;
/** A frame that took longer (a busy tab) counts as this long, so it does not dump the queue. */
const MAX_FRAME_MS = 100;

/**
 * The next whole word in `queue`, with the spaces and line breaks around it. Null when it runs to
 * the end of the queue and more of it may still be coming (`complete` says nothing more will).
 */
export function nextWord(queue: string, complete: boolean): string | null {
  if (!queue) return null;
  const match = /^\s*\S+\s*/.exec(queue);
  if (!match) return queue; // only spaces and line breaks
  const word = match[0];
  if (word.length === queue.length && !/\s$/.test(word) && !complete) return null;
  return word;
}

export interface RevealFrame {
  /** Text to add to the reply now. */
  show: string;
  /** What is still waiting. */
  queue: string;
  /** Characters this pace still owes (or is owed, when negative): carried to the next frame. */
  budget: number;
  /** The next word is not complete yet: nothing to do until more text arrives. */
  blocked: boolean;
}

/** One animation frame: which words to show now, given how much is waiting and how long the frame was. */
export function revealFrame(queue: string, budget: number, dtMs: number, finishing: boolean): RevealFrame {
  const perSec = Math.max(MIN_CHARS_PER_SEC, queue.length / (finishing ? FINISH_SEC : CATCH_UP_SEC));
  const add = (perSec * Math.min(Math.max(dtMs, 0), MAX_FRAME_MS)) / 1000;
  // A word is shown once any budget is left and its length is paid after, so a long word or link
  // never gets stuck; the cap keeps a wait for the next word from saving up into a burst.
  let left = Math.min(budget + add, Math.max(add * 2, 8));
  let taken = 0;
  let blocked = false;
  while (taken < queue.length && left > 0) {
    const word = nextWord(queue.slice(taken), finishing);
    if (word === null) {
      blocked = true;
      break;
    }
    taken += word.length;
    left -= word.length;
  }
  return { show: queue.slice(0, taken), queue: queue.slice(taken), budget: left, blocked };
}

const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const hidden = () => typeof document !== 'undefined' && document.hidden;

export interface TextReveal {
  /** Text that just arrived from the stream. */
  push: (text: string) => void;
  /** Shows everything waiting at once: before a card or tool step, so they keep their order, and on Stop. */
  flush: () => void;
  /** All of the reply has arrived: resolves once the rest has been shown (FINISH_MAX_MS at most). */
  finish: () => Promise<void>;
  /** Drops what is waiting: the chat it belonged to was closed. */
  reset: () => void;
}

/**
 * Paces the streamed reply into `append`. Shows text at once when the user asked for reduced
 * motion, and when the tab is in the background (where animation frames stop).
 */
export function useTextReveal(append: (text: string) => void): TextReveal {
  const appendRef = useRef(append);
  useEffect(() => {
    appendRef.current = append;
  }, [append]);
  const state = useRef({ queue: '', budget: 0, finishing: false, frame: null as number | null, last: 0 });
  const settle = useRef<{ resolve: () => void; timer: ReturnType<typeof setTimeout> } | null>(null);

  const reveal = useMemo<TextReveal>(() => {
    const s = state.current;
    const stop = () => {
      if (s.frame !== null) cancelAnimationFrame(s.frame);
      s.frame = null;
      s.last = 0;
    };
    const settled = () => {
      s.finishing = false;
      s.budget = 0;
      const waiting = settle.current;
      settle.current = null;
      if (waiting) {
        clearTimeout(waiting.timer);
        waiting.resolve();
      }
    };
    const flush = () => {
      stop();
      const rest = s.queue;
      s.queue = '';
      if (rest) appendRef.current(rest);
      settled();
    };
    const tick = (now: number) => {
      s.frame = null;
      const frame = revealFrame(s.queue, s.budget, s.last ? now - s.last : 16, s.finishing);
      s.last = now;
      s.queue = frame.queue;
      s.budget = frame.budget;
      if (frame.show) appendRef.current(frame.show);
      if (!s.queue) {
        s.last = 0;
        if (s.finishing) settled();
        else s.budget = 0;
        return;
      }
      // Waiting for the rest of a word: the next push starts the frames again.
      if (frame.blocked) {
        s.last = 0;
        return;
      }
      s.frame = requestAnimationFrame(tick);
    };
    const run = () => {
      if (s.frame === null && s.queue) s.frame = requestAnimationFrame(tick);
    };
    return {
      push: (text) => {
        if (!text) return;
        s.queue += text;
        if (reducedMotion() || hidden() || typeof requestAnimationFrame !== 'function') flush();
        else run();
      },
      flush,
      finish: () => {
        if (!s.queue) {
          settled();
          return Promise.resolve();
        }
        s.finishing = true;
        return new Promise<void>((resolve) => {
          settle.current?.resolve();
          if (settle.current) clearTimeout(settle.current.timer);
          settle.current = { resolve, timer: setTimeout(flush, FINISH_MAX_MS) };
          // A word that was waiting for its last letters can go now.
          stop();
          run();
        });
      },
      reset: () => {
        stop();
        s.queue = '';
        settled();
      },
    };
  }, []);

  // A tab sent to the background stops animation frames: show what has arrived.
  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) reveal.flush();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      reveal.reset();
    };
  }, [reveal]);

  return reveal;
}
