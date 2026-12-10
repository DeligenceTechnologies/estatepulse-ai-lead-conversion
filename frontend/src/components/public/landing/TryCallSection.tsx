import React from 'react';
import { PhoneOff } from 'lucide-react';
import { DemoCallButton } from './DemoCallModal';
import { Reveal } from './Reveal';
import { usePauseOffscreen } from './useLandingLook';

/**
 * "Try the AI agent": the demo call in a section of its own, right after How it works (the hero link,
 * the menu and the footer point here). The visitor plays a home buyer, and RealtyVA's AI agent phones
 * them the way it phones a new lead, on behalf of the company they enter (backend: demo-call).
 *
 * Everything said matches the demo: the default greeting with their first name and company, it says it
 * is an AI, it asks the built-in questions and hangs up after 5 minutes at most. The demo books nothing
 * and transfers nothing, so nothing here says it does.
 */
const STEPS = [
  { title: 'Enter your details', body: 'Your first name, mobile number and company name.' },
  {
    title: 'Answer your phone',
    body: 'Our AI agent calls you within a minute. It greets you by name, says it’s an AI and speaks for your company.',
  },
  {
    title: 'Talk to it like a home buyer',
    body: 'It asks about area, budget, timeline, bedrooms and financing. Answer as a buyer would, or ask it anything.',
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
            <span className="lp-eyebrow">Try the AI agent</span>
            <h2 id="lp-tc-title" className="lp-h2">
              Test our AI agent <em>on your own phone.</em>
            </h2>
            <p className="lp-lede">
              You play a home buyer who just asked about a home. Our AI agent calls you the way it would call a new lead
              for your business, so you hear exactly what your leads would hear.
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
              <DemoCallButton className="lp-btn lp-btn-primary lp-tc-btn" />
              <span className="lp-dc-note">
                A free product demo, not a sales call. Up to 5 minutes, US and Indian mobile numbers.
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
                      <i /> AI agent on the call · 0:24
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
