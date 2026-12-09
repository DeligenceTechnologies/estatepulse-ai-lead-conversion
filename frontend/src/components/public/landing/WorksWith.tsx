import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { BrandLogo } from '../../common/BrandLogo';
import { IntegrationLogo } from './IntegrationLogo';
import { INTEGRATIONS, type Integration } from './integrations';
import { Reveal } from './Reveal';
import { usePauseOffscreen } from './useLandingLook';

/**
 * Right under the hero: what RealtyVA connects to, drawn as the flow it is.
 * Leads come in from the sources on the left, RealtyVA works on them in the
 * middle, and it calls, texts, books and alerts through the tools on the right.
 * Only live integrations (integrations.ts); the full board is #integrations.
 */
const IN = INTEGRATIONS.filter((i) => i.kinds.includes('source'));
const OUT_ORDER = ['Telnyx', 'Calendly', 'Cal.com', 'Slack', 'Gmail'];
const OUT = OUT_ORDER.map((name) => INTEGRATIONS.find((i) => i.name === name)).filter((i): i is Integration => !!i);

const Chips: React.FC<{ items: Integration[] }> = ({ items }) => (
  <ul className="lp-works-chips">
    {items.map((item) => (
      <li key={item.name}>
        <IntegrationLogo item={item} />
        {item.name}
      </li>
    ))}
  </ul>
);

export const WorksWith: React.FC = () => {
  const { ref, pausedClass } = usePauseOffscreen<HTMLElement>();
  return (
    <section ref={ref} className={`lp-works ${pausedClass}`} aria-labelledby="lp-works-title">
      <div className="lp-wrap">
        <Reveal className="lp-works-card">
          <div className="lp-works-top">
            <h2 id="lp-works-title">Works with the tools you already use</h2>
            <Link to="/#integrations">
              See every integration <ArrowRight />
            </Link>
          </div>
          <div className="lp-works-flow">
            <div className="lp-works-side">
              <h3>Leads come in from</h3>
              <Chips items={IN} />
            </div>
            <span className="lp-works-wire" aria-hidden>
              <i />
            </span>
            <div className="lp-works-hub">
              <span className="lp-works-mark">
                <BrandLogo variant="mark" alt="" />
              </span>
              <b>RealtyVA</b>
              <small>Texts, calls, qualifies and books</small>
            </div>
            <span className="lp-works-wire" aria-hidden>
              <i />
            </span>
            <div className="lp-works-side">
              <h3>Then it works through</h3>
              <Chips items={OUT} />
            </div>
          </div>
        </Reveal>
      </div>
    </section>
  );
};
