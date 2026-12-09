import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react';
import { BookOpen, Check, MessageSquareText, PhoneCall, StickyNote, UserRound } from 'lucide-react';
import { Reveal } from './Reveal';

/**
 * Memory, shown as one example lead's file filling in from each place a fact
 * can come from, then the next call skipping what is already known.
 *
 * Every layer exists today:
 *   lead memory      telnyx/lead-memory.service.ts (calls and texts)
 *   team notes       notes the AI reads before calling or texting a lead
 *   office knowledge assistant/office-knowledge.ts (voice, text and Ask RealtyVA)
 *   your memory      assistant/my-memory.ts (private to each user, set by asking)
 */

const KEEPS = [
  { title: 'What each lead tells it', body: 'On a call or by text, every answer is saved to the lead.', Icon: MessageSquareText },
  { title: 'What your team writes down', body: 'Notes on a lead are read before the next call or text.', Icon: StickyNote },
  { title: 'How your office works', body: 'Areas, fees and policies, answered the same way everywhere.', Icon: BookOpen },
  { title: 'How you like to work', body: 'Say “remember…” to Ask RealtyVA. Only you see it.', Icon: UserRound },
];

type Source = 'call' | 'text' | 'note';
const SOURCE: Record<Source, { label: string; Icon: React.FC }> = {
  call: { label: 'AI call', Icon: PhoneCall },
  text: { label: 'Text', Icon: MessageSquareText },
  note: { label: 'Team note', Icon: StickyNote },
};

const FACTS: Array<{ k: string; v: string; from: Source }> = [
  { k: 'Budget', v: '$450K – $520K', from: 'call' },
  { k: 'Area', v: 'Whitefield', from: 'call' },
  { k: 'Timeline', v: 'Within 3 months', from: 'call' },
  { k: 'Best time', v: 'Calls after 6 pm', from: 'text' },
  { k: 'Must have', v: 'Ground floor, for a parent', from: 'note' },
];

/** Time between facts landing; slow enough to read each one, about 3 seconds in all. */
const STEP_MS = 520;

const LeadFile: React.FC = () => {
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
        <span className="lp-file-avatar">NV</span>
        <div>
          <strong>Neha Verma</strong>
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
            transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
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

export const MemorySection: React.FC = () => (
  <section className="lp-section lp-mem" id="memory" aria-label="Memory">
    <div className="lp-wrap lp-split">
      <Reveal>
        <div className="lp-sec-head" style={{ marginBottom: 0 }}>
          <span className="lp-eyebrow">Memory</span>
          <h2 className="lp-h2">It already knows. So it doesn’t ask again.</h2>
          <p className="lp-lede">
            Every call, text and note adds to the lead’s file. The next conversation picks up where the last one
            stopped, instead of starting from “what’s your budget?”.
          </p>
        </div>
        <ul className="lp-keeps">
          {KEEPS.map(({ title, body, Icon }) => (
            <li key={title}>
              <Icon />
              <div>
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
            </li>
          ))}
        </ul>
      </Reveal>
      <Reveal delay={0.05}>
        <LeadFile />
      </Reveal>
    </div>
  </section>
);
