import { LEGAL_ENTITY, type LegalDocument } from './legal';

const { productName, companyName, contactEmail, postalAddress } = LEGAL_ENTITY;

/**
 * Privacy Policy shown at /privacy.
 *
 * A draft written from what the product stores and sends today. It needs legal
 * review before it is relied on, and must be updated when that behaviour changes
 * (for example if analytics or a new provider is added).
 */
export const PRIVACY: LegalDocument = {
  title: 'Privacy Policy',
  intro: `This policy explains what personal information ${companyName} ("we" or "us") handles when you use ${productName} (the "Service"), and what we do with it.`,
  sections: [
    {
      id: 'who-we-are',
      heading: 'Who we are',
      body: [`${productName} is provided by ${companyName}, ${postalAddress}. You can reach us about privacy at ${contactEmail}.`],
    },
    {
      id: 'whose-information',
      heading: 'Whose information this covers',
      body: [
        'The Service handles information about these groups of people:',
        [
          'Account users: the owners and agents who sign in to the Service.',
          'Leads: the people our customers contact through the Service.',
          'People who contact us: anyone who sends us a message, books a demo or asks for a demo call from our website.',
          'Website visitors: anyone who opens a page of our website or the Service.',
        ],
        'For leads, the customer decides who is contacted and why, and we handle that information on the customer’s behalf and on their instructions. If you were contacted by a business using the Service and have a question or request about your information, please contact that business first. We will help them respond.',
      ],
    },
    {
      id: 'what-we-collect',
      heading: 'What we collect',
      body: [
        'About account users:',
        [
          'name, email address, phone number, and the name and time zone of your organization;',
          'your password, stored in hashed form;',
          'the browser and device of each sign-in session (not its IP address);',
          'working details an owner sets for agents, such as territories, working hours and lead capacity;',
          'what you ask Ask RealtyVA, its answers, and anything you ask it to remember;',
          'if you link your Slack account, the link between your Slack user and your RealtyVA account, with the Slack name and email shown for it;',
          'if your organization subscribes to a paid plan, the plan and its billing status. Card details are collected by our payment provider; we do not receive or store full card numbers.',
        ],
        'About leads, as provided by the customer or collected during contact:',
        [
          'contact details such as name, email address and phone number;',
          'details of what they are looking for, such as budget, financing, location and timeline, and the answers they give to qualification questions;',
          'where the lead came from, including any campaign tags sent with the form;',
          'records of calls and text messages, including call recordings where recording is switched on, transcripts, AI-written summaries and details extracted from them;',
          'consent and do-not-contact status.',
        ],
        'About people who contact us through our website:',
        [
          'what your message is about, your name, email address and message, and your company and phone number if you give them;',
          'if you book a demo, the name, email address and answers you enter on the booking page;',
          'if you ask for a demo call, the name, email address, phone number and company name you enter, whether the call was placed and answered and how long it lasted, and the call itself, which runs through our telephony provider (currently Telnyx) and may be kept there, including what was said.',
        ],
        'About website visitors:',
        [
          'which pages are opened, the site you came from and any campaign tags in the link, your device type, browser, operating system and time zone, and whether you were signed in. We count visitors without cookies and without your network (IP) address: your browser makes a random code each day and keeps it in its local storage, and we keep only a scrambled form of that code, which cannot be linked to you or to another day;',
          'to protect the Service, requests that look like misuse, such as failed sign-ins, password-reset requests, requests blocked by rate limits and attempts to reach pages that do not exist for scanning, with the browser details and, for sign-in and password-reset requests, the email address entered. We do not keep the network (IP) address for this.',
        ],
        'We also store the credentials you give us for connected services, such as your telephony provider. These are stored encrypted.',
      ],
    },
    {
      id: 'how-we-use-it',
      heading: 'How we use it',
      body: [
        [
          'to provide the Service: receiving leads, placing calls and sending texts for the customer, qualifying leads, booking meetings and passing leads to agents;',
          'to answer questions in Ask RealtyVA and carry out the tasks a user approves;',
          'to sign you in and keep accounts secure;',
          'to send service emails, such as email verification, password resets, lead assignments and summaries;',
          'to answer messages sent through our website, place the demo calls people ask for and hold the demos people book;',
          'to fix problems, prevent abuse and meet legal obligations.',
        ],
        'We do not sell personal information.',
      ],
    },
    {
      id: 'service-providers',
      heading: 'Service providers',
      body: [
        'We share information with providers only as needed to run the Service:',
        [
          'Telephony and voice AI: calls, text messages and the AI voice assistant that speaks to leads run through the customer’s own telephony provider account (currently Telnyx). Call recordings, transcripts and the office knowledge the AI uses are held with that provider.',
          'AI models: to answer questions in Ask RealtyVA, we send the question and the account and lead details needed to answer it to an AI model provider (currently Anthropic or OpenAI).',
          'Payments: our payment provider (currently Stripe) processes subscription payments.',
          'Scheduling: demos booked from our website are scheduled through Calendly.',
          'Email delivery: a provider that sends our service emails.',
          'Hosting and database: providers that host the Service and store its data.',
          'Connected services: any form, spreadsheet, CRM, calendar, Slack workspace or mailbox a customer chooses to connect receives or sends the information needed for that connection.',
        ],
        'We may also disclose information where the law requires it.',
        'These providers may store and process information outside Canada, including in the United States and India. While it is there, it is subject to the laws of that country, and the authorities there may be able to access it.',
      ],
    },
    {
      id: 'retention',
      heading: 'How long we keep it',
      body: [
        'We keep account and lead information while the organization’s account is open, so the Service can work. An owner can ask us to delete their organization and its data by contacting us.',
        'Recordings and conversation history held with the telephony provider are also subject to that provider’s settings and retention rules.',
        'Messages sent through our website and demo-call requests are kept so we can answer them and follow up. You can ask us to delete yours at any time.',
        'Website visit counts and the security log described above are deleted after 180 days.',
      ],
    },
    {
      id: 'cookies',
      heading: 'Cookies and local storage',
      body: [
        'We use a sign-in cookie to keep you signed in. Your browser’s local storage remembers display preferences, such as light or dark mode, and keeps a copy of recent account data, such as leads and conversations, so the app loads quickly. That copy is removed when you sign out or your session ends. On a shared computer, always sign out when you finish.',
        'We do not use advertising or tracking cookies. Visits to our website are counted without cookies: your browser keeps a random code for the day in its local storage, as described above.',
        'The site loads its fonts from Google Fonts, so your browser makes a request to Google when a page loads.',
      ],
    },
    {
      id: 'security',
      heading: 'Security',
      body: [
        'Each organization’s data is kept separate from every other organization’s, passwords are hashed, and credentials for connected services are encrypted. No system is perfectly secure, so we cannot guarantee security, but we work to protect the information we hold.',
      ],
    },
    {
      id: 'your-rights',
      heading: 'Your choices and rights',
      body: [
        'Depending on where you live, you may have the right to ask for a copy of your personal information, to have it corrected or deleted, or to object to how it is used. Contact us to make a request.',
        'If you are not satisfied with our answer, you can complain to the Office of the Privacy Commissioner of Canada, or to the privacy regulator where you live.',
        'If you are a lead, you can stop text messages at any time by replying STOP, and you can tell the caller on any call that you do not want to be contacted again.',
      ],
    },
    {
      id: 'changes',
      heading: 'Changes to this policy',
      body: [
        'We may update this policy as the Service changes. When we do, we will change the "Last updated" date on this page, and for significant changes we will tell account owners.',
      ],
    },
    {
      id: 'contact',
      heading: 'Contact',
      body: [`Questions or requests about privacy can be sent to ${contactEmail}, or by mail to ${companyName}, ${postalAddress}.`],
    },
  ],
};
