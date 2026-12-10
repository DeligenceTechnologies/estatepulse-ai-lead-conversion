import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react';
import { Check, MessageSquareText, PhoneCall, StickyNote } from 'lucide-react';
import { EASE_OUT } from './motion';

/**
 * Lead memory, shown as one example lead's file filling in from each place a
 * fact can come from (telnyx/lead-memory.service.ts for calls and texts, team
 * notes), then the next call skipping what is already known.
 */

type Source = 'call' | 'text' | 'note';
const SOURCE: Record<Source, { label: string; Icon: React.FC }> = {
  call: { label: 'AI call', Icon: PhoneCall },
  text: { label: 'Text', Icon: MessageSquareText },
  note: { label: 'Team note', Icon: StickyNote },
};

const FACTS: Array<{ k: string; v: string; from: Source }> = [
  { k: 'Budget', v: '$450K – $520K', from: 'call' },
  { k: 'Area', v: 'Round Rock', from: 'call' },
  { k: 'Timeline', v: 'Within 3 months', from: 'call' },
  { k: 'Best time', v: 'Calls after 6 PM', from: 'text' },
  { k: 'Must have', v: 'A downstairs bedroom for a parent', from: 'note' },
];

/** Time between facts landing; slow enough to read each one, about 3 seconds in all. */
const STEP_MS = 520;

export const LeadFile: React.FC = () => {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { once: true, margin: '0px 0px -80px 0px' });
  const total = FACTS.length + 1; // facts, then the "next call" line
  const [shown, setShown] = useState(reduce ? total : 0);

  useEffect(() => {
    if (!inView || reduce) return;
    const t = setInterval(() => setShown((n) => (n >= total ? n : n + 1)), STEP_MS);
    return () => clearInterval(t);
  }, [inView, reduce, total]);

  const known = FACTS.slice(0, 3).map((f) => f.k.toLowerCase());

  return (
    <div ref={ref} className="lp-file">
      <div className="lp-file-head">
        <span className="lp-file-avatar">MC</span>
        <div>
          <strong>Maya Chen</strong>
          <span>Example lead · 2 calls · 3 texts</span>
        </div>
        <span className="lp-file-tag">Lead file</span>
      </div>

      <ul className="lp-file-rows">
        {FACTS.map((f, i) => {
          const S = SOURCE[f.from];
          return (
            <li key={f.k} className={i < shown ? 'is-in' : ''}>
              <span className="k">{f.k}</span>
              <span className="v">{f.v}</span>
              <span className={`lp-file-src src-${f.from}`}>
                <S.Icon />
                {S.label}
              </span>
            </li>
          );
        })}
      </ul>

      <AnimatePresence>
        {shown >= total && (
          <motion.div
            className="lp-file-next"
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: EASE_OUT }}
          >
            <span className="lp-eyebrow">Next AI call</span>
            <div className="lp-file-skip">
              {known.map((k) => (
                <span key={k} className="done">
                  <Check />
                  {k}
                </span>
              ))}
              <span className="ask">asks about financing</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
