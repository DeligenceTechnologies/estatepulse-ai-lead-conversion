import React from 'react';
import { Check, Hash, House, MessageSquareText, Mic, PanelsTopLeft, Sparkles, type LucideIcon } from 'lucide-react';
import { BrandLogo } from '../../common/BrandLogo';
import { Reveal } from './Reveal';

/**
 * Where Ask RealtyVA can be reached, each one in the app today:
 *   home page     AssistantHome (full chat, past chats, Activity panel with "Needs you")
 *   every page    AssistantDock (corner button: tap to type, hold to speak) and
 *                 useAssistantOpenLead (knows the lead open on screen)
 *   Slack         slack/assistant (DMs; channel mentions only when an owner turns
 *                 them on; Approve and Cancel buttons; over 10 leads approved in the app)
 */

const Home: React.FC = () => (
  <div className="lp-mini lp-mini-home" aria-hidden>
    <span className="need">
      <MessageSquareText />
      <span>
        <b>Needs you</b>
        <small>Assign 4 leads to Emily Carter?</small>
      </span>
    </span>
    <span className="chats">
      <small>Earlier chats</small>
      <span>Hot leads with no meeting</span>
      <span>Round Rock buyers this week</span>
    </span>
  </div>
);

const Dock: React.FC = () => (
  <div className="lp-mini lp-mini-dock" aria-hidden>
    <span className="lead">
      <span className="lp-av sm">MC</span>
      <span>
        <b>Maya Chen</b>
        <small>Lead window</small>
      </span>
    </span>
    <span className="lp-ask-q pop">Text this lead to confirm Thursday</span>
    <span className="lp-badge hold">
      <Mic /> Hold to speak
    </span>
    <span className="fab">
      <Sparkles />
    </span>
  </div>
);

const Slack: React.FC = () => (
  <div className="lp-mini lp-mini-slack lp-mini-sdm" aria-hidden>
    <span className="ch">
      <img src="/logos/slack.svg" alt="" width={13} height={13} /> Direct message
    </span>
    <span className="msg">
      <BrandLogo variant="mark" alt="" className="mark" />
      <span>
        <b>Pause outreach for Luis Ortega?</b>
        <small>He asked to talk after the holidays.</small>
        <span className="btns">
          <i className="yes">
            <Check /> Approve
          </i>
          <i>Cancel</i>
        </span>
      </span>
    </span>
  </div>
);

const PLACES: Array<{ title: string; body: string; Icon: LucideIcon; Visual: React.FC }> = [
  {
    title: 'Its own home page',
    body: 'A full-page chat with your earlier chats beside it, and an Activity panel: what needs your OK first, then what happened today.',
    Icon: House,
    Visual: Home,
  },
  {
    title: 'On every page',
    body: 'A button in the corner opens the same chat. Tap to type, hold to speak. With a lead open, “text this lead” needs no name.',
    Icon: PanelsTopLeft,
    Visual: Dock,
  },
  {
    title: 'In Slack',
    body: 'Link your Slack account once, then message it and approve its cards right there. Mentions in channels work too, once an owner turns them on.',
    Icon: Hash,
    Visual: Slack,
  },
];

export const AssistantEverywhere: React.FC = () => (
  <section className="lp-section lp-where" id="anywhere" aria-labelledby="lp-where-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head center">
        <span className="lp-eyebrow">Step 3 · Wherever you work</span>
        <h2 id="lp-where-title" className="lp-h2">
          One assistant, <em>same memory, everywhere.</em>
        </h2>
        <p className="lp-lede">
          Start a question on its home page, carry on from a lead’s window, and approve the result from Slack. It’s the
          same assistant with the same memory each time.
        </p>
      </Reveal>
      <ul className="lp-bento three">
        {PLACES.map(({ title, body, Icon, Visual }, i) => (
          <Reveal as="li" key={title} delay={i * 0.07}>
            <div className="lp-card">
              <Visual />
              <h3>
                <Icon />
                {title}
              </h3>
              <p>{body}</p>
            </div>
          </Reveal>
        ))}
      </ul>
    </div>
  </section>
);
