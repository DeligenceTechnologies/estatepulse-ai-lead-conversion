import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react';
import { CalendarCheck, Check } from 'lucide-react';

type Field = 'area' | 'budget' | 'beds' | 'financing' | 'timeline' | 'score';
interface Line {
  who: 'ai' | 'lead';
  text: string;
  fills?: [Field, string];
}

/**
 * A scripted example call, labelled as an example on the page; no real lead or
 * business. The questions are the built-in ones (area, budget, bedrooms,
 * financing, timeline), the AI says it is an AI in its first line, and the
 * meeting is booked with the Calendly host, who then becomes the lead's agent.
 */
const SCRIPT: Line[] = [
  { who: 'ai', text: 'Hi Ryan, I’m an AI assistant calling from Oakline Realty about your home search. Is now a good time?' },
  { who: 'lead', text: 'Sure, go ahead.' },
  { who: 'ai', text: 'Which part of Austin are you looking in?' },
  { who: 'lead', text: 'North Austin, near the Domain if we can.', fills: ['area', 'North Austin'] },
  { who: 'ai', text: 'And what price range are you working with?' },
  { who: 'lead', text: 'Around six to seven hundred thousand.', fills: ['budget', '$600–700K'] },
  { who: 'ai', text: 'How many bedrooms do you need?' },
  { who: 'lead', text: 'Four. We have two kids.', fills: ['beds', '4 bedrooms'] },
  { who: 'ai', text: 'Have you spoken to a lender yet?' },
  { who: 'lead', text: 'Yes, we’re pre-approved.', fills: ['financing', 'Pre-approved'] },
  { who: 'ai', text: 'When would you like to move?' },
  { who: 'lead', text: 'In the next two or three months.', fills: ['timeline', '2–3 months'] },
  { who: 'ai', text: 'Emily on our team is free Tuesday at 10:30 for a buyer consultation. Want me to book it?' },
  { who: 'lead', text: 'Tuesday works.', fills: ['score', '85 · Hot'] },
];

const FIELDS: Array<[Field, string]> = [
  ['area', 'Area'],
  ['budget', 'Budget'],
  ['beds', 'Bedrooms'],
  ['financing', 'Financing'],
  ['timeline', 'Timeline'],
  ['score', 'Score'],
];

const TYPING_MS = 600;
const AI_READ_MS = 1150;
const LEAD_READ_MS = 800;
const LOOP_PAUSE_MS = 4500;

export const CallDemo: React.FC = () => {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.35 });
  const [shown, setShown] = useState(reduce ? SCRIPT.length : 0);
  const [typing, setTyping] = useState(false);
  const [run, setRun] = useState(0);

  // Plays the script while the phone is on screen; resets when it leaves.
  useEffect(() => {
    if (reduce) return;
    if (!inView) {
      setShown(0);
      setTyping(false);
      return;
    }
    const timers: number[] = [];
    let t = 300;
    SCRIPT.forEach((line, i) => {
      if (line.who === 'ai') {
        timers.push(window.setTimeout(() => setTyping(true), t));
        t += TYPING_MS;
      }
      timers.push(
        window.setTimeout(() => {
          setTyping(false);
          setShown(i + 1);
        }, t),
      );
      t += line.who === 'ai' ? AI_READ_MS : LEAD_READ_MS;
    });
    timers.push(
      window.setTimeout(() => {
        setShown(0);
        setRun((r) => r + 1);
      }, t + LOOP_PAUSE_MS),
    );
    return () => timers.forEach(clearTimeout);
  }, [inView, reduce, run]);

  const visible = SCRIPT.slice(0, shown);
  const filled = new Map(visible.filter((l) => l.fills).map((l) => l.fills!));
  const done = shown === SCRIPT.length;

  return (
    <div ref={ref} className="lp-phone">
      <div className="lp-phone-top">
        <div className="lp-row">
          <span className="lp-av">RM</span>
          <div>
            <div className="lp-phone-name">Ryan Mitchell</div>
            <div className="lp-phone-sub">AI call · example</div>
          </div>
        </div>
        <span className="lp-live">LIVE</span>
      </div>

      <div className="lp-msgs" aria-live="off">
        {(reduce ? visible.slice(-4) : visible).map((line, i) => (
          <motion.div
            key={`${run}-${i}`}
            className={`lp-msg ${line.who}`}
            initial={reduce ? false : { opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', stiffness: 380, damping: 28 }}
          >
            <span className="who">{line.who === 'ai' ? 'AI assistant' : 'Ryan'}</span>
            {line.text}
          </motion.div>
        ))}
        {typing && (
          <div className="lp-typing" aria-hidden>
            <i />
            <i />
            <i />
          </div>
        )}
      </div>

      <div className="lp-record">
        {FIELDS.map(([key, label]) => (
          <div key={key} className={`lp-field ${filled.has(key) ? 'is-filled' : ''}`}>
            <div className="fk">{label}</div>
            <div className="fv">{filled.get(key) ?? ''}</div>
          </div>
        ))}
      </div>

      <AnimatePresence>
        {done && (
          <motion.div
            className="lp-assigned"
            initial={reduce ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.3 }}
          >
            <CalendarCheck />
            <span>
              <b>Booked · Tue 10:30 AM</b> with Emily Carter, now Ryan’s agent
            </span>
            <Check style={{ marginLeft: 'auto' }} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
