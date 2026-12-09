import React from 'react';
import { Copy, Flame, Mic, ShieldCheck } from 'lucide-react';
import { LandingShot, type ShotName } from './LandingShot';
import { Reveal } from './Reveal';

/** Smaller features, each true today. The ones with `shot` show a screenshot (public/screens). */
const FEATURES: Array<{ title: string; body: string; Icon: React.FC; shot?: ShotName; alt?: string }> = [
  {
    title: 'Lead scoring',
    body: 'After each AI call the lead gets a 0–100 score and a hot, warm or cold label. You set the points and the cut-offs.',
    Icon: Flame,
    shot: 'lead-scoring',
    alt: 'Lead scores and temperatures in RealtyVA',
  },
  {
    title: 'Duplicate detection',
    body: 'The same person coming in from two sources is flagged as a pair with the differences shown. Merge or dismiss, and undo a merge.',
    Icon: Copy,
    shot: 'duplicates',
    alt: 'A pair of duplicate leads side by side, ready to merge',
  },
  {
    title: 'Choose the AI’s voice',
    body: 'Listen to voice samples and pick the one your AI caller uses on every call.',
    Icon: Mic,
  },
  {
    title: 'Consent before contact',
    body: 'Leads added by hand wait in a review queue. Nothing calls or texts them until someone on your team approves.',
    Icon: ShieldCheck,
  },
];

export const MoreFeatures: React.FC = () => (
  <section className="lp-section lp-more" id="features" aria-label="More built in">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head">
        <span className="lp-eyebrow">Also built in</span>
        <h2 className="lp-h2">The details that keep a lead from slipping.</h2>
      </Reveal>
      <ul className="lp-more-grid">
        {[...FEATURES.filter((f) => f.shot), ...FEATURES.filter((f) => !f.shot)].map(({ title, body, Icon, shot, alt }, i) => (
          <Reveal as="li" key={title} delay={(i % 3) * 0.06} className={shot ? 'has-shot' : ''}>
            <div className="lp-tcard lp-mcard">
              {shot && <LandingShot name={shot} alt={alt ?? title} className="lp-mcard-shot" />}
              <Icon />
              <h3>{title}</h3>
              <p>{body}</p>
            </div>
          </Reveal>
        ))}
      </ul>
    </div>
  </section>
);
