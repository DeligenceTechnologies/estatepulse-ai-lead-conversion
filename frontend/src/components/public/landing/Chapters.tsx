import React, { useEffect, useRef, useState } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'motion/react';
import { Check } from 'lucide-react';
import { CallDemo } from './CallDemo';
import { TryTheCall } from './DemoCallModal';
import { PAINS } from './Problem';
import { BookScene, CaptureScene, ScoreScene, TextScene, VoiceNote } from './ProductScenes';
import { Reveal } from './Reveal';
import { StepHead } from './StepHead';

/**
 * Steps 1 and 2 of "How it works", in detail. Step 1 is getting the leads in;
 * step 2 is what happens to each one, chapter by chapter, from the first call
 * to a booked meeting, with a sticky bar that shows where the reader is. Every
 * claim here is checked against the code (see the comment in LandingPage.tsx);
 * the scenes are labelled examples.
 */
type Chapter = {
  id: string;
  label: string;
  title: string;
  body: string;
  points: string[];
  Scene: React.FC;
  /** Shown under the points, e.g. the call chapter's "Get a call now". */
  Cta?: React.FC;
};

/** Step 1's points (the sources are the ones in integrations.ts that bring leads in). */
const CAPTURE_POINTS = [
  'Google Forms, Tally, Jotform, Google Sheets, Airtable, HubSpot and webhooks',
  'Duplicates flagged with the differences side by side. Merge, dismiss or undo',
  'Leads you add by hand wait for a consent check before any outreach',
];

const FOLLOW_UP: Chapter[] = [
  {
    id: 'call',
    label: 'Call & qualify',
    title: 'A first call that asks the right things.',
    body: 'The AI says it’s an AI, asks your questions and fills in the lead while they talk. When the call ends you have the answers, a summary and the recording.',
    points: [
      'Area, budget, timeline, bedrooms, financing and motivation, or your own questions',
      'A recording notice plays before recording starts',
      'Answering machines and voicemail handled the way you set',
    ],
    Cta: TryTheCall,
    Scene: () => (
      <>
        <CallDemo />
        <VoiceNote />
      </>
    ),
  },
  {
    id: 'text',
    label: 'Text',
    title: 'Texts answered, with your agents in control.',
    body: 'Leads can text back at any time and the AI replies, using what it already knows about them and your office. The agent on the lead can take the chat over, then hand it back.',
    points: [
      'Replies use the lead’s history, your team’s notes and your office details',
      'A lead who replies STOP is unsubscribed at once',
      'Every text sits on the lead’s timeline with the calls',
    ],
    Scene: TextScene,
  },
  {
    id: 'book',
    label: 'Book & hand off',
    title: 'Meetings booked. Calls handed over live.',
    body: 'With Calendly connected the AI offers open times and books the consultation, and its host becomes the lead’s agent. When a lead wants a person now, the AI can transfer the call to an agent who is free.',
    points: [
      'Books into your team’s Calendly round-robin event',
      'Live transfer picks an agent who covers the area, is on shift and has room',
      'The agent gets an email, and a Slack alert if you use Slack',
    ],
    Scene: BookScene,
  },
  {
    id: 'score',
    label: 'Score',
    title: 'Know who to call first.',
    body: 'After each call the lead gets a score from 0 to 100 with the reasons behind it, and a hot, warm or cold label.',
    points: [
      'You choose what earns points and where hot and warm begin',
      'A daily summary email of new leads, calls and booked meetings',
      'Hot leads can trigger an alert in Slack',
    ],
    Scene: ScoreScene,
  },
];

const Ticks: React.FC<{ points: string[] }> = ({ points }) => (
  <ul className="lp-ticks">
    {points.map((p) => (
      <li key={p}>
        <Check />
        {p}
      </li>
    ))}
  </ul>
);

/** Step 1: every source feeds one list. */
export const CaptureStep: React.FC = () => (
  <section className="lp-section lp-capture" id="capture" aria-labelledby="lp-capture-title">
    <div className="lp-wrap lp-chap lp-chap-solo">
      <Reveal className="lp-chap-copy lp-step-head">
        <StepHead
          bare
          n={1}
          name="Catch every lead"
          titleId="lp-capture-title"
          title={
            <>
              Every lead lands <em>in one list.</em>
            </>
          }
          lede="Connect your forms, sheets, CRM and website once. Each new lead shows up in one list with where it came from, and the same person arriving twice is caught."
          fixes={PAINS[0].title}
        />
        <Ticks points={CAPTURE_POINTS} />
      </Reveal>
      <Reveal className="lp-chap-scene" delay={0.08}>
        <CaptureScene />
        <span className="lp-example-tag">Example</span>
      </Reveal>
    </div>
  </section>
);

/** Step 2: the follow-up itself, chapter by chapter. */
export const FollowUpStep: React.FC = () => {
  const reduce = useReducedMotion();
  const [active, setActive] = useState(0);
  const refs = useRef<Array<HTMLElement | null>>([]);
  const barRef = useRef<HTMLOListElement>(null);

  // The current chapter is the last one whose top has passed the middle of the
  // screen; above the first, the first. Worked out on scroll (once a frame), so
  // a jump of any size, e.g. from a link, still lands on the right chapter.
  useEffect(() => {
    let raf = 0;
    const pick = () => {
      raf = 0;
      const mid = window.innerHeight / 2;
      let current = 0;
      refs.current.forEach((el, i) => {
        if (el && el.getBoundingClientRect().top <= mid) current = i;
      });
      setActive(current);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(pick);
    };
    pick();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  // On narrow screens the bar scrolls sideways: keep the current chapter's button centred in it.
  useEffect(() => {
    const ol = barRef.current;
    const item = ol?.children[active] as HTMLElement | undefined;
    if (!ol || !item || ol.scrollWidth <= ol.clientWidth) return;
    const left = item.getBoundingClientRect().left - ol.getBoundingClientRect().left + ol.scrollLeft;
    ol.scrollTo({ left: left - (ol.clientWidth - item.offsetWidth) / 2, behavior: reduce ? 'auto' : 'smooth' });
  }, [active, reduce]);

  const go = (i: number) => refs.current[i]?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });

  return (
    <section className="lp-section lp-chapters" id="follow-up" aria-labelledby="lp-followup-title">
      <div className="lp-wrap">
        <StepHead
          center
          n={2}
          name="Follow up in minutes"
          titleId="lp-followup-title"
          title={
            <>
              A text, then a call, <em>within minutes.</em>
            </>
          }
          lede="When a lead arrives, RealtyVA texts them, then calls about a minute later, inside their own calling hours. No answer? It can leave a voicemail, then tries again on the steps you set. A booked meeting or a STOP ends it."
          fixes={PAINS[1].title}
        />

        <nav className="lp-chap-bar" aria-label="Follow-up, step by step">
          <LayoutGroup id="lp-chap">
            <ol ref={barRef}>
              {FOLLOW_UP.map((c, i) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className={i === active ? 'is-on' : ''}
                    aria-current={i === active ? 'step' : undefined}
                    onClick={() => go(i)}
                  >
                    {i === active && (
                      <motion.span
                        layoutId="lp-chap-pill"
                        className="lp-chap-pill"
                        transition={{ type: 'spring', stiffness: 420, damping: 36 }}
                      />
                    )}
                    <span className="n">2.{i + 1}</span>
                    <span className="t">{c.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          </LayoutGroup>
        </nav>

        <div className="lp-chap-list">
          {FOLLOW_UP.map(({ id, label, title, body, points, Scene, Cta }, i) => (
            <article
              key={id}
              id={`product-${id}`}
              data-i={i}
              ref={(el) => {
                refs.current[i] = el;
              }}
              className="lp-chap"
              aria-labelledby={`lp-chap-${id}`}
            >
              <Reveal className="lp-chap-copy">
                <span className="lp-chap-num">
                  2.{i + 1} · {label}
                </span>
                <h3 id={`lp-chap-${id}`} className="lp-h3">
                  {title}
                </h3>
                <p className="lp-lede">{body}</p>
                <Ticks points={points} />
                {Cta && <Cta />}
              </Reveal>
              <Reveal className="lp-chap-scene" delay={0.08}>
                <Scene />
                <span className="lp-example-tag">Example</span>
              </Reveal>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
};
