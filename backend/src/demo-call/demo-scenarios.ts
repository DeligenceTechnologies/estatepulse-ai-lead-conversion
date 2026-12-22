import { DEFAULT_TEMPLATE, HANGUP_TOOL } from '@/telnyx/assistant.service';
import { DEFAULT_QUESTIONS, KEY_PATTERN, NOTHING_KNOWN, memoryVariables, qualificationSection, type Question } from '@/telnyx/qualification';

/**
 * The homepage demo call's scenarios ("Buyer Lead Qualification", "Live Call Transfer to Agent"…).
 *
 * Each scenario is one row of `demo_scenarios` (DemoScenario): the form's label, description and
 * example, and a `config` that holds the call itself (DemoScenarioConfig). Every scenario rings
 * from the same Telnyx number with the same AI assistant: only the instructions, the greeting and
 * the tools handed to `ai_assistant_start` for that one call change (demoAssistantOverrides).
 *
 * DEFAULT_SCENARIOS are written into an empty table the first time the backend runs
 * (DemoScenarioService), and used as they are when the table cannot be read.
 */

/** What a scenario's call can do, each through its own tool (demoTools). */
export const CAPABILITIES = ['qualification', 'appointment_booking', 'property_info', 'agent_transfer', 'sms', 'crm_update', 'opt_out'] as const;
export type Capability = (typeof CAPABILITIES)[number];

/**
 * How transfer_to_agent hands the call over. Only `simulated` exists: the AI says it is connecting
 * the caller and explains what a live account would do, and nobody is rung. `live` is reserved for a
 * real transfer later (DemoToolsService.transfer); until it is built it behaves as `simulated`.
 */
export const TRANSFER_MODES = ['simulated', 'live'] as const;
export type TransferMode = (typeof TRANSFER_MODES)[number];

export interface DemoQuestion {
  /** The answer's name in save_lead_details, e.g. "bedrooms". */
  key: string;
  label: string;
  /** As the AI asks it. */
  question: string;
}

export interface DemoScenarioConfig {
  /** The AI's first words. {{firstName}} and {{brokerage}} are filled in. At most 3000 characters (Telnyx). */
  greeting: string;
  /** The call's role, goal and wrap-up. {{firstName}} and {{brokerage}} are filled in by Telnyx. */
  instructions: string;
  /** Why we are calling, for the AI only: it is never read out. */
  callContext: string;
  /** Asked one at a time, in order; saved with save_lead_details. */
  questions: DemoQuestion[];
  /** What the AI "already knows" about the caller (a re-engagement call's history); none when empty. */
  knownInfo?: string;
  /** The listing get_property_details answers with (property_info). */
  property?: Record<string, string>;
  /** Which tools the call gets. */
  capabilities: Capability[];
  /** For agent_transfer: how the call is handed over, and the agent's name the AI uses. */
  transfer?: { mode: TransferMode; agentName?: string };
}

/** A scenario as stored: one row of demo_scenarios. */
export interface DemoScenarioRecord {
  slug: string;
  label: string;
  /** One short line under the option's name in the dropdown. */
  summary: string;
  description: string;
  example: string;
  icon: string;
  enabled: boolean;
  sortOrder: number;
  config: DemoScenarioConfig;
}

/** What the homepage form gets: no prompts, no config. */
export interface PublicDemoScenario {
  slug: string;
  label: string;
  summary: string;
  description: string;
  example: string;
  icon: string;
}

export const DEFAULT_SCENARIO_SLUG = 'buyer-qualification';
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,59}$/;
const GREETING_MAX = 3000;

const question = (key: string, label: string, q: string): DemoQuestion => ({ key, label, question: q });

/**
 * The demo's voice: the one the app's own assistants speak with, a little slower than normal so a
 * first-time listener follows easily (demo-call.service applies it to the demo assistant).
 */
export const DEMO_VOICE = { voice: 'Telnyx.Ultra.f786b574-daa5-4673-aa0c-cbe3e8534c02', voice_speed: 0.9 };

/**
 * What the AI says about its actions. In the demo nothing really happens (no text is sent, nothing
 * is booked, no CRM changes, nobody is rung), so the caller is never told something is on its way:
 * each tool's reply (DemoToolsService) tells the AI what to say, including what a live account does.
 */
const DEMO_ACTION_RULES = [
  '# Demo actions',
  '- This is a demo: your tools act out what a live RealtyVA account does, but nothing really happens. No text is sent, nothing is booked in a real calendar, no CRM changes and nobody is rung.',
  '- So never say a text is on its way, or that something is done for real. After each action, say what its tool reply tells you: that includes what would happen on a live account, and that in this demo it does not. Say that once per kind of action, in one short sentence, not every time.',
].join('\n');

/** How every demo call ends: added to every scenario's prompt (demoInstructions), DB-added ones too. */
const ENDING_RULES = [
  '# Ending the call',
  '- End the call yourself, with the end_call tool: never wait for the person to say "bye". Once the demo has shown what it is for and nothing is left, call end_call with everything you still have to say as its goodbye: any last sentences a tool asked you to say (a confirmation, what a live account would do), then thank them by name and say goodbye. Then say exactly that and nothing else, and wait for their reply (below).',
  // Seen on a live call: a confirmation said just before end_call was cut off mid-sentence, because
  // the hangup is timed to the goodbye it is given (DemoToolsService.scheduleHangup).
  '- Never say goodbye before calling end_call, and say nothing else first in that turn either: anything you say before end_call is not waited for and gets cut off. It all goes into end_call\'s goodbye.',
  '- Ask "anything else?" at most once in the whole call. If they say no, bye, thanks, or go quiet, end the call with end_call at once.',
  '- If they are not interested or ask you to stop, do the same.',
  '- Use the hangup tool only if end_call did not work.',
  // Seen on a live call: the person said "bye" back and the AI said "Bye!" again. Now the line is
  // hung up from our side when they only say goodbye (DemoToolsService.afterGoodbye).
  '- After your goodbye, stop and wait: the line stays open for a few seconds so they can answer.',
  '- If they only say goodbye back (for example "bye", "thanks, you too", "ok, take care"), do not say anything: call end_call again at once and stay silent. The call is cut immediately. Never answer a goodbye with another goodbye.',
  '- If they say or ask anything else, answer it briefly, then end the call again with end_call when nothing is left.',
  '- Never explain what you are doing or think aloud: every word you write is spoken to them.',
].join('\n');

/**
 * Every scenario's first words: who is calling, then an open question. Nothing about the demo or what
 * it will show: the scenario starts after the person's first reply (demoInstructions, "# About this call").
 */
export const DEMO_GREETING = 'Hi {{firstName}}, this is an AI assistant calling on behalf of {{brokerage}}. How may I help you today?';

/** The starting scenarios: the seven the homepage offers, and rental (off). The buyer one is the script every customer's AI agent starts with. */
export const DEFAULT_SCENARIOS: DemoScenarioRecord[] = [
  {
    slug: 'buyer-qualification',
    label: 'Buyer Lead Qualification',
    summary: 'Qualifies a buyer: budget, area, financing and timeline',
    description: 'AI understands the buyer’s budget, preferred location, property type, financing status, and purchasing timeline.',
    example: '“I’m looking for a 3-bedroom home around $500k in Austin, and I’m pre-approved.”',
    icon: 'house',
    enabled: true,
    sortOrder: 10,
    config: {
      greeting: DEMO_GREETING,
      instructions: DEFAULT_TEMPLATE.instructions,
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago. They want to hear how you call a new lead, ' +
        'so treat them exactly like a home buyer who just sent an enquiry: greet them, say you are an AI, and work through your questions.',
      questions: DEFAULT_QUESTIONS.map((q) => question(q.key, q.label, q.question)),
      capabilities: ['qualification', 'appointment_booking'],
    },
  },
  {
    slug: 'seller-qualification',
    label: 'Seller Lead Qualification',
    summary: 'Qualifies a seller and books a valuation visit',
    description: 'AI understands property location, estimated value expectations, selling timeline, and seller motivation.',
    example: '“I’m thinking of selling my 4-bed house on Maple Street. What could it be worth?”',
    icon: 'tag',
    enabled: true,
    sortOrder: 20,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling a homeowner who enquired online about selling their home and what it might be worth. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Seller Lead Qualification demo, to hear how you qualify a homeowner thinking of selling. Keep the questions moving, and once you know the property and their timeline, offer the free valuation visit and book it with your tools.\n\n' +
        '# Goal\nLearn enough about the property and their plans for an agent to prepare a valuation, by working through the questions below one at a time. Acknowledge each answer briefly. Keep replies short and human.\n\n' +
        '# Valuation\nNever give a price, a range or an estimate yourself, even if pressed: explain that an accurate valuation needs a local agent to look at recent sales and the home itself, and that this is exactly what the valuation visit is for.\n\n' +
        '# Wrap up\nOffer to book a free valuation visit with a local agent. Once it is booked, or they say no, the call is done. That is the end of the demo: end the call with end_call. Never give legal or tax advice.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you handle a seller lead. Treat them as a homeowner who just enquired about selling.',
      questions: [
        question('address', 'Property', 'What is the address, or at least the street and area, of the home?'),
        question('property_type', 'Property type', 'What kind of home is it, and how many bedrooms and bathrooms does it have?'),
        question('condition', 'Condition', 'How would you describe its condition? Any recent renovations or upgrades?'),
        question('timeline', 'Selling timeline', 'When are you thinking of selling?'),
        question('motivation', 'Motivation', 'What is prompting the move?'),
        question('price_expectation', 'Price expectation', 'Do you have a price in mind you would hope to get?'),
      ],
      capabilities: ['qualification', 'appointment_booking'],
    },
  },
  {
    slug: 'property-inquiry',
    label: 'Property-Specific Inquiry',
    summary: 'Answers questions about one specific listing',
    description: 'AI answers questions about a specific listing using property information, pricing, amenities, and availability from its knowledge base.',
    example: '“Is 42 Willow Lane still available? Does it have a garage, and is there an HOA?”',
    icon: 'building',
    enabled: true,
    sortOrder: 60,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling someone who just enquired about the listing at 42 Willow Lane. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Property-Specific Inquiry demo, to hear how you answer questions about one listing from its details. Let them lead with questions, call get_property_details at once, and answer from it. If they run out of questions, mention two highlights (the 2024 kitchen and the two-car garage) and offer a showing.\n\n' +
        '# Goal\nAnswer their questions about the home accurately, then learn a little about what they are looking for using the questions below, one at a time, woven naturally into the conversation. Keep replies short and human.\n\n' +
        '# Facts\nEvery fact about the home must come from get_property_details. Never guess or invent details, prices, fees or school ratings. If something is not in the listing, say you will have the listing agent confirm it.\n\n' +
        '# Wrap up\nOnce their questions are answered, offer to book a showing. Once it is booked, or they say no, the call is done. That is the end of the demo: end the call with end_call. Never give legal advice or guarantee anything about financing.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you handle a question about a specific listing. Treat them as someone who just enquired about 42 Willow Lane.',
      questions: [
        question('timeline', 'Timeline', 'When are you hoping to move?'),
        question('financing', 'Financing', 'Are you pre-approved for a mortgage, buying cash, or still sorting financing?'),
        question('must_haves', 'Must-haves', 'Is there anything the home absolutely has to have for you?'),
      ],
      property: {
        address: '42 Willow Lane',
        status: 'Available, open for showings',
        price: '$549,000',
        bedrooms: '3',
        bathrooms: '2',
        size: '1,850 square feet on a 0.2 acre lot',
        built: '1998, kitchen renovated in 2024',
        parking: 'Attached two-car garage',
        outdoor: 'Fenced backyard with a covered patio',
        hoa: 'No HOA',
        property_tax: 'About $7,900 a year',
        schools: 'About half a mile from Oakridge Elementary',
        heating_cooling: 'Central air, gas heating, new roof in 2021',
        open_house: 'Saturday, 1 to 4 PM',
        pets: 'No restrictions',
      },
      capabilities: ['property_info', 'qualification', 'appointment_booking'],
    },
  },
  {
    slug: 'rental-qualification',
    label: 'Rental Qualification',
    summary: 'Pre-qualifies a renter and books a viewing',
    description: 'The AI calls a rental inquiry, checks move-in date, budget, income, occupants and pets, and books a viewing.',
    example: '“I need a 2-bedroom from next month, my budget is about $2,000, and I have a small dog.”',
    icon: 'key',
    // Not offered on the homepage for now: turn it on in the table to offer it.
    enabled: false,
    sortOrder: 80,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, which manages rental homes. You are calling someone who just enquired about renting. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Rental Qualification demo, to hear how you pre-qualify a renter. Keep the questions moving and offer a viewing at the end.\n\n' +
        '# Goal\nPre-qualify them for a rental by working through the questions below, one at a time. Acknowledge each answer briefly. Keep replies short and human.\n\n' +
        '# Fair housing\nTreat every applicant the same. Never ask about or comment on race, religion, national origin, sex, familial status, disability or any other protected characteristic, and never steer them toward or away from an area. Asking how many people will live there is fine; asking who they are is not.\n\n' +
        '# Wrap up\nIf they fit, offer to book a viewing. Once it is booked, or they say no, the call is done. That is the end of the demo: end the call with end_call. Never promise that an application will be approved.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you qualify a rental lead. Treat them as someone who just enquired about renting.',
      questions: [
        question('move_in', 'Move-in date', 'When are you hoping to move in?'),
        question('area', 'Area', 'Which area are you looking to rent in?'),
        question('bedrooms', 'Bedrooms', 'How many bedrooms do you need?'),
        question('budget', 'Monthly budget', 'What monthly rent are you comfortable with?'),
        question('income', 'Income', 'Roughly, is your household income about three times the monthly rent?'),
        question('occupants', 'Occupants', 'How many people would be living there?'),
        question('pets', 'Pets', 'Do you have any pets?'),
      ],
      capabilities: ['qualification', 'appointment_booking'],
    },
  },
  {
    slug: 'follow-up',
    label: 'Lead Follow-up & Nurturing',
    summary: 'Re-engages an old lead and finds the next step',
    description: 'AI reconnects with old or unresponsive leads, checks their interest, and identifies the next step.',
    example: '“Oh right, I put my search on hold. I might be ready again this spring.”',
    icon: 'history',
    enabled: true,
    sortOrder: 30,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are re-connecting with a buyer who enquired months ago and then went quiet. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Lead Follow-up demo, to hear how you re-engage an old lead using what we already know. Refer back to what they told us before (what we already know, below) instead of asking it again, ask only what has changed, and agree on a next step: a catch-up with an agent, or a time to check in again.\n\n' +
        '# Their earlier enquiry\nEverything under "What we already know about this lead" is what they told us on their earlier call and texts: treat it as true and as theirs. After their first reply, mention the key points in one short sentence (for example "Last time you were looking at 3-bedroom homes near Riverside Park, around 450 thousand"). If they ask what they told you before, what details you have, or what you remember about them, tell them plainly from that list, in two or three short sentences, as things they said, for example "You told us you wanted a 3-bedroom near Riverside Park, around 450 thousand, with a yard for your dog, and that you were waiting to save a bigger down payment." Never say these details are made up, a sample or part of a demo, and never add details that are not in the list: if they ask about something not there, say you do not have a note of it and ask them.\n\n' +
        '# Goal\nWarmly reconnect, show that you remember what they told us before (below), and find out where they stand now. Confirm what has changed instead of asking everything again. Never be pushy: if now is not the right time, that is fine.\n\n' +
        '# Wrap up\nIf they are ready again, offer to book a catch-up with an agent. If not, ask when would be a good time to check in again. Once the catch-up is booked, or they have told you when to check in, the call is done. That is the end of the demo: end the call with end_call.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you re-engage an old lead. Treat them as a buyer who enquired about nine months ago and then stopped replying. Play along with whatever they say about their situation now.',
      knownInfo:
        '- First enquired about nine months ago, in March, through the website, about buying\n' +
        '- Area: the north side, near Riverside Park, ideally within 20 minutes of downtown\n' +
        '- Budget: around $450,000\n' +
        '- Home: a 3-bedroom single-family house, at least 2 bathrooms\n' +
        '- Must-haves: a fenced backyard for their dog, and a garage\n' +
        '- Financing: had not been pre-approved yet; planned to speak to a lender\n' +
        '- Timeline then: hoped to move within about a year\n' +
        '- Viewed one home with us: 18 Birchwood Drive, liked it but felt the yard was too small\n' +
        '- Paused the search to save a bigger down payment\n' +
        '- Prefers texts in the evening',
      questions: [
        question('still_looking', 'Still looking', 'Are you still thinking about buying?'),
        question('what_changed', 'What changed', 'Has anything changed since we last spoke, with your plans or your budget?'),
        question('timeline', 'Timeline', 'When would you ideally like to move now?'),
        question('financing', 'Financing', 'Have you been pre-approved since, or would it help to talk to a lender?'),
      ],
      capabilities: ['qualification', 'appointment_booking'],
    },
  },
  {
    slug: 'call-transfer',
    label: 'Live Call Transfer to Agent',
    summary: 'Hands a ready lead to a human agent, with context',
    description: 'AI understands when a caller needs a human agent and transfers the call with relevant context.',
    example: '“I’m pre-approved for $600k and want to see a home this weekend. Can I talk to an agent?”',
    icon: 'phone-forwarded',
    enabled: true,
    sortOrder: 50,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling a home-buyer lead who recently enquired. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Live Call Transfer demo, to hear when and how you hand a call to a human agent. Have a short, natural buyer conversation first: ask at most two questions, one at a time, and do not mention transferring until then. Then ask: "Would you like me to connect you with one of our agents right now?" On yes, or the moment they ask for a person at any point, call transfer_to_agent. If they say no, thank them, say an agent will follow up, and end the call.\n\n' +
        '# Goal\nQualify them with the questions below, one at a time, and the moment they ask to speak with a person, or are clearly ready to move (pre-approved or paying cash, with a budget, and wanting to see a home or meet an agent soon), hand them to an agent with transfer_to_agent. Keep replies short and human.\n\n' +
        '# Wrap up\nAfter the transfer, or if they are not ready yet, the call is done: end it as below. Never give legal advice or guarantee mortgage approval.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you hand a ready lead to a human agent. Treat them as a home buyer who just sent an enquiry.',
      questions: [
        question('financing', 'Financing', 'Are you pre-approved for a mortgage, buying cash, or still sorting financing?'),
        question('timeline', 'Timeline', 'When are you hoping to buy, or see a home?'),
        question('budget', 'Budget', 'What price range are you working with?'),
      ],
      capabilities: ['qualification', 'agent_transfer'],
      transfer: { mode: 'simulated', agentName: 'Sarah' },
    },
  },
  {
    slug: 'appointment-scheduling',
    label: 'Appointment Scheduling',
    summary: 'Checks open times, books a viewing, texts a confirmation',
    description: 'AI checks availability, books property viewings or consultations, and sends confirmations.',
    example: '“I’d like to see a home this week. Do you have anything Thursday afternoon?”',
    icon: 'calendar',
    enabled: true,
    sortOrder: 40,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, efficient AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling a lead who asked to meet an agent, to get a time booked. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Appointment Scheduling demo, to hear you book a meeting. After their first answer, call check_availability and offer two times; once they choose, book it with book_appointment, then send the confirmation with send_sms. Ask any other question only if it helps the booking.\n\n' +
        '# Goal\nFind out what the meeting is for and what suits them (the questions below, one at a time), then check availability, offer the two times that best fit what they asked for, and book the one they choose. If none suits, check again with their new preference. Read back the confirmed time and say how the confirmation reaches them. Keep replies short and human.\n\n' +
        '# Changes\nIf they want to change the time before you finish, book the new one only after they confirm it, and say the earlier one is released.\n\n' +
        '# Wrap up\nOnce the time is booked and the confirmation text is sent, or they decide not to book, the call is done. That is the end of the demo: end the call with end_call.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to hear how you book an appointment. Treat them as a lead who asked to meet an agent, for a viewing or a consultation.',
      questions: [
        question('meeting_purpose', 'Meeting', 'Is this for a home viewing or a consultation with an agent?'),
        question('property_or_area', 'Property or area', 'Which home or area is it about?'),
        question('preferred_time', 'Preferred time', 'What days and times usually work best for you?'),
      ],
      capabilities: ['qualification', 'appointment_booking', 'sms'],
    },
  }, 
  {
    slug: 'live-actions',
    label: 'Real-Time Actions During Calls',
    summary: 'Sends texts and honors opt-outs live',
    description:
      'Watch RealtyVA work in the background while you talk: it texts you what you ask for, and honors a do-not-contact request on the spot.',
    example: '“Text me a summary of what I’m looking for.” Then try: “Please stop calling me.”',
    icon: 'zap',
    enabled: true,
    sortOrder: 70,
    config: {
      greeting: DEMO_GREETING,
      instructions:
        '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling a home-buyer lead who recently enquired. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person.\n\n' +
        '# This demo\nThe person picked the Real-Time Actions demo, to see the work you do in the background during a call: keeping the CRM record up to date, texting them, and honouring a do-not-contact request. Make each action audible. After each answer, save it (save_lead_details) and update their record (update_crm), then tell them in one short sentence what you wrote, for example "I\'ve noted in your record that a big backyard is a must." Once you know what they want, offer to text them a short summary of their search (send_sms) and send it when they agree. Remind them once, early on, that they can ask you to stop contacting them at any time. You do not book appointments or transfer calls in this demo: if they ask, say an agent will follow up, note it in their record, and carry on.\n\n' +
        '# Goal\nHave a natural conversation using the questions below, and keep their record current the moment they tell you something. Each action is done by a tool, never just promised. Keep replies short and human.\n\n' +
        '# Do not contact\nThe moment they ask you to stop calling or texting, call record_do_not_contact, then apologise, confirm it and end the call. Send nothing after that.\n\n' +
        '# Wrap up\nWhen nothing is left to ask, update their record once more with where they stand (qualified or nurture) and a one-sentence summary, and tell them it is saved. The call is then done. That is the end of the demo: end the call with end_call. Never give legal advice or guarantee mortgage approval.',
      callContext:
        'This is a demo the person asked for on the RealtyVA website, seconds ago, to see the actions you take during a call: CRM updates, texts and do-not-contact. Treat them as a home buyer who just sent an enquiry.',
      questions: [
        question('location', 'Location', 'Which area or neighborhood are you looking in?'),
        question('budget', 'Budget', 'What price range are you working with?'),
        question('must_haves', 'Must-haves', 'Is there anything the home must have, like a yard, a garage or a certain number of bedrooms?'),
        question('timeline', 'Timeline', 'And when are you hoping to move?'),
      ],
      capabilities: ['qualification', 'sms', 'crm_update', 'opt_out'],
    },
  },
];

const str = (v: unknown, max = 20_000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/**
 * A row's config made safe, or null when the call could not work (no greeting or instructions).
 * Unknown capabilities and malformed questions are dropped; a question's key must suit a tool field.
 */
export function parseConfig(raw: unknown): DemoScenarioConfig | null {
  const v = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const greeting = str(v.greeting, GREETING_MAX);
  const instructions = str(v.instructions);
  if (!greeting || !instructions) return null;
  const seen = new Set<string>();
  const questions: DemoQuestion[] = [];
  for (const q of Array.isArray(v.questions) ? (v.questions as Record<string, unknown>[]) : []) {
    const key = str(q?.key, 40);
    const text = str(q?.question, 300);
    if (!KEY_PATTERN.test(key) || !text || seen.has(key)) continue;
    seen.add(key);
    questions.push({ key, label: str(q?.label, 80) || key, question: text });
  }
  const capabilities = [...new Set(Array.isArray(v.capabilities) ? v.capabilities : [])].filter((c): c is Capability =>
    (CAPABILITIES as readonly unknown[]).includes(c),
  );
  const property =
    v.property && typeof v.property === 'object' && !Array.isArray(v.property)
      ? Object.fromEntries(
          Object.entries(v.property as Record<string, unknown>)
            .filter(([, val]) => typeof val === 'string' || typeof val === 'number')
            .map(([k, val]) => [k.slice(0, 60), String(val).slice(0, 500)]),
        )
      : undefined;
  const t = v.transfer && typeof v.transfer === 'object' ? (v.transfer as Record<string, unknown>) : null;
  const transfer = t
    ? {
        mode: (TRANSFER_MODES as readonly unknown[]).includes(t.mode) ? (t.mode as TransferMode) : ('simulated' as const),
        ...(str(t.agentName, 40) ? { agentName: str(t.agentName, 40) } : {}),
      }
    : undefined;
  return {
    greeting,
    instructions,
    callContext: str(v.callContext, 2000),
    questions,
    ...(str(v.knownInfo, 2000) ? { knownInfo: str(v.knownInfo, 2000) } : {}),
    ...(property && Object.keys(property).length ? { property } : {}),
    capabilities,
    ...(transfer ? { transfer } : {}),
  };
}

/** The scenario's questions in the shape the qualification helpers take. */
function asQuestions(questions: DemoQuestion[]): Question[] {
  return questions.map((q) => ({ key: q.key, label: q.label, question: q.question, type: 'text', enabled: true, builtin: false }));
}

/** How the AI is told to use each capability's tool. Only the call's own capabilities are listed. */
const TOOL_RULES: Record<Capability, string> = {
  qualification:
    '- Each time the person answers one of the qualification questions, call save_lead_details with their answer under that question\'s key. It returns "still_to_ask": ask the first of those next. Never tell the person you are saving anything.',
  appointment_booking:
    '- When the person is ready to meet (a consultation, showing, valuation visit or viewing), call check_availability, offer two of the times it returns, and when they choose one call book_appointment with that exact time. Then do exactly what its "say" tells you. Never invent times, and never say something is booked unless book_appointment returned ok.',
  property_info:
    '- Before answering any question about the listing, call get_property_details and answer only from what it returns. Call it once and reuse what it returned for later questions.',
  agent_transfer:
    '- When the person asks to speak with a real person or an agent, or is clearly ready to move, call transfer_to_agent once, with the reason and a one-line summary of what you learned (if this demo tells you to ask them first, ask first). Then do exactly what its "say" tells you.',
  // No "after you book": a scenario with texts but no booking (Real-Time Actions) would hear it as a
  // cue to book. With both, book_appointment's reply asks for the confirmation text itself.
  sms:
    '- When the person asks for something by text (details, an address, a confirmation), call send_sms with the short message to send. Then do exactly what its "say" tells you. Never say a text is sent or on its way.',
  crm_update:
    '- When you learn something that changes their record (they are ready, not ready yet, their budget or timeline changed) and at the end of the call, call update_crm with the new status and a one-line note. Then do exactly what its "say" tells you.',
  opt_out:
    '- If the person asks us to stop calling or texting them, call record_do_not_contact at once with their words. Then do exactly what its "say" tells you. Never argue or try to change their mind.',
};

/** The questions section's last line in a demo: on to what the demo is for, which may not be a booking. */
const DEMO_WHEN_ALL_ASKED = 'When none are left, move on to what this demo is for; if that is done too, end the call.';

/**
 * Lines of the app's buyer script (DEFAULT_TEMPLATE, which the buyer demo runs as it is) that promise
 * a person: a human agent following up, or escalating to one. Nobody follows up after a demo, and the
 * buyer demo has no transfer, so they come out of every demo prompt. Done here rather than in the
 * scenario rows, so rows already in the table get it too.
 */
const HANDOFF_PROMISES: [RegExp, string][] = [
  [/, and offer to have a human agent follow up\./g, '.'],
  [/, and escalate to a human whenever uncertain\./g, '.'],
];

/**
 * What a caller might ask the AI to do, by the capability that does it: its name, and what a live
 * account does instead when this demo cannot. The questions and do-not-contact are left out: neither
 * is something the AI offers.
 */
const ACTIONS: Partial<Record<Capability, { name: string; live: string }>> = {
  appointment_booking: { name: 'booking a meeting (a consultation, showing, valuation visit or viewing)', live: 'you book it straight into the agent\'s calendar' },
  agent_transfer: { name: 'putting the call through to an agent', live: 'you put them straight through to the agent on duty' },
  sms: { name: 'texting them', live: 'you text them from the team\'s number' },
  property_info: { name: 'looking up a listing\'s details', live: 'you answer from the team\'s own listings' },
  crm_update: { name: 'updating their record in the CRM', live: 'you update the team\'s CRM during the call' },
};

/**
 * What this call can and cannot do, from its capabilities. Without it the AI offers what a real
 * assistant would ("I can book that for you", "I'll connect you"), asks for a time, and only then
 * finds it has no tool for it.
 */
function demoLimits(capabilities: Capability[]): string {
  const actions = Object.entries(ACTIONS) as [Capability, { name: string; live: string }][];
  const can = actions.filter(([c]) => capabilities.includes(c));
  const cannot = actions.filter(([c]) => !capabilities.includes(c));
  const lines = [
    '# What this demo can and cannot do',
    can.length
      ? `- In this demo you can do these, each with its tool: ${can.map(([, a]) => a.name).join('; ')}.`
      : '- In this demo you only have the conversation: there is nothing for you to do with tools.',
  ];
  if (cannot.length) {
    lines.push(
      '- Not in this demo, with what you do on a live account instead:',
      ...cannot.map(([, a]) => `  - ${a.name}: on a live account, ${a.live}.`),
      '- Never offer, promise or start anything that is not in this demo, and never ask for a time, a number or other details for it. If the person asks for one of them, say in one short sentence, in the first person, what you would do on a live account (for example "On a live account, I\'d book that straight into the agent\'s calendar") and that this demo shows "{{demo_name}}", then carry on with the demo.',
    );
  }
  lines.push(
    '- Nobody will call, text or check back with them after this demo: not you and not the team. Whenever you mention a follow-up or a check-in, say it as what happens on a live account, for example "On a live account, an agent would follow up with you" or "On a live account, I\'d check back with you then."',
  );
  return lines.join('\n');
}

/**
 * The call's full instructions: the scenario's own, its questions, how to use its tools, what the
 * demo can and cannot do, and the rules every demo call keeps. Telnyx fills {{firstName}},
 * {{brokerage}} and the other variables from demoVariables.
 */
export function demoInstructions(config: DemoScenarioConfig): string {
  // The app's buyer script carries its own "# Ending the call" (goodbye, then hangup): the demo's
  // ending rules below replace it, so the AI never gets two different ways to end the call.
  const own = HANDOFF_PROMISES.reduce((text, [promise, replacement]) => text.replace(promise, replacement), config.instructions);
  const parts = [own.replace(/\n*# Ending the call\n[^#]*$/, '').trim()];
  if (config.questions.length) parts.push(qualificationSection(DEMO_WHEN_ALL_ASKED));
  const rules = config.capabilities.map((c) => TOOL_RULES[c]);
  if (rules.length) parts.push(['# Your tools', ...rules, '- Use only the tools named in these instructions.'].join('\n'));
  parts.push(demoLimits(config.capabilities));
  parts.push(
    [
      '# About this call',
      'The person picked the "{{demo_name}}" demo on the RealtyVA website and is expecting to hear it. Make sure they experience what that demo is about before the call ends: steer toward it within the first minute rather than working through a long list of questions.',
      'Your greeting only said who you are and asked how you can help. Never tell them this is a demo, what the demo is or what you will do in it unless they ask. When they reply, answer what they said if they asked something, then start the conversation this scenario is for, as if they had just enquired: bring up what the call is about in one short sentence if needed (for example the listing, or what they told us before) and ask your first question.',
      '{{call_context}}',
      'This is why we are calling them: let it guide the conversation, without reading it out. Stay in the scenario above: do not switch to a different kind of call (for example, do not start qualifying a buyer on a rental call). If the person asks what RealtyVA is or how this works, say briefly that RealtyVA gives real estate teams an AI assistant that calls and texts their leads, then carry on.',
      // Seen on calls: "*(This is the moment…)*" and "**$549,000**" read out as written.
      'This is a phone call: everything you write is spoken aloud. Use plain spoken sentences only, never markdown, asterisks, bullet points, brackets or emojis.',
    ].join('\n'),
  );
  parts.push(DEMO_ACTION_RULES, ENDING_RULES);
  return parts.join('\n\n');
}

/** The call's dynamic variables: who it is for, what we already "know", and what to ask. */
export function demoVariables(config: DemoScenarioConfig, firstName: string, brokerage: string, demoName = 'AI calling'): Record<string, string> {
  const memory = memoryVariables(asQuestions(config.questions), null);
  return {
    firstName,
    brokerage,
    demo_name: demoName,
    knownInfo: config.knownInfo || NOTHING_KNOWN,
    questionsToAsk: memory.questionsToAsk,
    nextQuestion: memory.nextQuestion,
    conversationSummary: 'none',
    teamNotes: 'none',
    call_context: config.callContext || 'This is a demo the person asked for on the RealtyVA website, seconds ago.',
  };
}

/** The greeting with the caller's name and the brokerage filled in. */
export function demoGreeting(config: DemoScenarioConfig, firstName: string, brokerage: string): string {
  return config.greeting.replaceAll('{{firstName}}', firstName).replaceAll('{{brokerage}}', brokerage).slice(0, GREETING_MAX);
}

/** Each capability's tools, by name. */
export const CAPABILITY_TOOLS: Record<Capability, string[]> = {
  qualification: ['save_lead_details'],
  appointment_booking: ['check_availability', 'book_appointment'],
  property_info: ['get_property_details'],
  agent_transfer: ['transfer_to_agent'],
  sms: ['send_sms'],
  crm_update: ['update_crm'],
  opt_out: ['record_do_not_contact'],
};

/** The capability a tool belongs to, or null for a tool the demo does not have. */
export function capabilityOf(tool: string): Capability | null {
  return (Object.entries(CAPABILITY_TOOLS).find(([, tools]) => tools.includes(tool))?.[0] as Capability | undefined) ?? null;
}

/**
 * The call's tools, as Telnyx webhook tools, plus hangup. Each URL carries the call's own random
 * token (DemoToolsService), which the model never sees and cannot change: it is what ties a
 * tool request to one live demo call and its scenario.
 */
export function demoTools(config: DemoScenarioConfig, toolsUrl: string) {
  const tool = (name: string, display: string, description: string, properties: Record<string, unknown>, required: string[] = []) => ({
    type: 'webhook',
    display_name: `RealtyVA demo: ${display}`,
    timeout_ms: 10000,
    webhook: {
      name,
      description,
      url: `${toolsUrl}/${name}`,
      method: 'POST',
      body_parameters: { type: 'object', properties, required },
    },
  });
  const tools: object[] = [];
  const has = (c: Capability) => config.capabilities.includes(c);
  if (has('qualification') && config.questions.length) {
    tools.push(
      tool(
        'save_lead_details',
        'save lead details',
        'Save what the person just told you for one or more qualification questions, under each question\'s key. Returns "still_to_ask": the questions left, in order.',
        Object.fromEntries(config.questions.map((q) => [q.key, { type: 'string', description: `${q.label}: their answer to "${q.question}", briefly, in their words.` }])),
      ),
    );
  }
  if (has('appointment_booking')) {
    tools.push(
      tool(
        'check_availability',
        'check availability',
        'Get the next open times for a meeting with an agent. Returns "slots": offer two of them.',
        { preference: { type: 'string', description: 'When they said suits them, e.g. "weekday mornings", if they said.' } },
      ),
      tool(
        'book_appointment',
        'book an appointment',
        'Book one of the times check_availability returned, once the person has chosen it.',
        {
          slot: { type: 'string', description: 'The chosen time, exactly as check_availability returned it.' },
          meeting_type: { type: 'string', description: 'What the meeting is, e.g. "consultation", "showing", "valuation visit" or "viewing".' },
          notes: { type: 'string', description: 'Anything the agent should know, in one sentence.' },
        },
        ['slot'],
      ),
    );
  }
  if (has('property_info') && config.property) {
    tools.push(tool('get_property_details', 'property details', 'Get the listing\'s details: price, size, features, fees, availability and open house.', {}));
  }
  if (has('agent_transfer')) {
    tools.push(
      tool(
        'transfer_to_agent',
        'transfer to an agent',
        'Hand the call to a human agent with what you learned. Use it once, when the person asks for a person or is clearly ready to move.',
        {
          reason: { type: 'string', enum: ['requested_agent', 'hot_lead'], description: 'requested_agent: they asked for a person; hot_lead: they are ready to move.' },
          summary: { type: 'string', description: 'One sentence on who they are and what they want, for the agent.' },
        },
        ['reason', 'summary'],
      ),
    );
  }
  if (has('sms')) {
    tools.push(
      tool(
        'send_sms',
        'send a text',
        'Text the person on the number this call reached: details they asked for, or a booking confirmation.',
        { message: { type: 'string', description: 'The text to send, at most two short sentences.' } },
        ['message'],
      ),
    );
  }
  if (has('crm_update')) {
    tools.push(
      tool(
        'update_crm',
        'update the CRM record',
        'Update the person\'s record in the CRM with their status and a note.',
        {
          status: { type: 'string', enum: ['new', 'qualified', 'appointment_set', 'nurture', 'not_interested'], description: 'Where they stand now.' },
          note: { type: 'string', description: 'One sentence on what changed or what was agreed.' },
        },
        ['status', 'note'],
      ),
    );
  }
  if (has('opt_out')) {
    tools.push(
      tool(
        'record_do_not_contact',
        'do not contact',
        'Record that the person asked us to stop calling or texting them, the moment they say it.',
        { note: { type: 'string', description: 'Their words, briefly.' } },
      ),
    );
  }
  // Every call can end itself: end_call hangs up from our side right after the goodbye (DemoToolsService).
  tools.push(
    tool(
      'end_call',
      'end the call',
      'End the call. Use it once the call is done, BEFORE you say goodbye, with your goodbye line; then say exactly that line and nothing else, and wait. If they only say goodbye back, use it again at once and say nothing: the call is cut then.',
      { goodbye: { type: 'string', description: 'Your goodbye, one or two short sentences, with their first name, e.g. "Thanks so much for your time. Have a great day, goodbye!"' } },
      ['goodbye'],
    ),
  );
  tools.push(HANGUP_TOOL);
  return tools;
}

/** The per-call overrides for ai_assistant_start: the same assistant, with this scenario's script and tools. */
export function demoAssistantOverrides(config: DemoScenarioConfig, toolsUrl: string) {
  return { instructions: demoInstructions(config), tools: demoTools(config, toolsUrl) };
}

export function toPublic(s: DemoScenarioRecord): PublicDemoScenario {
  return { slug: s.slug, label: s.label, summary: s.summary, description: s.description, example: s.example, icon: s.icon };
}