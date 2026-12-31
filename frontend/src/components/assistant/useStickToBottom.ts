import { useCallback, useLayoutEffect, useRef } from 'react';

/** Closer to the end than this counts as "at the bottom". */
const NEAR_PX = 80;

/**
 * Keeps a chat scrolled to its newest words, but only while the reader is already at the bottom:
 * someone who scrolled up to read (or to rate an older answer) is left where they are while the
 * reply is written. A question just asked, or another chat opened, always comes into view.
 *
 * `turn` changes when that happens (the chat's id and how many questions it holds); `content` is
 * whatever grows (the messages).
 */
export function useStickToBottom<T extends HTMLElement>(turn: string, content: unknown, active = true) {
  const box = useRef<T>(null);
  const stick = useRef(true);
  const lastTurn = useRef<string | null>(null);

  const onScroll = useCallback(() => {
    const el = box.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_PX;
  }, []);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !active) return;
    if (turn !== lastTurn.current) {
      lastTurn.current = turn;
      stick.current = true;
    }
    if (stick.current) el.scrollTop = el.scrollHeight;
  }, [turn, content, active]);

  return { box, onScroll };
}

/** What useStickToBottom takes as `turn`: the chat and the number of questions asked in it. */
export const turnKey = (threadId: string | null, messages: readonly { role: string }[]): string =>
  `${threadId ?? 'new'}:${messages.filter((m) => m.role === 'user').length}`;
