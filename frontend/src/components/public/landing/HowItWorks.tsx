import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, Inbox, PhoneCall, ShieldCheck, Sparkles, type LucideIcon } from 'lucide-react';
import { PAINS } from './Problem';
import { Reveal } from './Reveal';

/**
 * The whole product in three steps, right after the problem, so a first-time
 * reader has the map before the detail. Each step answers one of the three
 * problems (PAINS) and links down to its own section.
 */
const STEPS: Array<{ href: string; title: string; body: string; fixes: string; Icon: LucideIcon }> = [
  {
    href: '/#capture',
    title: 'Catch every lead',
    body: 'Connect your forms, sheets and CRM once. Every new lead lands in one list, and duplicates are caught.',
    fixes: PAINS[0].title,
    Icon: Inbox,
  },
  {
    href: '/#follow-up',
    title: 'Follow up in minutes',
    body: 'The AI texts and calls each new lead inside their calling hours, asks your questions, scores them and books the meeting with your agent.',
    fixes: PAINS[1].title,
    Icon: PhoneCall,
  },
  {
    href: '/#assistant',
    title: 'Run it all by asking',
    body: 'Everything each lead said is saved. Ask the assistant who needs a call back, or to text them, and approve what it suggests.',
    fixes: PAINS[2].title,
    Icon: Sparkles,
  },
];

export const HowItWorks: React.FC = () => (
  <section className="lp-section lp-how" id="how-it-works" aria-labelledby="lp-how-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head center">
        <span className="lp-eyebrow">How it works</span>
        <h2 id="lp-how-title" className="lp-h2">
          Three steps,
          <br />
          <em>from form to meeting.</em>
        </h2>
        <p className="lp-lede">
          RealtyVA does the follow-up your team doesn’t have time for, and keeps a record of every lead that anyone on
          the team can ask about.
        </p>
      </Reveal>

      <ol className="lp-how3">
        {STEPS.map(({ href, title, body, fixes, Icon }, i) => (
          <Reveal as="li" key={title} delay={i * 0.08}>
            <Link to={href} className="lp-how-card">
              <span className="lp-how-top">
                <span className="lp-how-n">{i + 1}</span>
                <Icon />
              </span>
              <h3>{title}</h3>
              <p>{body}</p>
              <span className="lp-how-fix">Fixes: {fixes.toLowerCase()}</span>
              <span className="lp-how-more">
                See step {i + 1} <ArrowDown />
              </span>
            </Link>
          </Reveal>
        ))}
      </ol>

      <Reveal className="lp-how-control" delay={0.1}>
        <ShieldCheck />
        <p>
          <b>You stay in control.</b> The AI tells every lead it’s an AI and calls only inside their hours. The
          assistant changes nothing in your records until you approve it.
        </p>
        <Link to="/#safety">
          How we keep it safe <ArrowRight />
        </Link>
      </Reveal>
    </div>
  </section>
);
