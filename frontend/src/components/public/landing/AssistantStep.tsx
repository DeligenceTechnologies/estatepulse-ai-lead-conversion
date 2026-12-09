import React, { useRef } from 'react';
import { motion, useReducedMotion, useScroll, useSpring } from 'motion/react';
import { CheckCheck, FileCheck2, MessageCircleQuestion, Search, Tags, type LucideIcon } from 'lucide-react';
import { AskApp } from './AskApp';
import { PAINS } from './Problem';
import { Reveal } from './Reveal';
import { StepHead } from './StepHead';

/**
 * Step 3 of "How it works": Ask RealtyVA, the assistant. The picture is its home
 * page playing one question; under it, that question from start to finish. Each
 * step is how the assistant works today (backend/src/assistant): read tools
 * scoped to the user's leads, source labels (sources.ts), a card for every write
 * (assistant-action.service.ts) and an audit row with actorType "ai".
 */
const STEPS: Array<{ title: string; body: string; eg: string; Icon: LucideIcon }> = [
  {
    title: 'You ask',
    body: 'Type it or say it out loud. On its home page, from any page in the app, or in Slack.',
    eg: '“Who needs a call back?”',
    Icon: MessageCircleQuestion,
  },
  {
    title: 'It looks it up',
    body: 'It reads your real leads, calls, texts, meetings and office facts. Only the ones your role lets you see.',
    eg: 'Searching leads…',
    Icon: Search,
  },
  {
    title: 'It answers, with sources',
    body: 'Small labels under the answer show where it came from, so you can tell a looked-up fact from a guess.',
    eg: 'Lead records · Calendar',
    Icon: Tags,
  },
  {
    title: 'It suggests the next step',
    body: 'A text, an email, a booking, an assignment or a status change comes as a card that shows exactly what will happen.',
    eg: 'Send 3 texts?',
    Icon: FileCheck2,
  },
  {
    title: 'You approve. It’s done.',
    body: 'Nothing changes until you press Approve. Each change is logged as done by the assistant, for you.',
    eg: 'Approved by you',
    Icon: CheckCheck,
  },
];

export const AssistantStep: React.FC = () => {
  const reduce = useReducedMotion();
  const railRef = useRef<HTMLDivElement>(null);
  // The rail fills as the steps scroll through the middle of the screen.
  const { scrollYProgress } = useScroll({ target: railRef, offset: ['start 85%', 'end 55%'] });
  const fill = useSpring(scrollYProgress, { stiffness: 140, damping: 30, mass: 0.4 });

  return (
    <section className="lp-section lp-ask-step" id="assistant" aria-labelledby="lp-assistant-title">
      <div className="lp-wrap">
        <StepHead
          center
          n={3}
          name="Run it all by asking"
          titleId="lp-assistant-title"
          title={
            <>
              Then just ask.
              <br />
              <em>It knows every lead.</em>
            </>
          }
          lede="What each lead said on calls and texts is saved on their record. Ask RealtyVA, the assistant, who needs a call back or what a lead wants, in plain words. When it suggests a text or a booking, you approve it first."
          fixes={PAINS[2].title}
        />

        <Reveal className="lp-app-wrap">
          <AskApp />
          <span className="lp-example-tag">Example</span>
        </Reveal>

        <h3 className="lp-ask-steps-title">What happens when you ask</h3>
        <div ref={railRef} className="lp-steps-wrap five">
          <span className="lp-steps-rail" aria-hidden>
            <motion.i style={reduce ? undefined : { scaleX: fill }} />
          </span>
          <ol className="lp-steps five">
            {STEPS.map(({ title, body, eg, Icon }, i) => (
              <Reveal as="li" key={title} delay={i * 0.07} className="lp-step">
                <span className="lp-step-badge">
                  <Icon />
                  <span className="lp-step-n">{i + 1}</span>
                </span>
                <h4>{title}</h4>
                <p>{body}</p>
                <span className={`lp-step-eg ${i === STEPS.length - 1 ? 'ok' : ''}`}>{eg}</span>
              </Reveal>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
};
