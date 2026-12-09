import React, { useEffect, useState } from 'react';
import {
  CalendarCheck,
  Clock3,
  Flame,
  Inbox,
  ListChecks,
  MessageSquareText,
  PhoneCall,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { useSceneSteps } from './motion';

/**
 * One example lead, start to finish, as it would appear on the lead's timeline:
 * arrives, gets a text, gets the AI call, is qualified, scored and booked. Each
 * step is the default behaviour today (text first, call a minute later; Calendly
 * booking makes the host the lead's agent; a hot score alerts Slack). Labelled
 * "Example lead" on the page. Screen readers get one sentence instead.
 */

interface Event {
  time: string;
  Icon: LucideIcon;
  title: string;
  sub?: string;
  chips?: string[];
}

const EVENTS: Event[] = [
  { time: '2:14 PM', Icon: Inbox, title: 'New lead from Google Forms', sub: 'Wants to buy in Austin' },
  {
    time: '2:14 PM',
    Icon: MessageSquareText,
    title: 'Text sent',
    sub: '“Hi Ryan, thanks for reaching out. We’ll give you a quick call in a minute.”',
  },
  { time: '2:15 PM', Icon: PhoneCall, title: 'AI call answered', sub: '3 min 12 s · summary saved' },
  {
    time: '2:18 PM',
    Icon: ListChecks,
    title: 'Qualified on the call',
    chips: ['North Austin', '$600–700K', '4 bed', 'Pre-approved', '1–3 months'],
  },
  { time: '2:18 PM', Icon: Flame, title: 'Scored 85 · Hot', sub: 'Alert posted in Slack' },
  { time: '2:18 PM', Icon: CalendarCheck, title: 'Meeting booked · Tue 10:30 AM', sub: 'With Emily Carter on Calendly' },
];

/** Wait before each event lands (ms). The call step is longest: it "rings" first. */
/** The last wait is for the question to Ask RealtyVA, after the meeting is booked. */
const DELAYS = [450, 1000, 1100, 2700, 1300, 1300, 1500];

const STATUS = ['New', 'New', 'Contacted', 'On a call', 'Qualified', 'Hot', 'Meeting booked'];

/** A call timer that runs fast while the call is "live" (one real second ≈ 40 call seconds). */
const LiveTimer: React.FC = () => {
  const [s, setS] = useState(0);
  useEffect(() => {
    const t = window.setInterval(() => setS((v) => v + 4), 100);
    return () => clearInterval(t);
  }, []);
  return (
    <span className="lp-tl-timer">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </span>
  );
};

const Wave: React.FC = () => (
  <span className="lp-wave" aria-hidden>
    {Array.from({ length: 18 }, (_, i) => (
      <i key={i} style={{ animationDelay: `${-((i * 37) % 11) / 10}s` }} />
    ))}
  </span>
);

export const LeadTimeline: React.FC = () => {
  const { ref, step, cycle } = useSceneSteps(DELAYS, 4800);
  const status = Math.min(step, STATUS.length - 1);
  // Step 3 is the call: shown as ringing/live until the qualification lands.
  const calling = step === 3;

  return (
    <div
      ref={ref}
      className="lp-hscene"
      role="img"
      aria-label="Example: a new lead from Google Forms is texted, called by the AI, qualified, scored hot and booked into a meeting with an agent, all within four minutes. Then someone on the team asks Ask RealtyVA how the call went and gets the answer."
    >
      <div className="lp-win lp-hs-win">
        <div className="lp-win-bar" aria-hidden>
          <i />
          <i />
          <i />
          <span className="url">realtyva.ai/leads</span>
        </div>

        <div className="lp-hs-head">
          <span className="lp-av">RM</span>
          <div className="lp-hs-who">
            <b>Ryan Mitchell</b>
            <small>Buyer · Austin, TX</small>
          </div>
          <span key={`${cycle}-${STATUS[status]}`} className={`lp-hs-status s${status}`}>
            {STATUS[status]}
          </span>
        </div>

        <ol className="lp-tl">
          {EVENTS.map((e, i) => {
            const shown = step > i;
            const live = calling && i === 2;
            return (
              <li key={i} className={`${shown ? 'is-in' : ''} ${live ? 'is-live' : ''}`}>
                <span className="lp-tl-dot">
                  <e.Icon />
                </span>
                <div className="lp-tl-body">
                  <div className="lp-tl-top">
                    <b>{live ? 'AI calling…' : e.title}</b>
                    <span className="lp-tl-time">{e.time}</span>
                  </div>
                  {live ? (
                    <div className="lp-tl-live">
                      <Wave />
                      <LiveTimer key={cycle} />
                    </div>
                  ) : e.chips ? (
                    <div className="lp-tl-chips">
                      {e.chips.map((c, j) => (
                        <span key={c} className="lp-chip" style={{ ['--d' as string]: `${j * 90}ms` }}>
                          {c}
                        </span>
                      ))}
                    </div>
                  ) : (
                    e.sub && <p>{e.sub}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <div className={`lp-hs-float f1 ${step >= 2 ? 'is-in' : ''}`} aria-hidden>
        <Clock3 />
        <span>
          <b>2:14 PM where Ryan is</b>
          <small>Inside calling hours · Central Time</small>
        </span>
      </div>

      <div className={`lp-hs-float f2 lp-hs-ask ${step >= 7 ? 'is-in' : ''}`} aria-hidden>
        <span className="lbl">
          <Sparkles /> Ask RealtyVA
        </span>
        <span className="q">How did Ryan’s call go?</span>
        <span className="a">Pre-approved, $600–700K, North Austin. Meeting Tue 10:30 with Emily Carter, now his agent.</span>
      </div>

      <span className="lp-example-tag">Example lead</span>
    </div>
  );
};
