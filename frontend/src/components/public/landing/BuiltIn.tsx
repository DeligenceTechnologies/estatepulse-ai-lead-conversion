import React from 'react';
import {
  ArrowRight,
  Check,
  CopyCheck,
  Hash,
  Mic,
  PhoneIncoming,
  Play,
  Smartphone,
  type LucideIcon,
} from 'lucide-react';
import { BrandLogo } from '../../common/BrandLogo';
import { Reveal } from './Reveal';

/**
 * "Also built in": the smaller features (office knowledge and roles are in the
 * Memory and Trust sections), each true today, each with a small
 * coded picture instead of a screenshot so it matches both themes:
 *   callbacks + text-back   telnyx/tools/call-tools.ts (confirm text on by default)
 *   duplicates              flag, merge, dismiss, undo
 *   voice                   AI Settings → Voice (VoicePicker)
 *   alerts                  Slack alert kinds + the daily summary email
 *   numbers                 the org's own Telnyx account; numbers bought in Settings
 */

const Callback: React.FC = () => (
  <div className="lp-mini lp-mini-cb" aria-hidden>
    <span className="lp-bubble lead">“Can you call me back tomorrow at 5?”</span>
    <ArrowRight className="arrow" />
    <span className="lp-mini-stack">
      <span className="lp-badge ok">
        <PhoneIncoming /> Callback set · Wed 5:00 PM
      </span>
      <span className="lp-badge">
        <Check /> Confirmation text sent
      </span>
    </span>
  </div>
);

const Dupes: React.FC = () => (
  <div className="lp-mini lp-mini-dup" aria-hidden>
    <span className="row a">
      <b>Maya Chen</b> <small>Jotform</small>
    </span>
    <span className="row b">
      <b>Maya Chen</b> <small>HubSpot · new email</small>
    </span>
    <span className="lp-badge warn">
      <CopyCheck /> Merge
    </span>
  </div>
);

const Voices: React.FC = () => (
  <div className="lp-mini lp-mini-voice" aria-hidden>
    {['Ava', 'Noah', 'Mia'].map((v, i) => (
      <span key={v} className={`voice ${i === 0 ? 'is-on' : ''}`}>
        <Play />
        {v}
        <span className="lp-wave sm">
          {Array.from({ length: 7 }, (_, j) => (
            <i key={j} style={{ animationDelay: `${-((j * 3) % 7) / 7}s` }} />
          ))}
        </span>
      </span>
    ))}
  </div>
);

const Alerts: React.FC = () => (
  <div className="lp-mini lp-mini-slack" aria-hidden>
    <span className="ch">
      <Hash /> new-leads
    </span>
    <span className="msg">
      <BrandLogo variant="mark" alt="" className="mark" />
      <span>
        <b>Ryan Mitchell turned hot (85)</b>
        <small>Pre-approved · North Austin · wants a meeting</small>
      </span>
    </span>
  </div>
);

const NumberVisual: React.FC = () => (
  <div className="lp-mini lp-mini-num" aria-hidden>
    <img src="/logos/telnyx.svg" alt="" width={24} height={24} />
    <span>
      <b>+1 (512) 555-0143</b>
      <small>Austin, TX · calls and texts</small>
    </span>
    <span className="lp-badge ok">
      <Check /> Yours
    </span>
  </div>
);

const CARDS: Array<{ title: string; body: string; Icon: LucideIcon; Visual: React.FC; wide?: boolean }> = [
  {
    title: 'Callbacks when they ask',
    body: 'If a lead asks for another time, the AI sets a callback for then and texts to confirm. If they’d rather text, it texts them instead.',
    Icon: PhoneIncoming,
    Visual: Callback,
    wide: true,
  },
  {
    title: 'Duplicates caught',
    body: 'The same person from two sources is flagged with the differences shown. Merge, dismiss, or undo a merge.',
    Icon: CopyCheck,
    Visual: Dupes,
  },
  {
    title: 'Choose the AI’s voice',
    body: 'Listen to samples and pick the voice your AI caller uses on every call.',
    Icon: Mic,
    Visual: Voices,
  },
  {
    title: 'Alerts where you work',
    body: 'Slack alerts when a lead texts back, turns hot or books a meeting, plus a daily summary email.',
    Icon: Hash,
    Visual: Alerts,
  },
  {
    title: 'Your number, your account',
    body: 'Calls and texts go out through your own Telnyx account. Connect it in Call Assistant and buy a local number without leaving RealtyVA.',
    Icon: Smartphone,
    Visual: NumberVisual,
  },
];

export const BuiltIn: React.FC = () => (
  <section className="lp-section lp-built" id="features" aria-labelledby="lp-built-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head">
        <span className="lp-eyebrow">Also built in</span>
        <h2 id="lp-built-title" className="lp-h2">
          The details that keep <em>a lead from slipping.</em>
        </h2>
      </Reveal>
      <ul className="lp-bento">
        {CARDS.map(({ title, body, Icon, Visual, wide }, i) => (
          <Reveal as="li" key={title} delay={(i % 3) * 0.07} className={wide ? 'is-wide' : ''}>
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
