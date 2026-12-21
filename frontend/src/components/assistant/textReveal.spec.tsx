import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { closeOpenBold, RichText } from './RichText';
import { CATCH_UP_SEC, MIN_CHARS_PER_SEC, nextWord, revealFrame } from './textReveal';

/** Runs frames of `frameMs` over text arriving as [atMs, text] pairs; returns what was on screen at each frame. */
function simulate(arrivals: [number, string][], frameMs = 16, untilMs = 10_000) {
  let queue = '';
  let budget = 0;
  let shown = '';
  let next = 0;
  const frames: { at: number; shown: string; queued: number }[] = [];
  const lastArrival = arrivals[arrivals.length - 1][0];
  for (let at = 0; at <= untilMs; at += frameMs) {
    while (next < arrivals.length && arrivals[next][0] <= at) queue += arrivals[next++][1];
    const finishing = at > lastArrival;
    const frame = revealFrame(queue, budget, frameMs, finishing);
    shown += frame.show;
    queue = frame.queue;
    budget = queue ? frame.budget : 0;
    frames.push({ at, shown, queued: queue.length });
    if (finishing && !queue) break;
  }
  return frames;
}

const ANSWER =
  'Call now. An hour is already late, since response speed is the biggest factor in winning a web lead. ' +
  'If they answer, ask about their timeline and budget, and book a showing. If not, leave a brief voicemail ' +
  "saying you saw they're interested in the home, then send a text right away. **If they don't reply**, follow up " +
  'tomorrow morning and again in three days, and set reminders so nothing slips. Maria Lopez [L1] is the newest one.';

describe('nextWord', () => {
  it('takes a whole word with the spaces after it', () => {
    expect(nextWord('Call now', true)).toBe('Call ');
    expect(nextWord('\n\n- next item', false)).toBe('\n\n- ');
  });

  it('waits for the rest of a word that may still be coming, unless the reply is complete', () => {
    expect(nextWord('inter', false)).toBeNull();
    expect(nextWord('inter', true)).toBe('inter');
    expect(nextWord('done. ', false)).toBe('done. ');
  });

  it('passes line breaks through', () => {
    expect(nextWord('\n\n', false)).toBe('\n\n');
    expect(nextWord('', true)).toBeNull();
  });
});

describe('revealFrame', () => {
  it('never shows half a word, half a **bold** or half a ref', () => {
    const arrivals: [number, string][] = [];
    // The API's own chunking: pieces of a few characters that cut through words.
    for (let i = 0, at = 1000; i < ANSWER.length; i += 7, at += 25) arrivals.push([at, ANSWER.slice(i, i + 7)]);
    const frames = simulate(arrivals);
    for (const { shown, at } of frames) {
      if (at > arrivals[arrivals.length - 1][0]) break;
      // Everything shown ends where the answer has a space or line break next.
      if (shown) expect(/\s/.test(ANSWER[shown.length] ?? ' ') || /\s$/.test(shown)).toBe(true);
    }
    expect(frames[frames.length - 1].shown).toBe(ANSWER);
  });

  it('spreads a reply that arrives in one burst over time, instead of showing it at once', () => {
    const frames = simulate([[0, ANSWER]]);
    const firstWords = frames.find((f) => f.shown)!;
    expect(firstWords.at).toBeLessThan(50);
    // Not all in the first frames: the old behaviour showed all 520 characters at once.
    expect(frames.find((f) => f.at >= 200)!.shown.length).toBeLessThan(ANSWER.length * 0.7);
    // And not slowly either: the whole reply is out in well under a second and a half.
    expect(frames[frames.length - 1].at).toBeLessThan(1500);
    expect(frames[frames.length - 1].shown).toBe(ANSWER);
  });

  it('keeps up with a fast stream: never far behind what has arrived', () => {
    // 300 characters a second in 15-character pieces, the pace measured from the API (2026-12-18).
    const text = ANSWER.repeat(3);
    const arrivals: [number, string][] = [];
    for (let i = 0, at = 0; i < text.length; i += 15, at += 50) arrivals.push([at, text.slice(i, i + 15)]);
    const frames = simulate(arrivals);
    const lagLimit = 300 * CATCH_UP_SEC * 1.6;
    for (const f of frames) expect(f.queued).toBeLessThan(lagLimit);
    const end = arrivals[arrivals.length - 1][0];
    expect(frames[frames.length - 1].at - end).toBeLessThan(700);
    expect(frames[frames.length - 1].shown).toBe(text);
  });

  it('types a slow trickle at least at the minimum pace, word by word', () => {
    const frames = simulate([[0, 'One two three four five six seven eight nine ten. ']]);
    const counts = new Set(frames.map((f) => f.shown.split(/\s+/).filter(Boolean).length));
    // Words appear one or two at a time, not all ten together.
    expect(counts.size).toBeGreaterThan(5);
    expect(frames[frames.length - 1].at).toBeLessThanOrEqual(Math.ceil((51 / MIN_CHARS_PER_SEC) * 1000) + 32);
  });

  it('a frame that took long (a busy tab) does not dump the whole queue', () => {
    const frame = revealFrame(ANSWER, 0, 5000, false);
    expect(frame.show.length).toBeLessThan(ANSWER.length);
  });

  it('shows a long word or link instead of getting stuck on it', () => {
    const link = 'https://realtyva.ai/leads?lead=5f1c2a00-7d3b-4c11-9a2e-000000000001 ';
    const frames = simulate([[0, link]]);
    expect(frames[frames.length - 1].shown).toBe(link);
    expect(frames[frames.length - 1].at).toBeLessThan(600);
  });
});

describe('a reply being written', () => {
  it('shows **bold** as bold while its closing stars are still coming', () => {
    expect(closeOpenBold('Call **Maria')).toBe('Call **Maria**');
    expect(closeOpenBold('Call **')).toBe('Call ');
    expect(closeOpenBold('Call **Maria** now')).toBe('Call **Maria** now');
    expect(renderToString(<RichText text={closeOpenBold('Call **Maria')} />)).toContain('<strong');
  });

  it('puts the caret after the last word, in a paragraph or in the last list item', () => {
    const para = renderToString(<RichText text={'First line\nsecond line'} caret />);
    expect(para.match(/aria-hidden="true" class="ml-0.5 inline-block/g)?.length).toBe(1);
    expect(para.indexOf('second line')).toBeLessThan(para.indexOf('ml-0.5 inline-block'));
    const list = renderToString(<RichText text={'Hot leads:\n- Maria\n- David'} caret />);
    expect(list.indexOf('David')).toBeLessThan(list.indexOf('ml-0.5 inline-block'));
    expect(renderToString(<RichText text="Done." />)).not.toContain('ml-0.5 inline-block');
  });
});
