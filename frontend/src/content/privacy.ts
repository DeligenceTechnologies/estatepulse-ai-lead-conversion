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
        'If you connect a Google account (Google Sheets, Google Forms or Gmail), the Google user data we access and what we do with it is described in "Google user data" below. That section takes precedence over the rest of this policy for Google user data.',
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
        'Google user data is used only as described in "Google user data" below: to provide the features you use, never for advertising and never to train AI models.',
      ],
    },
    {
      id: 'service-providers',
      heading: 'Service providers',
      body: [
        'We share information with providers only as needed to run the Service:',
        [
          'Telephony and voice AI: calls, text messages and the AI voice assistant that speaks to leads run through the customer’s own telephony provider account (currently Telnyx). Call recordings, transcripts and the office knowledge the AI uses are held with that provider.',
          'AI models: to answer questions in Ask RealtyVA, we send the question and the account and lead details needed to answer it to an AI model provider (currently Anthropic or OpenAI). We use these providers through their business APIs, under terms that do not let them use what we send to train their models.',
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
      id: 'google-user-data',
      heading: 'Google user data',
      body: [
        `This section explains how ${productName} accesses, uses, stores, shares and deletes data it receives from Google APIs ("Google user data") when you connect a Google account. You choose whether to connect one; nothing is accessed until you approve it on Google’s consent screen.`,
        `${productName}’s use and transfer of information received from Google APIs to any other app will adhere to the Google API Services User Data Policy (https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.`,
        'What we access, and why:',
        [
          'Your Google account’s email address and account ID (the openid and email permissions), to show which Google account is connected and to tell several connected accounts apart.',
          'Google Sheets (access only to the Google Drive files you choose, the drive.file permission): the title, tab names and cell values of the spreadsheet you choose in Google’s file picker, so its rows can be imported as leads and kept up to date when you sync. We cannot open any other file in your Google Drive. We only read the spreadsheet, and we never change, add to or delete anything in it.',
          'Google Forms (access only to the Google Drive files you choose, the drive.file permission): the title and questions of the form you choose in Google’s file picker, so you can match each question to a lead field, and the responses submitted to that form, so each response can be added as a lead. We cannot open any other file in your Google Drive. We never change a form or its responses.',
          'Gmail (read-only access, plus permission to send): the labels in your mailbox, and the emails in the one label you choose for lead import, so each lead email (for example a notification from a property portal or your website’s contact form) can be added as a lead. When you use Ask RealtyVA with your mailbox, it searches and reads the emails your request is about, and it sends or replies to an email only after you approve that exact email on a confirmation card. We never delete, archive, label or otherwise change your emails, and we do not create drafts.',
        ],
        'How we use it:',
        [
          'Only to provide and improve the features you use in the Service, as listed above. A lead imported from Google Sheets, Google Forms or Gmail becomes a lead in your organization’s account and is then handled like any other lead you add, including being contacted through your organization’s telephony account when your organization uses those features.',
          'We do not use Google user data for advertising, including retargeting, personalized or interest-based ads, and we do not sell it.',
          'We do not use Google user data to develop, improve or train generalized artificial intelligence or machine learning models, and we do not let our providers do so.',
          'We do not use Google user data to determine creditworthiness or for lending purposes.',
        ],
        'Who we share it with:',
        [
          'People in your organization: leads imported from Google appear in your organization’s account, where your team can see them. A connected Gmail mailbox can only be read or sent from by the person who connected it, not by anyone else in the organization.',
          'AI model provider (currently Anthropic or OpenAI): only when you ask Ask RealtyVA something that needs it, we send the relevant content, such as an email you asked it to read or summarize, or the details of an imported lead, so it can answer you or carry out the task you approved. The provider processes it on our behalf to return the answer, under terms that do not let it use the data to train its models.',
          'Telephony provider (currently Telnyx, through your organization’s own account): when your organization calls or texts a lead, including one imported from Google, the lead’s name, phone number and the lead details the AI voice assistant needs for the call (such as what the lead is looking for, which for a lead taken from an email can include a short excerpt of it) are sent to that provider to place the call or message.',
          'Slack: if you have linked your Slack account and use Ask RealtyVA in Slack, its answers, which can include content from an email you asked about, are posted to your direct messages with RealtyVA in your Slack workspace.',
          'Infrastructure providers: our servers, database and integration service, which runs on our own servers (the open-source tool Nango) and holds the Google access tokens, are hosted by Amazon Web Services. They store and process data only to run the Service for us.',
          'We do not transfer Google user data to anyone else, except where the law requires it, to protect against fraud, abuse or security threats, or as part of a merger, acquisition or sale of assets, with notice to you.',
        ],
        'Human access: our staff do not read your Google user data, except with your permission for a specific item (for example when you ask us for help with it), when needed for security purposes such as investigating abuse, or to comply with the law.',
        'How we store and protect it:',
        [
          'Google access and refresh tokens are stored encrypted in our integration service and are used only on our servers to call Google’s APIs, with one exception: when you choose a file from Google Drive, your browser receives a short-lived access token so that Google’s file picker can open. That token works only for the files you choose with RealtyVA and your account’s email address, is given only to the person who connected the account, and is not stored in the browser. Refresh tokens and Gmail access are never sent to your browser.',
          'Imported leads are stored in our database with the rest of your organization’s account data, kept separate from other organizations’ data, and sent over encrypted (HTTPS) connections.',
          'Emails Ask RealtyVA reads for you are kept only as part of that conversation’s history.',
        ],
        'How long we keep it, and how to delete it:',
        [
          'Disconnect at any time: on the Lead Integrations page, open Google Sheets, Google Forms or Gmail and choose Disconnect for the account. We then delete the stored Google tokens, stop reading from that account, and revoke RealtyVA’s access at Google unless another of your RealtyVA connections still uses the same Google account. You can also remove RealtyVA’s access at any time from your Google Account at https://myaccount.google.com/permissions.',
          'Leads already imported stay in your account as your organization’s records until you delete them, or until your organization’s account is deleted.',
          'Ask RealtyVA conversations, including any email content in them, are deleted automatically 90 days after their last message, or earlier when you delete the conversation.',
          `To have Google user data or your organization’s data deleted, email ${contactEmail}. We will delete it within 30 days, except where the law requires us to keep it.`,
        ],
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
        'Each organization’s data is kept separate from every other organization’s, passwords are hashed, credentials for connected services are encrypted, and data is sent over encrypted (HTTPS) connections. No system is perfectly secure, so we cannot guarantee security, but we work to protect the information we hold.',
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
