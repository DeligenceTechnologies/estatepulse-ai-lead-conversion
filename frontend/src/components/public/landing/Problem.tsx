import React from 'react';
import { Inbox, NotebookPen, Repeat, type LucideIcon } from 'lucide-react';
import { Reveal } from './Reveal';

/**
 * The problem, before the product. Every number is quoted from its source:
 *   Pied Piper 2026 Real Estate Lead Handling Effectiveness study, 2,198 phone and
 *   website inquiries to local offices of 21 large brands, June–July 2026, as
 *   reported by Florida Realtors on 13 October 2026: "68% received no response
 *   within 24 hours" and "Just 10% heard from an agent within an hour" (website
 *   inquiries).
 *   NAR 2024 Profile of Home Buyers and Sellers (transactions July 2023 – June
 *   2024), highlights: "Eighty-one percent of recent sellers contacted only one
 *   agent before finding the right agent" and "Most buyers only interviewed one
 *   agent before making a decision".
 * The three pains below map one to one onto the three steps in "How it works".
 */
const PIED_PIPER = {
  label: 'Pied Piper, 2026 Real Estate Lead Handling Effectiveness study',
  href: 'https://www.floridarealtors.org/news-media/news-articles/2026/10/real-estate-inquiries-often-fail-reach-agents',
};
const NAR = {
  label: 'NAR, 2024 Profile of Home Buyers and Sellers',
  href: 'https://nar.realtor/sites/default/files/2024-11/2024-profile-of-home-buyers-and-sellers-highlights-11-04-2024_2.pdf',
};

const STATS = [
  {
    n: '68%',
    text: 'of website inquiries to real estate offices got no reply within 24 hours.',
    source: PIED_PIPER,
  },
  {
    n: '10%',
    text: 'heard back from an agent within the first hour.',
    source: PIED_PIPER,
  },
  {
    n: '81%',
    text: 'of home sellers contacted only one agent before choosing. Most buyers interviewed only one, too.',
    source: NAR,
  },
];

export const PAINS: Array<{ title: string; body: string; Icon: LucideIcon }> = [
  {
    title: 'Leads come in from everywhere',
    body: 'Website forms, sheets, your CRM and ads each land somewhere different. New leads get missed, or entered twice.',
    Icon: Inbox,
  },
  {
    title: 'Follow-up takes many tries',
    body: 'A first call, a text, a voicemail, a callback at 5. Agents who are out at showings can’t keep that up for every lead.',
    Icon: Repeat,
  },
  {
    title: 'What a lead said gets lost',
    body: 'Budget and timeline sit in someone’s notes. The next person asks again, and finding who needs a call back means digging.',
    Icon: NotebookPen,
  },
];

export const Problem: React.FC = () => (
  <section className="lp-section lp-problem" id="problem" aria-labelledby="lp-problem-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head center">
        <span className="lp-eyebrow">The problem</span>
        <h2 id="lp-problem-title" className="lp-h2">
          Leads don’t wait. <em>Most never hear back.</em>
        </h2>
        <p className="lp-lede">
          Someone fills in a form at 9 at night, or while your agents are at a showing. If nobody gets back to them
          soon, they move on, and the first agent they talk to is usually the one they keep.
        </p>
      </Reveal>

      <ul className="lp-stats">
        {STATS.map((s, i) => (
          <Reveal as="li" key={s.n} delay={i * 0.07}>
            <div className="lp-stat">
              <b>{s.n}</b>
              <p>{s.text}</p>
              <a href={s.source.href} target="_blank" rel="noopener noreferrer">
                {s.source.label}
              </a>
            </div>
          </Reveal>
        ))}
      </ul>

      <Reveal className="lp-why">
        <h3>Why it keeps happening</h3>
        <ul>
          {PAINS.map(({ title, body, Icon }) => (
            <li key={title}>
              <span className="ic">
                <Icon />
              </span>
              <div>
                <h4>{title}</h4>
                <p>{body}</p>
              </div>
            </li>
          ))}
        </ul>
      </Reveal>
    </div>
  </section>
);
