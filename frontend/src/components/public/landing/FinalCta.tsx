import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, PhoneCall } from 'lucide-react';
import { BookDemoButton } from './BookDemo';
import { DemoCallButton } from './DemoCallModal';
import { Reveal } from './Reveal';

/** Getting started, as it really goes in the app today. */
const STEPS = [
  { title: 'Create your organization', body: 'Sign up, invite your agents and set your calling hours.' },
  {
    title: 'Connect your leads and number',
    body: 'Link the forms or CRM your leads come from, and connect your Telnyx account and number for calls and texts.',
  },
  {
    title: 'Turn on follow-up, then ask',
    body: 'Switch on AI outreach when you’re ready. Then open Ask RealtyVA and try “What happened today?”',
  },
];

export const FinalCta: React.FC = () => (
  <section className="lp-section lp-final" aria-labelledby="lp-final-title">
    <div className="lp-wrap">
      <div className="lp-final-card">
        <div className="lp-final-glow" aria-hidden />
        <Reveal className="lp-sec-head center">
          <span className="lp-eyebrow">Get started</span>
          <h2 id="lp-final-title" className="lp-h2">
            Your next lead is on its way.
            <br />
            <em>Be the first to answer.</em>
          </h2>
        </Reveal>
        <ol className="lp-final-steps">
          {STEPS.map((s, i) => (
            <Reveal as="li" key={s.title} delay={i * 0.08}>
              <span className="n">{i + 1}</span>
              <h3>{s.title}</h3>
              <p>{s.body}</p>
            </Reveal>
          ))}
        </ol>
        <Reveal className="lp-cta-row center" delay={0.1}>
          <Link className="lp-btn lp-btn-primary" to="/signup">
            Create your organization <ArrowRight />
          </Link>
          <DemoCallButton className="lp-btn lp-btn-ghost">
            <PhoneCall /> Try the AI agent
          </DemoCallButton>
          <BookDemoButton className="lp-btn lp-btn-ghost" />
        </Reveal>
      </div>
    </div>
  </section>
);
