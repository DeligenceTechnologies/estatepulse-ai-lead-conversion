/**
 * Questions and answers for the FAQ section of the public home page.
 *
 * In the same order as the page: what it is, the lead follow-up, then the
 * assistant, then the rules. Same rule as the rest of it: every answer
 * describes what the product does today, checked in the code. No pricing, trial or refund answers until
 * those are published. Keep the sources answer in step with
 * components/public/landing/integrations.ts.
 */
export interface FaqItem {
  /** Used in element ids, unique within the list. */
  id: string;
  question: string;
  answer: string;
}

export const FAQ_ITEMS: readonly FaqItem[] = [
  {
    id: 'what-is-it',
    question: 'What is RealtyVA?',
    answer:
      'RealtyVA is an AI assistant for real estate teams. When a new lead comes in from your forms, sheets or CRM, it texts them, then calls them inside their calling hours, asks what they are looking for, and books a meeting or transfers the call to an agent. If they don’t answer, it follows up on the steps you set, and stops when they book or opt out. Your team can then ask it about any lead, and approve the texts, emails and bookings it suggests.',
  },
  {
    id: 'lead-sources',
    question: 'How do leads get into RealtyVA?',
    answer:
      'Connect the tools your leads already come through: Google Forms, Tally, Jotform, Google Sheets, Airtable, HubSpot, or a webhook from your website or any other app. You can also add leads by hand. Every lead shows where it came from.',
  },
  {
    id: 'first-contact',
    question: 'How quickly is a new lead contacted?',
    answer:
      'By default a text goes out as soon as the lead arrives and the AI calls about a minute later, as long as it is within calling hours where the lead lives. Otherwise the first contact waits for the next calling window. You can change the steps and timing of the follow-up sequence.',
  },
  {
    id: 'call-questions',
    question: 'What does the AI ask on the call?',
    answer:
      'By default it asks about the area, budget, timeline, number of bedrooms, financing and what is behind the move. You can edit the questions and choose the voice. Every answer and a summary of the call are saved on the lead, and the lead gets a score from 0 to 100 with a hot, warm or cold label.',
  },
  {
    id: 'ai-disclosure',
    question: 'Does the lead know they are talking to an AI?',
    answer:
      'Yes. The default greeting says it is an AI assistant calling on behalf of your business, and the assistant is instructed never to claim to be a person. By default calls are recorded, and the lead hears a notice before the recording starts.',
  },
  {
    id: 'calling-hours',
    question: 'When are calls and texts sent?',
    answer:
      "Automated calls and texts follow each lead's own time zone and are held outside the calling hours for where the lead is. You can add your own quiet hours on top.",
  },
  {
    id: 'texting',
    question: 'What happens when a lead texts back?',
    answer:
      'The AI replies, using what it already knows about the lead and your office. The agent assigned to the lead can take over the conversation at any time, and the AI stays out of it until they hand it back.',
  },
  {
    id: 'booking',
    question: 'Can the AI book meetings?',
    answer:
      'Yes, once Calendly is connected. The AI offers open times from your team’s round-robin event on the call or by text and books the meeting, and the person hosting it becomes the lead’s agent. Cal.com can be connected too, so meetings booked there show up in RealtyVA.',
  },
  {
    id: 'assignment',
    question: 'How does a lead get to an agent?',
    answer:
      'A lead gets an agent when a meeting is booked with that agent, when the AI transfers a call live to an agent who covers the area and is on shift, or when someone on your team assigns it, by hand or by asking Ask RealtyVA. The agent gets an email when a lead is assigned to them.',
  },
  {
    id: 'assistant-acts',
    question: 'Can the assistant change things without asking me?',
    answer:
      'No. Looking things up happens at once, but anything that changes a lead or reaches a person (a text, an email, a booking, an assignment, a status change, pausing outreach) comes as a card that shows exactly what will happen, and nothing happens until you approve it. For more than 10 leads at once you type the number of leads to confirm. Every approved change is logged.',
  },
  {
    id: 'assistant-memory',
    question: 'What does the assistant remember, and who can see it?',
    answer:
      'Four things. Your own memory is private to you and holds only what you asked it to remember, or said yes to when it offered; ask it to show, change or forget anything. Office knowledge, such as the areas you serve and your fees, is shared and is the same list the call and text AI use; an owner approves changes. Lead memory is what each lead told the AI, visible to whoever can see that lead. Your earlier chats are yours alone, and are deleted 90 days after the last message.',
  },
  {
    id: 'assistant-access',
    question: 'Can an agent see every lead through the assistant?',
    answer:
      'Only if their role allows it. The assistant sees what the person asking can see, so an agent limited to their own leads gets answers about their own leads only. Owners choose which roles can use the assistant at all.',
  },
  {
    id: 'assistant-slack',
    question: 'Does the assistant work in Slack?',
    answer:
      'Yes. Each person links their Slack account once, then can message the assistant directly and approve its cards from Slack. Answers in channels are off until an owner turns them on, so office data is not posted where everyone can read it.',
  },
  {
    id: 'opt-out',
    question: 'What happens if a lead asks not to be contacted?',
    answer:
      'A lead who replies STOP to a text is unsubscribed, and a lead who asks on a call not to be contacted again is marked do-not-contact. Automated calls and texts to that number stop.',
  },
  {
    id: 'phone-provider',
    question: 'Do I need my own phone number?',
    answer:
      'Yes. Calls and texts go out through your own Telnyx account, which you connect in Call Assistant. Once it is connected you can buy a number from inside RealtyVA. Numbers and usage are billed to you by Telnyx.',
  },
  {
    id: 'crm',
    question: 'Does it work with my CRM?',
    answer:
      'HubSpot, Airtable and Google Sheets connect today. You can make HubSpot or Airtable your main CRM, and every approved lead is copied there and kept up to date, with contact and buying details edited there coming back to RealtyVA. Follow Up Boss, Typeform and BoldTrail are coming soon.',
  },
];
