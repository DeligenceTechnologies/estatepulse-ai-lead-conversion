import React from 'react';
import { Check } from 'lucide-react';
import { useTheme } from '../../../lib/theme';
import { ClipVideo } from './ClipVideo';
import { LandingFrame } from './LandingFrame';
import { Reveal } from './Reveal';

/** Each point is something Ask RealtyVA does today (backend/src/assistant). */
const POINTS = [
  'Ask about any lead, call, text or meeting in plain words, and get an answer from your real data.',
  'Have it act: book a meeting, send a text or email, assign a lead, pause outreach. Nothing changes until you approve it.',
  'Bulk work in one go, like following up with every warm lead who went quiet this week.',
  'Works in Slack too: ask from a direct message or a channel.',
];

/**
 * A ~10 s recording of a real question and answer in the demo org: typing, the
 * lookup, then the answer streaming in. One take per theme, so the clip matches
 * the page; `key` reloads the player when the look flips.
 */
const AssistantClip: React.FC = () => {
  const [theme] = useTheme();
  const name = theme === 'light' ? 'assistant-light' : 'assistant-dark';
  return (
    <ClipVideo
      key={name}
      name={name}
      label="Ask RealtyVA answering which hot leads still have no meeting booked"
      className="lp-clip lp-clip-chat"
    />
  );
};

export const AssistantSection: React.FC = () => (
  <section className="lp-section lp-assist" id="assistant" aria-label="Ask RealtyVA">
    <div className="lp-wrap lp-split">
      <Reveal>
        <div className="lp-sec-head" style={{ marginBottom: 0 }}>
          <span className="lp-eyebrow">Ask RealtyVA</span>
          <h2 className="lp-h2">An assistant that knows every lead.</h2>
          <p className="lp-lede">
            Ask what happened today, who needs a call back, or what a lead said on Tuesday. Then have it do the
            follow-up for you.
          </p>
        </div>
        <ul className="lp-call-points">
          {POINTS.map((p) => (
            <li key={p}>
              <Check />
              {p}
            </li>
          ))}
        </ul>
      </Reveal>
      <Reveal delay={0.08}>
        <LandingFrame path="/assistant">
          <AssistantClip />
        </LandingFrame>
      </Reveal>
    </div>
  </section>
);
