import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowUp,
  CalendarCheck,
  Check,
  Inbox,
  LayoutDashboard,
  Loader2,
  MessageSquareText,
  Mic,
  PhoneCall,
  Plug,
  Repeat,
  Search,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { EASE_OUT, useSceneSteps } from './motion';

/** The app's own left menu, shortened (Sidebar.tsx). */
const MENU: Array<{ label: string; Icon: LucideIcon; on?: boolean }> = [
  { label: 'Ask RealtyVA', Icon: Sparkles, on: true },
  { label: 'Dashboard', Icon: LayoutDashboard },
  { label: 'All Leads', Icon: Users },
  { label: 'Conversations', Icon: Inbox },
  { label: 'AI Calls', Icon: PhoneCall },
  { label: 'Follow-ups', Icon: Repeat },
  { label: 'Appointments', Icon: CalendarCheck },
  { label: 'Integrations', Icon: Plug },
];

const HOT = [
  { name: 'Ryan Mitchell', score: 85, note: 'Called Tuesday' },
  { name: 'Maya Chen', score: 81, note: 'Texted yesterday' },
  { name: 'Luis Ortega', score: 77, note: 'Missed 2 calls' },
];

/** Events in the Activity panel's own words (assistant-activity.service.ts). */
const EVENTS = [
  { who: 'Maya Chen', what: 'asked for a callback', at: '9:12 AM', tone: 'good' },
  { who: 'Jordan Lee', what: 'booked a meeting with Emily Carter', at: '8:47 AM', tone: 'good' },
  { who: 'Sam Patel', what: 'asked not to be contacted', at: '8:20 AM', tone: 'bad' },
];

const t = { duration: 0.5, ease: EASE_OUT };
const inUp = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0 } };

/**
 * Step 3: Ask RealtyVA’s home page as it looks in the app (left menu, the chat,
 * the Activity panel), playing one example. A question, the look-up, an answer
 * with its sources, a request to act, the card that waits in "Needs you", the
 * approval, and later a reply landing in the activity. Coded, made-up leads.
 */
export const AskApp: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([700, 900, 1300, 1900, 1100, 1700, 1400], 4200);
  const anim = { ...(reduce ? { initial: false as const } : inUp), transition: t };
  const waiting = step === 5;

  return (
    <div ref={ref} className="lp-app" aria-hidden>
      <div className="lp-win lp-app-win">
        <div className="lp-win-bar">
          <i />
          <i />
          <i />
          <span className="url">realtyva.ai · Ask RealtyVA</span>
        </div>
        <div className="lp-app-grid">
          <nav className="lp-app-side">
            {MENU.map(({ label, Icon, on }) => (
              <span key={label} className={on ? 'is-on' : undefined}>
                <Icon />
                {label}
              </span>
            ))}
          </nav>

          <div className="lp-app-chat">
            <div className="lp-app-thread">
              <div className="lp-app-hello">
                <b>Good morning, Emily.</b>
                <span>Ask about your leads, calls and team.</span>
              </div>
              <AnimatePresence initial={false}>
                {step >= 1 && (
                  <motion.div className="lp-ask-q" key={`${cycle}-q1`} {...anim}>
                    Which hot leads still have no meeting booked?
                  </motion.div>
                )}
                {step >= 2 && (
                  <motion.div className={`lp-ask-tool ${step >= 3 ? 'is-done' : ''}`} key={`${cycle}-tool`} {...anim}>
                    {step >= 3 ? <Check /> : <Loader2 className="lp-spin" />}
                    <Search />
                    {step >= 3 ? 'Searched leads · Looked up meetings' : 'Searching leads…'}
                  </motion.div>
                )}
                {step >= 3 && (
                  <motion.div className="lp-ask-a" key={`${cycle}-a1`} {...anim}>
                    <p>Three hot leads have no meeting yet:</p>
                    <ul>
                      {HOT.map((l, i) => (
                        <motion.li
                          key={l.name}
                          initial={reduce ? false : { opacity: 0, x: -8 }}
                          animate={{ opacity: 1, x: 0 }}
                          transition={{ ...t, delay: 0.1 + i * 0.08 }}
                        >
                          <b>{l.name}</b>
                          <span className="lp-score-pill">{l.score}</span>
                          <small>{l.note}</small>
                        </motion.li>
                      ))}
                    </ul>
                    <div className="lp-src">
                      <span>Lead records</span>
                      <span>Calendar</span>
                    </div>
                  </motion.div>
                )}
                {step >= 4 && (
                  <motion.div className="lp-ask-q" key={`${cycle}-q2`} {...anim}>
                    Text each of them to ask for a good time.
                  </motion.div>
                )}
                {step >= 5 && (
                  <motion.div className={`lp-approve ${step >= 6 ? 'is-done' : ''}`} key={`${cycle}-card`} {...anim}>
                    <div className="lp-approve-top">
                      <MessageSquareText />
                      <b>{step >= 6 ? 'Sent 3 texts' : 'Send 3 texts?'}</b>
                    </div>
                    <p>“Hi Ryan, it’s Oakline Realty. When’s a good time for a quick call this week?”</p>
                    <div className="lp-approve-btns">
                      {step >= 6 ? (
                        <span className="ok">
                          <Check /> Approved by you
                        </span>
                      ) : (
                        <>
                          <span className="yes">Approve</span>
                          <span className="no">Cancel</span>
                        </>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <div className="lp-app-composer">
              <span>Ask anything…</span>
              <Mic />
              <i>
                <ArrowUp />
              </i>
            </div>
          </div>

          <aside className="lp-app-act">
            <h4>Needs you</h4>
            <div className={`lp-app-need ${waiting ? 'is-on' : ''}`}>
              {waiting ? (
                <>
                  <MessageSquareText />
                  <span>
                    <b>Send 3 texts?</b>
                    <small>Waiting for your OK</small>
                  </span>
                </>
              ) : (
                <small>Nothing waiting on you</small>
              )}
            </div>
            <h4>Today</h4>
            <ul className="lp-app-events">
              <AnimatePresence initial={false}>
                {step >= 7 && (
                  <motion.li
                    key={`${cycle}-reply`}
                    className="tone-good is-new"
                    initial={reduce ? false : { opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0 }}
                    transition={t}
                  >
                    <span>
                      <b>Ryan Mitchell</b> replied and is talking with the AI
                    </span>
                    <small>Just now</small>
                  </motion.li>
                )}
              </AnimatePresence>
              {EVENTS.map((e) => (
                <li key={e.who} className={`tone-${e.tone}`}>
                  <span>
                    <b>{e.who}</b> {e.what}
                  </span>
                  <small>{e.at}</small>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </div>
  );
};
