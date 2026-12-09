import React from 'react';
import {
  Ban,
  Bot,
  ClipboardList,
  Clock3,
  Hand,
  KeyRound,
  Lock,
  Mic,
  RefreshCw,
  Settings2,
  UserCheck,
  UsersRound,
  type LucideIcon,
} from 'lucide-react';
import { Reveal } from './Reveal';

type Item = { title: string; body: string; Icon: LucideIcon };

/**
 * How the AI treats your leads, on by default. Each line is what the product
 * does today; the footnote keeps it from reading as a legal guarantee (the Terms
 * say the same). Separation is enforced by the app on every query, so the copy
 * says "kept separate" and does not claim database row-level security.
 */
const WITH_LEADS: Item[] = [
  {
    title: 'Says it’s an AI',
    body: 'The greeting tells every lead they are speaking with an AI assistant, and it never claims to be a person.',
    Icon: Bot,
  },
  {
    title: 'Recording notice',
    body: 'When calls are recorded, the lead hears a notice before the recording starts.',
    Icon: Mic,
  },
  {
    title: 'Their hours, not yours',
    body: 'Calls and texts follow each lead’s own time zone and wait outside calling hours. Add quiet hours of your own on top.',
    Icon: Clock3,
  },
  {
    title: 'STOP means stop',
    body: 'Replying STOP unsubscribes the number at once. Asking on a call not to be contacted marks the lead do-not-contact.',
    Icon: Ban,
  },
  {
    title: 'Consent check for hand-added leads',
    body: 'Leads added by hand without recorded consent wait for someone on your team to approve them before any outreach.',
    Icon: UserCheck,
  },
  {
    title: 'Your data, kept apart',
    body: 'Each organization’s data is kept separate, passwords are hashed, and the keys you give us for your phone provider and mailboxes are encrypted.',
    Icon: Lock,
  },
];

/**
 * The assistant's guardrails, each enforced in code today (backend/src/assistant):
 *   approval      every write tool is a card (assistant-action.service.ts)
 *   role          visibleLeads + the tool's permissions, checked when it runs
 *   freshness     ACTION_STALE when the lead changed after the card was made
 *   bulk          up to MAX_BULK (500); above TYPED_CONFIRM_ABOVE (10) the count is typed
 *   audit         an audit row with actorType "ai" for each executed card; the owner's log
 *   owners        on/off, monthly cap, roles (assistant.use), Slack channel switch
 */
const WITH_ASSISTANT: Item[] = [
  {
    title: 'Nothing changes without your OK',
    body: 'Texts, emails, bookings, assignments and status changes wait on a card that shows exactly what will happen.',
    Icon: Hand,
  },
  {
    title: 'Only what your role allows',
    body: 'It sees the leads you can see, and agents can be limited to their own. Permissions are checked when an action runs.',
    Icon: KeyRound,
  },
  {
    title: 'Checked again before it runs',
    body: 'If the lead changed after the card was made, nothing happens and it asks you to try again.',
    Icon: RefreshCw,
  },
  {
    title: 'Big jobs, done carefully',
    body: 'One card can cover up to 500 leads. Over 10, you type the number to confirm, and you see how each lead went.',
    Icon: UsersRound,
  },
  {
    title: 'A record of everything',
    body: 'Each approved change is logged as made by the assistant for you. Owners can see everything it did.',
    Icon: ClipboardList,
  },
  {
    title: 'Owners set the limits',
    body: 'Turn it on or off, cap the monthly spend, choose which roles can use it, and decide whether it answers in Slack channels.',
    Icon: Settings2,
  },
];

const GROUPS = [
  { title: 'With your leads', sub: 'The AI that texts and calls them', items: WITH_LEADS },
  { title: 'With your records', sub: 'Ask RealtyVA, the assistant', items: WITH_ASSISTANT },
];

export const Safety: React.FC = () => (
  <section className="lp-section lp-safety" id="safety" aria-labelledby="lp-safety-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head center">
        <span className="lp-eyebrow">Safety and control</span>
        <h2 id="lp-safety-title" className="lp-h2">
          Careful with your leads. <em>You stay in charge.</em>
        </h2>
        <p className="lp-lede">
          Calling and texting people comes with rules, and an assistant that can change records needs limits. Both are
          on from day one.
        </p>
      </Reveal>
      <div className="lp-safe-cols">
        {GROUPS.map(({ title, sub, items }, g) => (
          <Reveal key={title} className="lp-safe-col" delay={g * 0.08}>
            <h3>
              {title}
              <small>{sub}</small>
            </h3>
            <ul>
              {items.map(({ title: t, body, Icon }) => (
                <li key={t}>
                  <span className="lp-safe-icon">
                    <Icon />
                  </span>
                  <div>
                    <h4>{t}</h4>
                    <p>{body}</p>
                  </div>
                </li>
              ))}
            </ul>
          </Reveal>
        ))}
      </div>
      <p className="lp-footnote">
        These features help you follow the rules for calling and texting. They are not legal advice, and you stay
        responsible for having permission to contact your leads.
      </p>
    </div>
  </section>
);
