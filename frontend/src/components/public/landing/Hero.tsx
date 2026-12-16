import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowRight, Check, PhoneCall } from 'lucide-react';
import { BookDemoButton } from './BookDemo';
import { LeadTimeline } from './LeadTimeline';
import { usePauseOffscreen } from './useLandingLook';

/** Promises the product keeps by default (the Safety section has the detail). */
const ASSURANCES = ['Tells every lead it’s an AI', 'Calls only inside the lead’s hours', 'The assistant waits for your OK'];

/**
 * The first screen answers three questions for someone who has never heard of
 * RealtyVA: what it is (an AI assistant for real estate teams), what it does
 * (follows up every new lead in minutes and books the meeting) and what else
 * (the team can ask it about any lead). The picture is one example lead from
 * arrival to booked meeting, ending with a question to Ask RealtyVA. The
 * headline is painted at once (only moved, never hidden).
 */
export const Hero: React.FC = () => {
  const { ref, pausedClass } = usePauseOffscreen<HTMLElement>();
  return (
    <section ref={ref} className={`lp-hero ${pausedClass}`} aria-labelledby="lp-hero-title">
      <div className="lp-hero-bg" aria-hidden>
        <span className="lp-hero-gridlines" />
        <span className="lp-aurora a1" />
        <span className="lp-aurora a2" />
      </div>

      <div className="lp-wrap lp-hero-in">
        <div className="lp-hero-copy">
          <span className="lp-pill lp-load">
            <span className="lp-dot" />
            AI assistant for real estate teams
          </span>
          <h1 id="lp-hero-title" className="lp-display">
            <span className="lp-line">Every new lead,</span>
            <span className="lp-line d1">followed up</span>
            <span className="lp-line d2">
              <em>in minutes.</em>
            </span>
          </h1>
          <p className="lp-lede lp-load d3">
            RealtyVA is an AI assistant for real estate teams. It texts and calls each new lead inside their calling
            hours, finds out what they want and books the meeting with your agent. Then your team can ask it about any
            lead.
          </p>
          <div className="lp-cta-row lp-load d4">
            <Link className="lp-btn lp-btn-primary" to="/signup">
              Create your organization <ArrowRight />
            </Link>
            <BookDemoButton className="lp-btn lp-btn-ghost" />
          </div>
          {/* The demo call has its own section, right after How it works (TryCallSection); this points to it. */}
          <a className="lp-try-link lp-load d5" href="#try-call">
            <span className="lp-try-link-icon" aria-hidden>
              <PhoneCall />
            </span>
            Experience AI Agent on your own phone, free <ArrowDown />
          </a>
          <ul className="lp-assure lp-load d5">
            {ASSURANCES.map((a) => (
              <li key={a}>
                <Check />
                {a}
              </li>
            ))}
          </ul>
        </div>

        <LeadTimeline />
      </div>
    </section>
  );
};
