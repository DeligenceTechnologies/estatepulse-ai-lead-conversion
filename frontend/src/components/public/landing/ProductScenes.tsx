import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  BatteryFull,
  CalendarCheck,
  Check,
  ChevronLeft,
  ChevronRight,
  CopyCheck,
  Hand,
  PhoneForwarded,
  Signal,
  Sparkles,
  UserRound,
  Webhook,
  Wifi,
} from 'lucide-react';
import { EASE_OUT, useCountUp, useSceneSteps } from './motion';

/**
 * Small looping product scenes for the chapters, built in code so they always
 * match the current product and both themes. Every scene is an example (the
 * chapter labels it), plays only while on screen, and shows its finished state
 * with reduced motion. The people and businesses in them are made up.
 */

const pop = {
  initial: { opacity: 0, y: 12, scale: 0.98 },
  animate: { opacity: 1, y: 0, scale: 1 },
};
const popT = { duration: 0.5, ease: EASE_OUT };

/* ---------- Capture: leads from several sources land in one list ---------- */

interface Incoming {
  name: string;
  initials: string;
  what: string;
  source: string;
  logo?: string;
  dup?: boolean;
}

const INCOMING: Incoming[] = [
  {
    name: 'Luis Ortega',
    initials: 'LO',
    what: 'Selling · Cedar Park',
    source: 'HubSpot',
    logo: '/logos/hubspot.svg',
  },
  {
    name: 'Maya Chen',
    initials: 'MC',
    what: 'Buying · Round Rock',
    source: 'Jotform',
    logo: '/logos/jotform.svg',
  },
  {
    name: 'Ryan Mitchell',
    initials: 'RM',
    what: 'Buying · Austin',
    source: 'Google Forms',
    logo: '/logos/google-forms.svg',
  },
  {
    name: 'Ryan Mitchell',
    initials: 'RM',
    what: 'Same phone, second source',
    source: 'Webhook',
    dup: true,
  },
];

const SOURCES = [
  { name: 'HubSpot', logo: '/logos/hubspot.svg' },
  { name: 'Jotform', logo: '/logos/jotform.svg' },
  { name: 'Google Forms', logo: '/logos/google-forms.svg' },
  { name: 'Webhook' },
];

export const CaptureScene: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([500, 1300, 1300, 1600], 3800);
  const rows = INCOMING.slice(0, step)
    .map((r, i) => ({ ...r, key: `${cycle}-${i}` }))
    .reverse();
  const lit = step > 0 ? INCOMING[step - 1].source : '';

  return (
    <div ref={ref} className="lp-scene lp-cap" aria-hidden>
      <ul className="lp-cap-sources">
        {SOURCES.map((s) => (
          <li key={s.name} className={lit === s.name ? 'is-lit' : ''}>
            {s.logo ? <img src={s.logo} alt="" width={22} height={22} /> : <Webhook />}
            <span>{s.name}</span>
          </li>
        ))}
      </ul>

      <div className="lp-cap-flow">
        <i key={`${cycle}-${step}`} className={step > 0 && !reduce ? 'is-on' : ''} />
      </div>

      <div className="lp-win lp-cap-list">
        <div className="lp-cap-head">
          <b>Leads</b>
          <span>{12 + step} new this week</span>
        </div>
        <ul>
          <AnimatePresence initial={false}>
            {rows.map((r) => (
              <motion.li
                key={r.key}
                layout={!reduce}
                className={r.dup ? 'is-dup' : ''}
                initial={reduce ? false : { opacity: 0, y: -14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={popT}
              >
                <span className="lp-av sm">{r.initials}</span>
                <span className="lp-cap-who">
                  <b>{r.name}</b>
                  <small>{r.what}</small>
                </span>
                {r.dup ? (
                  <span className="lp-badge warn">
                    <CopyCheck /> Possible duplicate
                  </span>
                ) : (
                  <span className="lp-badge">
                    {r.logo && <img src={r.logo} alt="" width={14} height={14} />}
                    {r.source}
                  </span>
                )}
              </motion.li>
            ))}
          </AnimatePresence>
          {rows.length === 0 && <li className="lp-cap-empty">Waiting for the next lead…</li>}
        </ul>
      </div>
    </div>
  );
};

/* ---------- Text: the AI answers texts; the agent can take over ---------- */

/**
 * The lead's own phone, so it reads as a text conversation at a glance: their
 * messages on the right, the office's on the left. Who sent each office text
 * (the AI or the agent) is shown under it, and the take-over happens in the
 * RealtyVA card beside the phone; the lead only sees the office's number.
 */
type Text = { who: 'lead' | 'ai' | 'agent' | 'takeover'; text?: string };

const THREAD: Text[] = [
  {
    who: 'lead',
    text: 'Sorry I missed your call! Still looking in North Austin.',
  },
  {
    who: 'ai',
    text: 'No problem, Ryan. Still thinking four bedrooms, around $600–\u2060700K?',
  },
  { who: 'lead', text: 'Yes. Could a person call me after 6?' },
  { who: 'takeover' },
  { who: 'agent', text: 'Hi Ryan, it’s Emily. I’ll call you at 6:15 today.' },
];

const SENT_BY: Partial<Record<Text['who'], string>> = {
  ai: 'Sent by the AI',
  agent: 'Sent by Emily, the agent',
};

export const TextScene: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([500, 1500, 1500, 1500, 1500], 4000);
  const tookOver = step >= 4;
  const shown = THREAD.slice(0, step).filter((t) => t.who !== 'takeover');

  return (
    <div ref={ref} className="lp-scene lp-sms" aria-hidden>
      <div className="lp-handset">
        <div className="lp-handset-screen">
          <div className="lp-hand-status">
            <span>4:12</span>
            <span className="lp-hand-island" />
            <span className="lp-hand-icons">
              <Signal />
              <Wifi />
              <BatteryFull />
            </span>
          </div>
          <div className="lp-hand-contact">
            <ChevronLeft className="back" />
            <span className="lp-hand-pic">OR</span>
            <b>
              Oakline Realty <ChevronRight />
            </b>
          </div>
          <div className="lp-hand-thread">
            <span className="lp-hand-day">Today 4:10 PM</span>
            <AnimatePresence initial={false}>
              {shown.map((t, i) => (
                <motion.div
                  key={`${cycle}-${i}`}
                  className={`lp-text ${t.who === 'lead' ? 'me' : 'them'} ${t.who}`}
                  initial={reduce ? false : pop.initial}
                  animate={pop.animate}
                  exit={{ opacity: 0 }}
                  transition={popT}
                >
                  <span className="b">{t.text}</span>
                  {SENT_BY[t.who] && <small>{SENT_BY[t.who]}</small>}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
          <div className="lp-hand-compose">
            <span>Text Message</span>
            <i>
              <ArrowUp />
            </i>
          </div>
        </div>
      </div>

      <div className={`lp-sms-ctrl ${tookOver ? 'is-mine' : ''}`}>
        <span className="lbl">In RealtyVA</span>
        <span className="lp-row">
          <span className="lp-av sm">RM</span>
          <b>Ryan Mitchell</b>
        </span>
        <span className="state">
          {tookOver ? (
            <>
              <Hand /> Emily took over. The AI stays quiet until she hands it back.
            </>
          ) : (
            <>
              <Sparkles /> The AI is replying
            </>
          )}
        </span>
        <span className={`lp-sms-btn ${tookOver ? 'is-mine' : ''}`}>
          {tookOver ? 'Hand back to AI' : 'Take over chat'}
        </span>
      </div>
    </div>
  );
};

/* ---------- Book & hand off: a Calendly slot, then a live transfer ---------- */

const DAYS = [
  { d: 'Mon', slots: ['9:00', '1:30'] },
  { d: 'Tue', slots: ['10:30', '3:00'] },
  { d: 'Wed', slots: ['11:00', '4:30'] },
];

export const BookScene: React.FC = () => {
  const { ref, step, reduce } = useSceneSteps([600, 1000, 1100, 1500, 1500, 1500], 4000);
  const picked = step >= 2;

  return (
    <div ref={ref} className="lp-scene lp-book" aria-hidden>
      <div className="lp-win lp-book-cal">
        <div className="lp-book-head">
          <img src="/logos/calendly.svg" alt="" width={20} height={20} />
          <b>Buyer consultation</b>
          <span>30 min</span>
        </div>
        <div className="lp-book-days">
          {DAYS.map((day) => (
            <div key={day.d}>
              <span className="d">{day.d}</span>
              {day.slots.map((s) => {
                const isPick = day.d === 'Tue' && s === '10:30';
                return (
                  <span
                    key={s}
                    className={`lp-slot ${isPick && step >= 1 ? 'is-hover' : ''} ${isPick && picked ? 'is-picked' : ''}`}
                  >
                    {s}
                  </span>
                );
              })}
            </div>
          ))}
        </div>
        <div className={`lp-book-ok ${step >= 3 ? 'is-in' : ''}`}>
          <CalendarCheck />
          <span>
            <b>Booked · Tue 10:30 AM</b>
            <small>Calendly sends the invite</small>
          </span>
        </div>
        <div className={`lp-book-owner ${step >= 4 ? 'is-in' : ''}`}>
          <span className="lp-av sm">EC</span>
          <span>
            <b>Emily Carter</b> hosts it, so she’s now Ryan’s agent
          </span>
        </div>
      </div>

      <div className={`lp-win lp-xfer ${step >= 5 ? 'is-in' : ''} ${step >= 6 ? 'is-done' : ''}`}>
        <span className="lp-xfer-icon">
          {step >= 6 ? <Check /> : <PhoneForwarded />}
          {!reduce && step === 5 && <i className="lp-ring" />}
        </span>
        <span>
          <b>{step >= 6 ? 'Maya is talking to Marcus Lee' : 'Maya Chen asked for a person. Transferring…'}</b>
          <small>Marcus covers Round Rock, is on shift and has room for a lead</small>
        </span>
      </div>
    </div>
  );
};

/* ---------- Score: the reasons add up to 0–100 and a label ---------- */

/** The default points chart (backend telnyx/lead-scoring.ts); hot from 75, warm from 45. */
const REASONS = [
  { label: 'Buying within 1–3 months', pts: 20 },
  { label: 'Budget identified', pts: 10 },
  { label: 'Location identified', pts: 10 },
  { label: 'Pre-approved or cash buyer', pts: 15 },
  { label: 'Appointment requested', pts: 20 },
  { label: 'High engagement', pts: 10 },
];

export const ScoreScene: React.FC = () => {
  const { ref, step } = useSceneSteps([500, 420, 420, 420, 420, 420], 4200);
  const target = REASONS.slice(0, step).reduce((n, r) => n + r.pts, 0);
  const shownScore = useCountUp(target, true, 380);
  const label = shownScore >= 75 ? 'Hot' : shownScore >= 45 ? 'Warm' : 'Cold';
  const R = 52;
  const C = 2 * Math.PI * R;

  return (
    <div ref={ref} className="lp-scene lp-score" aria-hidden>
      <div className="lp-win lp-score-card">
        <div className={`lp-ring-wrap t-${label.toLowerCase()}`}>
          <svg viewBox="0 0 120 120">
            <circle cx="60" cy="60" r={R} className="track" />
            <circle
              cx="60"
              cy="60"
              r={R}
              className="bar"
              strokeDasharray={C}
              strokeDashoffset={C * (1 - shownScore / 100)}
            />
          </svg>
          <span className="lp-ring-n">
            <b>{shownScore}</b>
            <small>{label}</small>
          </span>
        </div>
        <ul className="lp-reasons">
          {REASONS.map((r, i) => (
            <li key={r.label} className={step > i ? 'is-in' : ''}>
              <span>{r.label}</span>
              <b>+{r.pts}</b>
            </li>
          ))}
        </ul>
      </div>
      <div className="lp-score-scale">
        <span>
          <i className="cold" /> Cold
        </span>
        <span>
          <i className="warm" /> Warm from 45
        </span>
        <span>
          <i className="hot" /> Hot from 75
        </span>
        <span className="you">
          <Sparkles /> You set the points and the lines
        </span>
      </div>
    </div>
  );
};

/** Shown under the call demo in its chapter. */
export const VoiceNote: React.FC = () => (
  <p className="lp-scene-note">
    <UserRound /> Pick the AI’s voice and edit its questions in AI Settings.
  </p>
);
