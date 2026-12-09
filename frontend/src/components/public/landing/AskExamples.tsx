import React from 'react';
import { CalendarCheck, Mail, PhoneCall, Repeat, Sparkles, Users, type LucideIcon } from 'lucide-react';
import { Reveal } from './Reveal';

/**
 * Things to ask, grouped. Each one maps to a tool the assistant has today
 * (backend/src/assistant/tools): lead_search, lead_get, lead_note_add,
 * text_send, outreach_pause, sequence_enroll, meeting_slots, meeting_book,
 * meeting_list, call_list, call_get, lead_messages, email_search, email_send,
 * activity_feed, leads_assign, lead_stats, help_search. Add new ones only as
 * tools arrive.
 */
const GROUPS: Array<{ title: string; Icon: LucideIcon; asks: string[] }> = [
  {
    title: 'Leads',
    Icon: Users,
    asks: ['Which leads have no agent yet?', 'Summarize my newest lead', 'Add a note to Maya: needs a downstairs bedroom'],
  },
  {
    title: 'Follow-up',
    Icon: Repeat,
    asks: ['Text Ryan to ask for a good time', 'Pause outreach for Luis', 'Put this week’s cold leads on the nurture sequence'],
  },
  {
    title: 'Meetings',
    Icon: CalendarCheck,
    asks: ['Find a time for Maya on Thursday', 'Book her for 10:30', 'What meetings are booked this week?'],
  },
  {
    title: 'Calls and texts',
    Icon: PhoneCall,
    asks: ['Summarize the latest AI call', 'Which of my leads did the AI call today?', 'What did Jordan say about financing?'],
  },
  {
    title: 'Email',
    Icon: Mail,
    asks: ['Any new emails from Maya?', 'Reply that Thursday works', 'Email Jordan our buyer guide link'],
  },
  {
    title: 'Your office',
    Icon: Sparkles,
    asks: ['What happened today?', 'Assign the Round Rock leads to Emily', 'Who booked a meeting this week?'],
  },
];

export const AskExamples: React.FC = () => (
  <section className="lp-section lp-asks" id="ask" aria-labelledby="lp-asks-title">
    <div className="lp-wrap">
      <Reveal className="lp-sec-head center">
        <span className="lp-eyebrow">Step 3 · Things to ask</span>
        <h2 id="lp-asks-title" className="lp-h2">
          Hand it the busywork, <em>in your own words.</em>
        </h2>
        <p className="lp-lede">
          No menus to learn. Ask the way you’d ask a colleague. Anything that changes a
          lead waits for your OK.
        </p>
      </Reveal>
      <ul className="lp-ask-groups">
        {GROUPS.map(({ title, Icon, asks }, i) => (
          <Reveal as="li" key={title} delay={(i % 3) * 0.07}>
            <div className="lp-ask-group">
              <h3>
                <Icon />
                {title}
              </h3>
              <ul>
                {asks.map((a) => (
                  <li key={a}>“{a}”</li>
                ))}
              </ul>
            </div>
          </Reveal>
        ))}
      </ul>
    </div>
  </section>
);
