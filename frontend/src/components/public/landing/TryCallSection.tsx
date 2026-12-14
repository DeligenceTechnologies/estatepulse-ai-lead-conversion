import React from 'react';
import { PhoneCall, PhoneOff } from 'lucide-react';
import { DemoCallButton } from './DemoCallModal';
import { Reveal } from './Reveal';
import { usePauseOffscreen } from './useLandingLook';

/**
 * "Try our AI agent": the demo call in a section of its own, right after How it works (the hero link,
 * the menu and the footer point here). The visitor picks a real estate scenario and enters their
 * details in the dialog (DemoCallModal.tsx), and RealtyVA's AI agent phones them the way it phones a
 * new lead, on behalf of the company they enter (backend: demo-call).
 *
 * The call itself: the default greeting with their first name and company, it says it is an AI, it asks
 * the built-in buyer questions and hangs up after 10 minutes at most. It books nothing and transfers
 * nothing. It does not yet change with the scenario (demoScenarios.ts); the dialog tells the visitor so.
 */
const STEPS = [
  {
    title: 'Choose your scenario',
    body: 'Select what you want your AI assistant to handle, from buyer inquiries to seller follow-ups.',
  },
  { title: 'Enter your details', body: 'Provide your name, phone number, and company information.' },
  {
    title: 'Receive your demo call',
    body: 'Our AI agent calls you and demonstrates the selected real estate scenario.',
  },
];

/** The demo's real greeting (DEFAULT_GREETING), for the made-up lead and brokerage the rest of the page uses. */
const CALL: { who: 'ai' | 'you'; text: string }[] = [
  {
    who: 'ai',
    text: 'Hi Ryan, this is an AI assistant calling on behalf of Oakline Realty about your recent home inquiry. Are you looking to buy a home sometime soon?',
  },
  { who: 'you', text: 'Yes, in the next few months.' },
  { who: 'ai', text: 'Great. Which area are you looking in, and what price range feels right?' },
];

export const TryCallSection: React.FC = () => {
  const { ref, pausedClass } = usePauseOffscreen<HTMLElement>();
  return (
    <section ref={ref} className={`lp-section lp-tc ${pausedClass}`} id="try-call" aria-labelledby="lp-tc-title">
      <div className="lp-wrap">
        <div className="lp-tc-band">
          <div className="lp-tc-glow" aria-hidden />
          <Reveal className="lp-tc-copy">
            <span className="lp-eyebrow">Try our AI agent</span>
            <h2 id="lp-tc-title" className="lp-h2">
              Experience Your <em>AI Real Estate Assistant</em>
            </h2>
            <p className="lp-lede">
              See how RealtyVA handles real estate conversations — from qualifying buyers and sellers to booking property
              viewings and following up with leads.
            </p>
            <ol className="lp-tc-steps">
              {STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className="n" aria-hidden>
                    {i + 1}
                  </span>
                  <div>
                    <h3>{s.title}</h3>
                    <p>{s.body}</p>
                  </div>
                </li>
              ))}
            </ol>
            <div className="lp-tc-cta">
              <DemoCallButton className="lp-btn lp-btn-primary lp-tc-btn">
                <PhoneCall /> Experience AI Agent
              </DemoCallButton>
              <span className="lp-dc-note">
                A free product demo, not a sales call. US and Indian mobile numbers.
              </span>
            </div>
          </Reveal>

          <Reveal className="lp-tc-stage" delay={0.1}>
            <figure className="lp-tcp-wrap">
              <div className="lp-tcp" role="img" aria-label="Example call: the AI agent calls Ryan for Oakline Realty and asks what he is looking for">
                <span className="lp-tcp-notch" aria-hidden />
                <div className="lp-tcp-screen" aria-hidden>
                  <div className="lp-tcp-head">
                    <span className="lp-tcp-avatar">O</span>
                    <b>Oakline Realty</b>
                    <span className="lp-tcp-live">
                      <i /> AI agent on the call
                    </span>
                  </div>
                  <ol className="lp-tcp-chat">
                    {CALL.map((m, i) => (
                      <li key={i} className={m.who}>
                        <span>{m.who === 'ai' ? 'AI agent' : 'You, the buyer'}</span>
                        {m.text}
                      </li>
                    ))}
                  </ol>
                  <span className="lp-tcp-end">
                    <PhoneOff />
                  </span>
                </div>
              </div>
              <figcaption>On your call, the AI uses your first name and your company’s name.</figcaption>
            </figure>
          </Reveal>
        </div>
      </div>
    </section>
  );
};
