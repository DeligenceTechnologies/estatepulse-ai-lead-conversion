import React, { useId, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  BookOpen,
  Brain,
  Check,
  ChevronRight,
  Clock,
  History,
  Loader2,
  MessageSquareText,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserRound,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { LeadFile } from './LeadFile';
import { EASE_OUT, useSceneSteps } from './motion';
import { Reveal } from './Reveal';

/**
 * Memory, the assistant's four layers, each as it works today:
 *   your memory       assistant/my-memory.ts + tools/memory.tools.ts: saved only when the
 *                     user's own message asks, or says yes to memory_offer; no memory screen,
 *                     the user asks in chat; 50 items; never contact details, secrets or lead text
 *   office knowledge  assistant/office-knowledge.ts + knowledge_add: the facts the call and
 *                     text AI answer leads from; a role that cannot edit sends it to an owner
 *   lead memory       telnyx/lead-memory.service.ts + team notes and the timeline
 *   chat memory       recent_chats, compaction (chat-summary.ts), a new chat after 8 hours
 *                     idle (IDLE_NEW_CHAT_MS) with ResumeLastChat, chats deleted after 90 days
 */

const t = { duration: 0.5, ease: EASE_OUT };
const inUp = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, exit: { opacity: 0 } };

const useAnim = (reduce: boolean) => ({ ...(reduce ? { initial: false as const } : inUp), transition: t });

const Saved: React.FC<{ text?: string }> = ({ text = 'Saved to your memory' }) => (
  <span className="lp-mem-saved">
    <Brain />
    {text}
  </span>
);

/** Your memory: asked to remember, offered and accepted, then listed back. */
const MineScene: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([500, 900, 1400, 1100, 1300, 900, 1400, 1100], 4200);
  const anim = useAnim(reduce);
  return (
    <div ref={ref} className="lp-win lp-mem-win" aria-hidden>
      <div className="lp-mem-bar">
        <UserRound />
        <b>Your memory</b>
        <span className="lp-chip">Only you</span>
      </div>
      <div className="lp-mem-thread">
        <AnimatePresence initial={false}>
          {step >= 1 && (
            <motion.div className="lp-ask-q" key={`${cycle}-1`} {...anim}>
              Remember: keep my answers short.
            </motion.div>
          )}
          {step >= 2 && (
            <motion.div key={`${cycle}-2`} {...anim}>
              <Saved />
            </motion.div>
          )}
          {step >= 3 && (
            <motion.div className="lp-ask-q" key={`${cycle}-3`} {...anim}>
              I don’t take showings on Mondays.
            </motion.div>
          )}
          {step >= 4 && (
            <motion.div className="lp-ask-a" key={`${cycle}-4`} {...anim}>
              Noted. Should I remember that you don’t take showings on Mondays?
            </motion.div>
          )}
          {step >= 5 && (
            <motion.div className="lp-ask-q" key={`${cycle}-5`} {...anim}>
              Yes
            </motion.div>
          )}
          {step >= 6 && (
            <motion.div key={`${cycle}-6`} {...anim}>
              <Saved />
            </motion.div>
          )}
          {step >= 7 && (
            <motion.div className="lp-ask-q" key={`${cycle}-7`} {...anim}>
              What do you remember about me?
            </motion.div>
          )}
          {step >= 8 && (
            <motion.div className="lp-ask-a" key={`${cycle}-8`} {...anim}>
              <p>Three things:</p>
              <ol className="lp-mem-list">
                <li>You cover Round Rock and Cedar Park</li>
                <li>You like short answers</li>
                <li>No showings on Mondays</li>
              </ol>
              <small className="lp-mem-hint">Ask me to change or forget any of them.</small>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

const FACTS = [
  { k: 'Areas served', v: 'Austin, Round Rock, Cedar Park' },
  { k: 'Buyer consultation', v: 'Free, 30 minutes, in person or video' },
  { k: 'Lenders we work with', v: 'Hill Country Home Loans, Lakeline Credit Union' },
];

/** Office knowledge: an agent suggests a fact, an owner approves it, everyone answers from it. */
const OfficeScene: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([700, 1000, 1600, 900], 4400);
  const anim = useAnim(reduce);
  const added = step >= 4;
  return (
    <div ref={ref} className="lp-win lp-mem-win" aria-hidden>
      <div className="lp-mem-bar">
        <BookOpen />
        <b>Office knowledge</b>
        <span className="lp-chip">Whole office</span>
      </div>
      <ul className="lp-kb">
        {FACTS.map((f, i) => (
          <li key={f.k} className={i === 0 && added ? 'is-new' : undefined}>
            <span className="k">{f.k}</span>
            <span className="v">
              {f.v}
              {i === 0 && added && <b key={cycle}>, Georgetown</b>}
            </span>
          </li>
        ))}
      </ul>
      <div className="lp-kb-used">
        Used by <span>AI calls</span>
        <span>AI texts</span>
        <span>Ask RealtyVA</span>
      </div>
      <div className="lp-mem-thread short">
        <AnimatePresence initial={false}>
          {step >= 1 && (
            <motion.div className="lp-ask-q" key={`${cycle}-1`} {...anim}>
              We cover Georgetown now too. Add it.
            </motion.div>
          )}
          {step >= 2 && (
            <motion.div className={`lp-approve ${step >= 3 ? 'is-done' : ''}`} key={`${cycle}-2`} {...anim}>
              <div className="lp-approve-top">
                <BookOpen />
                <b>Update “Areas served”?</b>
              </div>
              <p>Austin, Round Rock, Cedar Park, Georgetown</p>
              <div className="lp-approve-btns">
                {step >= 3 ? (
                  <span className="ok">
                    <Check /> Approved by Sam, owner
                  </span>
                ) : (
                  <span className="wait">
                    <Clock /> Sent to an owner to approve
                  </span>
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
};

const CHATS = [
  { title: 'Round Rock buyers this week', when: 'Today' },
  { title: 'Hot leads with no meeting', when: 'Yesterday' },
  { title: 'How many leads last week', when: 'Mon' },
];

/** Chat memory: "the lead from yesterday" found in an earlier chat, and a fresh chat after time away. */
const ChatsScene: React.FC = () => {
  const { ref, step, cycle, reduce } = useSceneSteps([600, 900, 1300, 1300], 4400);
  const anim = useAnim(reduce);
  return (
    <div ref={ref} className="lp-win lp-mem-win" aria-hidden>
      <div className="lp-mem-bar">
        <History />
        <b>Your chats</b>
        <span className="lp-chip">Only you</span>
      </div>
      <div className="lp-chats">
        <ul>
          {CHATS.map((c, i) => (
            <li key={c.title} className={i === 1 && step >= 3 ? 'is-hit' : undefined}>
              <span>{c.title}</span>
              <small>{c.when}</small>
            </li>
          ))}
        </ul>
        <div className="lp-mem-thread short">
          <AnimatePresence initial={false}>
            {step >= 1 && (
              <motion.div className="lp-ask-q" key={`${cycle}-1`} {...anim}>
                Text the lead we talked about yesterday.
              </motion.div>
            )}
            {step >= 2 && (
              <motion.div className={`lp-ask-tool ${step >= 3 ? 'is-done' : ''}`} key={`${cycle}-2`} {...anim}>
                {step >= 3 ? <Check /> : <Loader2 className="lp-spin" />}
                Looking through your earlier chats
              </motion.div>
            )}
            {step >= 3 && (
              <motion.div className="lp-ask-a" key={`${cycle}-3`} {...anim}>
                That’s Ryan Mitchell, from yesterday’s chat about hot leads.
                <div className="lp-src">
                  <span>Your earlier chats</span>
                </div>
              </motion.div>
            )}
            {step >= 4 && (
              <motion.div className="lp-approve" key={`${cycle}-4`} {...anim}>
                <div className="lp-approve-top">
                  <MessageSquareText />
                  <b>Send a text to Ryan Mitchell?</b>
                </div>
                <div className="lp-approve-btns">
                  <span className="yes">Approve</span>
                  <span className="no">Cancel</span>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>
      <div className="lp-chats-foot">
        <Clock />
        <span>
          Back after 8 hours? A fresh chat starts. <b>Continue “Hot leads with no meeting”</b>
        </span>
        <ChevronRight />
      </div>
    </div>
  );
};

interface Layer {
  id: string;
  title: string;
  who: string;
  line: string;
  points: string[];
  Icon: LucideIcon;
  Scene: React.FC;
}

const LAYERS: Layer[] = [
  {
    id: 'lead',
    title: 'Lead memory',
    who: 'Team, per lead',
    line: 'What each lead has told you so far.',
    points: [
      'What a lead says on AI calls and in texts is saved to the lead: their answers, plus a short note of the rest.',
      'Team notes and the full timeline sit alongside them.',
      'The next call picks up where the last one stopped, and the assistant can sum up any lead for you.',
    ],
    Icon: UsersRound,
    Scene: LeadFile,
  },
  {
    id: 'office',
    title: 'Office knowledge',
    who: 'Whole office',
    line: 'Areas, fees, lenders and policies.',
    points: [
      'One list of facts, kept in your AI Agent settings.',
      'The AI that calls and texts your leads answers from the same list.',
      'Agents can suggest a fact in chat. An owner approves it before it’s added.',
      'An answer that used a fact names it, like “Office knowledge: Areas served.”',
    ],
    Icon: BookOpen,
    Scene: OfficeScene,
  },
  {
    id: 'mine',
    title: 'Your memory',
    who: 'Only you',
    line: 'How you work and how you like answers.',
    points: [
      'Say “remember…” (or “yaad rakhna”) and it’s saved at once.',
      'Mention something lasting, like your days off, and it asks before saving it.',
      'Ask what it remembers, and change or forget anything by asking.',
      'Never phone numbers, passwords, or anything from a lead’s messages.',
    ],
    Icon: UserRound,
    Scene: MineScene,
  },
  {
    id: 'chats',
    title: 'Chat memory',
    who: 'Only you',
    line: 'What you asked it before.',
    points: [
      'Ask about “the lead from yesterday” and it finds your earlier chat.',
      'As a chat gets long, it keeps a summary of the older part. You still see every message.',
      'Back after 8 hours? A fresh chat starts, with one link to carry on the last.',
      'Chats are deleted 90 days after the last message. Changes it made stay in the log.',
    ],
    Icon: History,
    Scene: ChatsScene,
  },
];

const RULES: Array<{ text: string; Icon: LucideIcon }> = [
  { text: 'Saved only when you ask, or say yes', Icon: Check },
  { text: 'A lead’s text, a form or a call can never change it', Icon: ShieldCheck },
  { text: 'No lead contact details, passwords or secrets', Icon: ShieldOff },
  { text: 'Forget anything by asking', Icon: Trash2 },
];

export const MemoryLayers: React.FC = () => {
  const [open, setOpen] = useState(LAYERS[0].id);
  const reduce = useReducedMotion();
  const uid = useId();
  const active = LAYERS.find((l) => l.id === open) ?? LAYERS[0];

  return (
    <section className="lp-section lp-memory" id="memory" aria-labelledby="lp-memory-title">
      <div className="lp-wrap">
        <Reveal className="lp-sec-head center">
          <span className="lp-eyebrow">Step 3 · Memory</span>
          <h2 id="lp-memory-title" className="lp-h2">
            It remembers, <em>so nobody asks twice.</em>
          </h2>
          <p className="lp-lede">
            Four kinds of memory, each with clear rules about who sees it and how it gets in. What a lead told the AI is
            there for the whole team. What it knows about you is saved only when you say so.
          </p>
        </Reveal>

        <div className="lp-layers">
          <Reveal className="lp-layer-list">
            {LAYERS.map((l) => {
              const on = l.id === open;
              return (
                <div key={l.id} className={`lp-layer ${on ? 'is-open' : ''}`}>
                  <button
                    type="button"
                    id={`${uid}-${l.id}-btn`}
                    aria-expanded={on}
                    aria-controls={`${uid}-${l.id}-panel`}
                    onClick={() => setOpen(l.id)}
                  >
                    <span className="ic">
                      <l.Icon />
                    </span>
                    <span className="tx">
                      <b>{l.title}</b>
                      <small>{l.line}</small>
                    </span>
                    <span className="who">{l.who}</span>
                  </button>
                  <div
                    id={`${uid}-${l.id}-panel`}
                    role="region"
                    aria-labelledby={`${uid}-${l.id}-btn`}
                    className="lp-layer-body"
                    aria-hidden={!on}
                  >
                    <div>
                      <ul className="lp-ticks">
                        {l.points.map((p) => (
                          <li key={p}>
                            <Check />
                            {p}
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              );
            })}
          </Reveal>

          <Reveal delay={0.06} className="lp-layer-scene lp-chap-scene">
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={active.id}
                initial={reduce ? false : { opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduce ? undefined : { opacity: 0, y: -8 }}
                transition={{ duration: 0.35, ease: EASE_OUT }}
              >
                <active.Scene />
              </motion.div>
            </AnimatePresence>
            <span className="lp-example-tag">Example</span>
          </Reveal>
        </div>

        <Reveal delay={0.05}>
          <p className="lp-mem-rules-lbl">The rules for what it remembers about you</p>
          <ul className="lp-mem-rules">
            {RULES.map(({ text, Icon }) => (
              <li key={text}>
                <Icon />
                {text}
              </li>
            ))}
          </ul>
        </Reveal>
      </div>
    </section>
  );
};
