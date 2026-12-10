import React from 'react';
import { Check, Phone, PhoneOff } from 'lucide-react';
import { DemoCallButton } from './DemoCallModal';
import { Reveal } from './Reveal';
import { usePauseOffscreen } from './useLandingLook';

/**
 * "Try it yourself": the speed-to-lead demo call in a section of its own, right after the follow-up
 * chapters (the hero links here). Everything said matches the demo (backend: demo-call): the AI uses
 * the default greeting with the visitor's first name, says it is an AI, works through the built-in
 * questions and hangs up after 5 minutes at most. The demo books nothing and transfers nothing, so the
 * section does not say it does.
 */
const ON_THE_CALL = [
  'It greets you by name and says it’s an AI',
  'It asks what a buyer gets asked: area, budget, timeline, bedrooms and financing',
  'Free, up to five minutes, one call per number a day',
];

/** The demo's real opening line (DEFAULT_GREETING) for the made-up lead the rest of the page uses. */
const GREETING =
  'Hi Ryan, this is an AI assistant calling on behalf of RealtyVA about your recent home inquiry. Are you looking to buy a home sometime soon?';

export const TryCallSection: React.FC = () => {
  const { ref, pausedClass } = usePauseOffscreen<HTMLElement>();
  return (
    <section ref={ref} className={`lp-section lp-tc ${pausedClass}`} id="try-call" aria-labelledby="lp-tc-title">
      <div className="lp-wrap">
        <div className="lp-tc-band">
          <div className="lp-tc-glow" aria-hidden />
          <Reveal className="lp-tc-copy">
            <span className="lp-eyebrow">Try it yourself</span>
            <h2 id="lp-tc-title" className="lp-h2">
              Hear the call <em>your leads would get.</em>
            </h2>
            <p className="lp-lede">
              Enter your first name and number, like a buyer on your website. Your phone rings within seconds, and
              RealtyVA’s AI calls you the way it calls every new lead.
            </p>
            <ul className="lp-ticks">
              {ON_THE_CALL.map((t) => (
                <li key={t}>
                  <Check />
                  {t}
                </li>
              ))}
            </ul>
            <div className="lp-tc-cta">
              <DemoCallButton className="lp-btn lp-btn-primary lp-tc-btn" />
              <span className="lp-dc-note">US and Indian mobile numbers</span>
            </div>
          </Reveal>

          <Reveal className="lp-tc-stage" delay={0.1}>
            <div className="lp-phone" role="img" aria-label="An incoming call from RealtyVA’s AI assistant, opening with its greeting">
              <span className="lp-phone-notch" aria-hidden />
              <div className="lp-phone-screen" aria-hidden>
                <span className="lp-phone-status">Incoming call</span>
                <span className="lp-phone-avatar">
                  <i />
                  <i />
                  {/* The phone screen is dark in both looks, so always the light mark. */}
                  <img src="/brand/realtyva-mark-on-dark.webp" width={256} height={256} alt="" draggable={false} />
                </span>
                <b className="lp-phone-name">RealtyVA</b>
                <span className="lp-phone-sub">AI assistant · your home inquiry</span>
                <p className="lp-phone-said">
                  <span>AI assistant</span>“{GREETING}”
                </p>
                <span className="lp-phone-actions">
                  <span className="no">
                    <PhoneOff />
                  </span>
                  <span className="yes">
                    <Phone />
                  </span>
                </span>
              </div>
            </div>
          </Reveal>
        </div>
      </div>
    </section>
  );
};
