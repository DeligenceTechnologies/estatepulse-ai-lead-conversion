/*
 * Dummy data for the admin panel. Everything is generated from a fixed seed,
 * so every reload shows the same numbers and screenshots stay stable.
 * Nothing here is real customer data.
 */

let s = 20261210;
const rnd = () => {
  s = (s * 1664525 + 1013904223) % 4294967296;
  return s / 4294967296;
};
const int = (a: number, b: number) => Math.floor(a + rnd() * (b - a + 1));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
const weighted = <T,>(xs: readonly (readonly [T, number])[]): T => {
  const total = xs.reduce((n, [, w]) => n + w, 0);
  let r = rnd() * total;
  for (const [x, w] of xs) if ((r -= w) <= 0) return x;
  return xs[0][0];
};

export const NOW = new Date('2026-12-10T10:30:00Z');
const DAY = 86_400_000;
const daysAgo = (d: number, h = int(0, 23), m = int(0, 59)) => new Date(NOW.getTime() - d * DAY - h * 3_600_000 - m * 60_000).toISOString();

/* ------------------------------------------------------------------ plans */

export type Plan = 'FREE' | 'STARTER' | 'PROFESSIONAL' | 'BUSINESS';
export const PLANS: Record<Plan, {name: string; monthly: number; seats: number; leads: number; aiCredits: number}> = {
  FREE: {name: 'Free', monthly: 0, seats: 1, leads: 100, aiCredits: 200},
  STARTER: {name: 'Starter', monthly: 99, seats: 3, leads: 1_000, aiCredits: 2_000},
  PROFESSIONAL: {name: 'Professional', monthly: 249, seats: 10, leads: 5_000, aiCredits: 10_000},
  BUSINESS: {name: 'Business', monthly: 499, seats: 25, leads: 25_000, aiCredits: 50_000},
};
export const PLAN_ORDER: Plan[] = ['FREE', 'STARTER', 'PROFESSIONAL', 'BUSINESS'];

/* ------------------------------------------------------------------ people */

const FIRST = ['Aarav', 'Sarah', 'David', 'Priya', 'Michael', 'Emily', 'Rohan', 'Jessica', 'Daniel', 'Ananya', 'Chris', 'Olivia', 'Marcus', 'Neha', 'James', 'Sofia', 'Kabir', 'Hannah', 'Ethan', 'Isha', 'Ryan', 'Grace', 'Vikram', 'Megan', 'Lucas', 'Aisha', 'Noah', 'Chloe', 'Arjun', 'Mia', 'Tyler', 'Zoe', 'Karan', 'Laura', 'Owen', 'Riya'];
const LAST = ['Patel', 'Johnson', 'Miller', 'Sharma', 'Brown', 'Garcia', 'Mehta', 'Wilson', 'Davis', 'Kapoor', 'Martinez', 'Anderson', 'Reddy', 'Thomas', 'Lee', 'Nair', 'Walker', 'Clark', 'Singh', 'Lewis', 'Hall', 'Young', 'Iyer', 'King', 'Wright', 'Lopez', 'Hill', 'Gupta', 'Scott', 'Green'];
const personName = () => `${pick(FIRST)} ${pick(LAST)}`;
const emailOf = (name: string, domain: string) => `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@${domain}`;

/* ------------------------------------------------------------ organizations */

const BROKERAGES = ['Harbor Point Realty', 'Summit Key Homes', 'BlueStone Properties', 'Oakline Realty Group', 'Coastal Nest Realtors', 'Metro Gate Homes', 'Pinecrest Estates', 'Urban Roots Realty', 'Golden Mile Brokers', 'Lakeside Living Co.', 'Redwood & Rowe', 'Northstar Home Team', 'Cedar Lane Realty', 'Skyline Residential', 'Brightdoor Realty', 'Maple & Main Homes', 'Prime Acre Partners', 'Silver Birch Realty', 'Keystone Home Group', 'Riverbend Realtors', 'Westwind Properties', 'Crescent Bay Homes', 'Ironwood Realty', 'Sunset Ridge Agents', 'Hearthstone Realty', 'Bayview Home Pros', 'Willow Creek Realty', 'Granite Peak Homes', 'Evergreen Doorstep', 'Atlas Realty Co.', 'Copperfield Homes', 'Juniper Realty', 'Horizon Line Homes', 'Magnolia Key Realty', 'Foxglove Properties', 'Stonebridge Realty', 'Tidewater Homes', 'Aspen Grove Realty', 'Parkside Partners', 'Lighthouse Realty'];
const MARKETS = ['Austin, TX', 'Denver, CO', 'Phoenix, AZ', 'Tampa, FL', 'Seattle, WA', 'Charlotte, NC', 'Nashville, TN', 'San Diego, CA', 'Atlanta, GA', 'Raleigh, NC', 'Boise, ID', 'Columbus, OH', 'Dallas, TX', 'Orlando, FL'];

export type OrgStatus = 'active' | 'trialing' | 'past_due' | 'canceled' | 'suspended';
export type Integration = 'Google Sheets' | 'Google Forms' | 'Gmail' | 'HubSpot' | 'Airtable' | 'Typeform' | 'Tally' | 'Telnyx' | 'Slack' | 'Google Calendar' | 'Webhook' | 'Follow Up Boss';

export interface Organization {
  id: string;
  name: string;
  domain: string;
  market: string;
  owner: string;
  ownerEmail: string;
  plan: Plan;
  interval: 'MONTHLY' | 'YEARLY';
  status: OrgStatus;
  mrr: number;
  seats: number;
  seatLimit: number;
  leads: number;
  leadsThisMonth: number;
  conversion: number;
  aiCreditsUsed: number;
  aiCreditsLimit: number;
  smsThisMonth: number;
  callsThisMonth: number;
  integrations: Integration[];
  health: number;
  createdAt: string;
  lastActiveAt: string;
  renewsAt: string;
  trialEndsAt?: string;
}

const ALL_INTEGRATIONS: Integration[] = ['Google Sheets', 'Google Forms', 'Gmail', 'HubSpot', 'Airtable', 'Typeform', 'Tally', 'Telnyx', 'Slack', 'Google Calendar', 'Webhook', 'Follow Up Boss'];

export const organizations: Organization[] = BROKERAGES.map((name, i) => {
  const plan = weighted<Plan>([
    ['FREE', 6],
    ['STARTER', 12],
    ['PROFESSIONAL', 14],
    ['BUSINESS', 6],
  ]);
  const status: OrgStatus = plan === 'FREE' ? weighted([['active', 8], ['trialing', 4], ['suspended', 1]]) : weighted([['active', 22], ['trialing', 3], ['past_due', 3], ['canceled', 2]]);
  const interval = plan !== 'FREE' && rnd() < 0.3 ? 'YEARLY' : 'MONTHLY';
  const p = PLANS[plan];
  const price = interval === 'YEARLY' ? Math.round(p.monthly * 0.83) : p.monthly;
  const owner = personName();
  const domain = name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z]+/g, '') + '.com';
  const seats = Math.max(1, Math.min(p.seats, int(1, p.seats)));
  const leads = int(Math.round(p.leads * 0.08), Math.round(p.leads * 0.9));
  const created = int(8, 420);
  const integ = [...ALL_INTEGRATIONS].sort(() => rnd() - 0.5).slice(0, plan === 'FREE' ? int(0, 2) : int(2, 6));
  return {
    id: `org_${(1000 + i * 37).toString(36)}${i}`,
    name,
    domain,
    market: pick(MARKETS),
    owner,
    ownerEmail: emailOf(owner, domain),
    plan,
    interval,
    status,
    mrr: status === 'canceled' || status === 'trialing' || status === 'suspended' ? 0 : price,
    seats,
    seatLimit: p.seats,
    leads,
    leadsThisMonth: Math.round(leads * (0.06 + rnd() * 0.14)),
    conversion: Math.round((4 + rnd() * 18) * 10) / 10,
    aiCreditsUsed: int(Math.round(p.aiCredits * 0.1), Math.round(p.aiCredits * 1.05)),
    aiCreditsLimit: p.aiCredits,
    smsThisMonth: plan === 'FREE' ? int(0, 40) : int(120, 4200),
    callsThisMonth: plan === 'FREE' ? 0 : int(10, 640),
    integrations: integ,
    health: status === 'past_due' ? int(28, 55) : status === 'canceled' ? int(5, 30) : int(58, 99),
    createdAt: daysAgo(created),
    lastActiveAt: daysAgo(status === 'canceled' ? int(20, 60) : rnd() < 0.7 ? 0 : int(1, 9)),
    renewsAt: new Date(NOW.getTime() + int(1, 30) * DAY).toISOString(),
    trialEndsAt: status === 'trialing' ? new Date(NOW.getTime() + int(1, 14) * DAY).toISOString() : undefined,
  };
});

export const orgById = (id: string) => organizations.find((o) => o.id === id);

/* ------------------------------------------------------------------- users */

export type Role = 'Owner' | 'Admin' | 'Agent' | 'Viewer';
export type UserStatus = 'active' | 'invited' | 'suspended';
export interface User {
  id: string;
  name: string;
  email: string;
  orgId: string;
  orgName: string;
  role: Role;
  status: UserStatus;
  twoFactor: boolean;
  signIn: 'Email' | 'Google';
  leadsAssigned: number;
  createdAt: string;
  lastActiveAt: string;
}

export const users: User[] = organizations.flatMap((o) =>
  Array.from({length: o.seats}, (_, k) => {
    const name = k === 0 ? o.owner : personName();
    const status: UserStatus = k === 0 ? 'active' : weighted([['active', 14], ['invited', 3], ['suspended', 1]]);
    return {
      id: `usr_${o.id.slice(4)}${k}`,
      name,
      email: k === 0 ? o.ownerEmail : emailOf(name, o.domain),
      orgId: o.id,
      orgName: o.name,
      role: k === 0 ? 'Owner' : weighted<Role>([['Admin', 2], ['Agent', 7], ['Viewer', 1]]),
      status,
      twoFactor: rnd() < 0.46,
      signIn: rnd() < 0.55 ? 'Google' : 'Email',
      leadsAssigned: status === 'active' ? int(0, Math.round(o.leads / o.seats)) : 0,
      createdAt: daysAgo(int(1, 300)),
      lastActiveAt: status === 'invited' ? '' : daysAgo(rnd() < 0.6 ? 0 : int(1, 30)),
    };
  }),
);

/* ------------------------------------------------------------------- leads */

export type LeadStatus = 'new' | 'contacting' | 'engaged' | 'follow_up' | 'interested' | 'appointment_booked' | 'not_interested' | 'unresponsive' | 'closed';
export const LEAD_STATUSES: {key: LeadStatus; label: string}[] = [
  {key: 'new', label: 'New'},
  {key: 'contacting', label: 'Contacting'},
  {key: 'engaged', label: 'Engaged'},
  {key: 'follow_up', label: 'Follow-up'},
  {key: 'interested', label: 'Interested'},
  {key: 'appointment_booked', label: 'Appointment'},
  {key: 'closed', label: 'Closed'},
  {key: 'not_interested', label: 'Not interested'},
  {key: 'unresponsive', label: 'Unresponsive'},
];
export const LEAD_SOURCES = ['Google Sheets', 'Webhook', 'Google Forms', 'HubSpot', 'File upload', 'Typeform', 'Airtable', 'Tally'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export type Temperature = 'hot' | 'warm' | 'cold';

export interface Lead {
  id: string;
  name: string;
  phone: string;
  email: string;
  orgId: string;
  orgName: string;
  source: LeadSource;
  status: LeadStatus;
  temperature: Temperature;
  score: number;
  intent: string;
  budget: string;
  agent: string;
  createdAt: string;
  lastTouchAt: string;
}

const INTENTS = ['Buy · 3bd single family', 'Sell · townhouse', 'Buy · first home', 'Rent → buy', 'Investment duplex', 'Downsize · condo', 'Relocation · 4bd', 'Sell & buy combo', 'Land lot', 'Luxury listing'];
const activeOrgs = organizations.filter((o) => o.status !== 'canceled');
export const leads: Lead[] = Array.from({length: 180}, (_, i) => {
  const o = pick(activeOrgs);
  const name = personName();
  const status = weighted<LeadStatus>([
    ['new', 14],
    ['contacting', 16],
    ['engaged', 12],
    ['follow_up', 10],
    ['interested', 8],
    ['appointment_booked', 7],
    ['closed', 4],
    ['not_interested', 6],
    ['unresponsive', 7],
  ]);
  const score = int(12, 98);
  const agents = users.filter((u) => u.orgId === o.id && u.status === 'active');
  const created = int(0, 45);
  return {
    id: `ld_${(48000 + i * 7).toString(36)}`,
    name,
    phone: `+1 (${int(201, 989)}) ${int(200, 989)}-${int(1000, 9999)}`,
    email: emailOf(name, pick(['gmail.com', 'yahoo.com', 'outlook.com', 'icloud.com'])),
    orgId: o.id,
    orgName: o.name,
    source: weighted<LeadSource>([
      ['Google Sheets', 26],
      ['Webhook', 20],
      ['Google Forms', 14],
      ['HubSpot', 12],
      ['File upload', 10],
      ['Typeform', 8],
      ['Airtable', 6],
      ['Tally', 4],
    ]),
    status,
    temperature: (score > 72 ? 'hot' : score > 40 ? 'warm' : 'cold') as Temperature,
    score,
    intent: pick(INTENTS),
    budget: `$${int(28, 140) * 5}k`,
    agent: agents.length ? pick(agents).name : o.owner,
    createdAt: daysAgo(created),
    lastTouchAt: daysAgo(Math.max(0, created - int(0, created))),
  };
}).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

/* ------------------------------------------------------------ time series */

export const months = Array.from({length: 12}, (_, i) => {
  const d = new Date(Date.UTC(2026, i, 1));
  return d.toLocaleString('en-US', {month: 'short', timeZone: 'UTC'});
});

/** MRR movement per month: the line ends at the live MRR so the tiles agree. */
export const currentMrr = organizations.reduce((n, o) => n + o.mrr, 0);
export const mrrSeries = (() => {
  const out: {month: string; mrr: number; newMrr: number; expansion: number; churn: number}[] = [];
  let m = Math.round(currentMrr * 0.38);
  for (let i = 0; i < 12; i++) {
    const target = i === 11 ? currentMrr : Math.round(currentMrr * (0.38 + (0.62 * (i + 1)) / 12 + (rnd() - 0.5) * 0.04));
    const churn = Math.round(m * (0.02 + rnd() * 0.03));
    const expansion = Math.round(Math.max(0, (target - m + churn) * (0.25 + rnd() * 0.15)));
    const newMrr = Math.max(0, target - m + churn - expansion);
    out.push({month: months[i], mrr: target, newMrr, expansion, churn});
    m = target;
  }
  return out;
})();

export const days30 = Array.from({length: 30}, (_, i) => {
  const d = new Date(NOW.getTime() - (29 - i) * DAY);
  return d.toISOString().slice(0, 10);
});

/** Leads created per day, split by the top sources (rest folds into Other). */
export const leadsDaily = days30.map((date, i) => {
  const weekday = new Date(date).getUTCDay();
  const base = (weekday === 0 || weekday === 6 ? 0.72 : 1) * (1 + i * 0.012);
  return {
    date,
    'Google Sheets': Math.round((210 + rnd() * 60) * base),
    Webhook: Math.round((150 + rnd() * 55) * base),
    'Google Forms': Math.round((95 + rnd() * 40) * base),
    Other: Math.round((140 + rnd() * 50) * base),
  };
});

export const signupsDaily = days30.map((date) => ({date, signups: int(0, 4), trials: int(0, 3)}));

export const messagingDaily = days30.map((date, i) => {
  const sent = Math.round((5200 + i * 60) * (0.85 + rnd() * 0.3));
  const failed = Math.round(sent * (0.008 + rnd() * 0.02));
  const calls = Math.round((610 + i * 6) * (0.8 + rnd() * 0.35));
  return {
    date,
    smsSent: sent,
    smsDelivered: sent - failed - Math.round(sent * 0.01),
    smsFailed: failed,
    replies: Math.round(sent * (0.17 + rnd() * 0.05)),
    calls,
    callMinutes: Math.round(calls * (2.1 + rnd() * 1.2)),
    emails: Math.round((900 + i * 15) * (0.8 + rnd() * 0.4)),
    optOuts: int(4, 26),
  };
});

export const aiDaily = days30.map((date, i) => {
  const claudeIn = Math.round((3.2 + i * 0.05 + rnd()) * 1_000_000);
  const openaiIn = Math.round((1.4 + rnd() * 0.6 - i * 0.01) * 1_000_000);
  const conversations = Math.round((1800 + i * 28) * (0.85 + rnd() * 0.3));
  return {
    date,
    claudeTokens: claudeIn,
    openaiTokens: openaiIn,
    conversations,
    toolCalls: Math.round(conversations * (1.6 + rnd() * 0.5)),
    approvals: Math.round(conversations * (0.06 + rnd() * 0.03)),
    cost: Math.round(claudeIn * 0.000006 * 100 + openaiIn * 0.000004 * 100) / 100,
    p95: Math.round(2400 + rnd() * 1600),
  };
});

/* ------------------------------------------------------------ integrations */

export type HealthState = 'operational' | 'degraded' | 'outage';
export interface IntegrationHealth {
  name: Integration;
  category: 'Lead source' | 'Messaging' | 'CRM' | 'Calendar' | 'Email' | 'Team';
  via: 'Nango' | 'Direct' | 'Webhook';
  connections: number;
  errors24h: number;
  syncs24h: number;
  successRate: number;
  p95ms: number;
  state: HealthState;
  lastIncident?: string;
  scopes?: string[];
}

export const integrationHealth: IntegrationHealth[] = (
  [
    ['Google Sheets', 'Lead source', 'Nango', ['spreadsheets.readonly', 'openid', 'userinfo.email']],
    ['Google Forms', 'Lead source', 'Nango', ['forms.body.readonly', 'forms.responses.readonly']],
    ['Gmail', 'Email', 'Nango', ['gmail.readonly', 'gmail.send']],
    ['HubSpot', 'CRM', 'Nango', ['crm.objects.contacts.read', 'crm.objects.contacts.write']],
    ['Airtable', 'CRM', 'Nango', ['data.records:read', 'data.records:write']],
    ['Follow Up Boss', 'CRM', 'Direct', undefined],
    ['Typeform', 'Lead source', 'Nango', ['responses:read', 'forms:read']],
    ['Tally', 'Lead source', 'Webhook', undefined],
    ['Webhook', 'Lead source', 'Webhook', undefined],
    ['Telnyx', 'Messaging', 'Direct', undefined],
    ['Slack', 'Team', 'Direct', ['chat:write', 'commands']],
    ['Google Calendar', 'Calendar', 'Nango', ['calendar.events']],
  ] as const
).map(([name, category, via, scopes]) => {
  const connections = organizations.filter((o) => o.integrations.includes(name)).length + int(2, 14);
  const state: HealthState = name === 'HubSpot' ? 'degraded' : 'operational';
  const errors = state === 'degraded' ? int(40, 90) : int(0, 9);
  const syncs = connections * int(60, 140);
  return {
    name,
    category,
    via,
    connections,
    errors24h: errors,
    syncs24h: syncs,
    successRate: Math.round((1 - errors / syncs) * 10000) / 100,
    p95ms: state === 'degraded' ? int(2800, 4200) : int(220, 1300),
    state,
    lastIncident: state === 'degraded' ? 'HubSpot API 429s since 08:12 UTC — retries backing off' : undefined,
    scopes: scopes ? [...scopes] : undefined,
  };
});

export interface SyncRun {
  id: string;
  integration: Integration;
  orgName: string;
  trigger: 'schedule' | 'webhook' | 'manual';
  status: 'success' | 'failed' | 'running' | 'partial';
  records: number;
  durationMs: number;
  at: string;
  error?: string;
}
export const syncRuns: SyncRun[] = Array.from({length: 40}, (_, i) => {
  const ih = pick(integrationHealth.filter((x) => x.via !== 'Webhook'));
  const status: SyncRun['status'] = i < 2 ? 'running' : ih.state === 'degraded' ? weighted<SyncRun['status']>([['failed', 3], ['partial', 2], ['success', 4]]) : weighted<SyncRun['status']>([['success', 18], ['partial', 1], ['failed', 1]]);
  return {
    id: `run_${(900000 + i * 131).toString(36)}`,
    integration: ih.name,
    orgName: pick(activeOrgs).name,
    trigger: weighted([['schedule', 6], ['webhook', 3], ['manual', 1]]),
    status,
    records: status === 'failed' ? 0 : int(0, 240),
    durationMs: int(300, 18_000),
    at: new Date(NOW.getTime() - i * int(3, 11) * 60_000).toISOString(),
    error: status === 'failed' ? pick(['429 Too Many Requests', 'invalid_grant: token revoked by user', 'Sheet not found (404)', 'Timeout after 30s']) : undefined,
  };
});

/* ----------------------------------------------------------------- system */

export const services: {name: string; detail: string; state: HealthState; uptime: number; latency: string}[] = [
  {name: 'API', detail: 'NestJS · 4 pods', state: 'operational', uptime: 99.98, latency: '84 ms p95'},
  {name: 'Job queue', detail: 'BullMQ · 1,284 waiting', state: 'operational', uptime: 99.95, latency: '1.8 s lag'},
  {name: 'PostgreSQL', detail: 'Primary + 1 replica', state: 'operational', uptime: 100, latency: '6 ms p95'},
  {name: 'Nango', detail: 'Self-hosted · 214 connections', state: 'operational', uptime: 99.91, latency: '310 ms p95'},
  {name: 'Telnyx SMS & voice', detail: '38 numbers', state: 'operational', uptime: 99.97, latency: '1.2 s delivery'},
  {name: 'AWS SES', detail: 'us-east-1', state: 'operational', uptime: 99.99, latency: '0.4% bounce'},
  {name: 'Stripe webhooks', detail: '0 retries pending', state: 'operational', uptime: 100, latency: '220 ms'},
  {name: 'HubSpot sync', detail: 'Rate-limited', state: 'degraded', uptime: 98.7, latency: '3.6 s p95'},
];

/* ---------------------------------------------------------------- billing */

export type InvoiceStatus = 'paid' | 'open' | 'failed' | 'refunded';
export interface Invoice {
  id: string;
  number: string;
  orgId: string;
  orgName: string;
  plan: Plan;
  amount: number;
  status: InvoiceStatus;
  issuedAt: string;
  method: string;
}
const paying = organizations.filter((o) => o.plan !== 'FREE');
export const invoices: Invoice[] = Array.from({length: 64}, (_, i) => {
  const o = pick(paying);
  const status: InvoiceStatus = o.status === 'past_due' && rnd() < 0.6 ? 'failed' : weighted([['paid', 30], ['open', 2], ['failed', 1], ['refunded', 1]]);
  return {
    id: `in_${(77000 + i * 53).toString(36)}`,
    number: `RVA-${String(4120 - i).padStart(5, '0')}`,
    orgId: o.id,
    orgName: o.name,
    plan: o.plan,
    amount: o.interval === 'YEARLY' ? Math.round(PLANS[o.plan].monthly * 0.83 * 12) : PLANS[o.plan].monthly,
    status,
    issuedAt: daysAgo(Math.floor(i * 1.4)),
    method: `${pick(['Visa', 'Mastercard', 'Amex'])} •••• ${int(1000, 9999)}`,
  };
});

/* ---------------------------------------------------------------- support */

export type TicketStatus = 'open' | 'pending' | 'resolved';
export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export interface Ticket {
  id: string;
  subject: string;
  topic: 'Billing' | 'Integrations' | 'SMS & calls' | 'AI assistant' | 'Account' | 'Bug';
  orgName: string;
  from: string;
  email: string;
  status: TicketStatus;
  priority: Priority;
  createdAt: string;
  updatedAt: string;
  thread: {from: 'customer' | 'admin'; author: string; body: string; at: string}[];
}
const TICKETS: [string, Ticket['topic'], Priority, string][] = [
  ['Google Sheet stopped importing new rows', 'Integrations', 'high', 'Since yesterday new rows in our lead sheet are not showing up in RealtyVA. Nothing changed on our side except we renamed a column.'],
  ['Card declined but we updated it', 'Billing', 'urgent', 'We got a payment failed email but the new card is already saved. Please retry the charge, our SMS is paused.'],
  ['Texts show as undelivered to T-Mobile numbers', 'SMS & calls', 'high', 'About 1 in 10 texts to T-Mobile users fail with carrier error 30007.'],
  ['Assistant drafted email in wrong tone', 'AI assistant', 'normal', 'The assistant wrote a very formal reply to a lead who texts casually. Can we set a default tone?'],
  ['Add a second admin to our account', 'Account', 'low', 'We need Megan to have admin rights but the invite says seat limit reached.'],
  ['HubSpot contacts duplicated', 'Integrations', 'high', 'Every lead now shows up twice in HubSpot after the last sync.'],
  ['Switch to yearly billing', 'Billing', 'normal', 'How do we move from monthly Professional to yearly and keep our credit?'],
  ['Call recordings missing', 'SMS & calls', 'normal', 'Calls from last Friday have no recording attached.'],
  ['Export all leads to CSV', 'Account', 'low', 'Is there a way to export every lead with notes?'],
  ['Lead page shows blank after login', 'Bug', 'urgent', 'Two of our agents see a blank leads page in Safari. Chrome works.'],
  ['Google Forms responses not mapped', 'Integrations', 'normal', 'The phone field from our form is not being mapped even though we selected it.'],
  ['Refund for accidental upgrade', 'Billing', 'normal', 'I clicked Business by mistake. Can you refund the difference?'],
];
export const tickets: Ticket[] = TICKETS.map(([subject, topic, priority, body], i) => {
  const o = pick(activeOrgs);
  const from = rnd() < 0.6 ? o.owner : personName();
  const status: TicketStatus = i < 6 ? (i % 3 === 2 ? 'pending' : 'open') : weighted([['resolved', 3], ['pending', 1], ['open', 1]]);
  const created = i < 6 ? int(0, 2) : int(2, 14);
  const thread: Ticket['thread'] = [{from: 'customer', author: from, body, at: daysAgo(created, 9, 15)}];
  if (status !== 'open') thread.push({from: 'admin', author: 'Rohit (Support)', body: 'Thanks for flagging this — I can see the issue on our side and have escalated it. I will update you here within the hour.', at: daysAgo(created, 8, 2)});
  if (status === 'resolved') thread.push({from: 'customer', author: from, body: 'All working now, thank you!', at: daysAgo(Math.max(0, created - 1), 4)});
  return {
    id: `tk_${1200 + i}`,
    subject,
    topic,
    orgName: o.name,
    from,
    email: emailOf(from, o.domain),
    status,
    priority,
    createdAt: thread[0].at,
    updatedAt: thread[thread.length - 1].at,
    thread,
  };
});

/* ------------------------------------------------------------------ audit */

export type AuditKind = 'auth' | 'billing' | 'org' | 'integration' | 'security' | 'admin';
export interface AuditEvent {
  id: string;
  actor: string;
  actorType: 'admin' | 'user' | 'system';
  action: string;
  target: string;
  kind: AuditKind;
  ip: string;
  at: string;
}
const AUDIT: [string, AuditKind, AuditEvent['actorType']][] = [
  ['signed in', 'auth', 'user'],
  ['changed plan to Professional', 'billing', 'user'],
  ['connected Google Sheets', 'integration', 'user'],
  ['disconnected HubSpot', 'integration', 'user'],
  ['invited a team member', 'org', 'user'],
  ['impersonated owner', 'admin', 'admin'],
  ['extended trial by 7 days', 'admin', 'admin'],
  ['payment failed — retry scheduled', 'billing', 'system'],
  ['enabled two-factor auth', 'security', 'user'],
  ['rotated API key', 'security', 'user'],
  ['suspended organization', 'admin', 'admin'],
  ['5 failed sign-in attempts', 'security', 'system'],
  ['exported leads (CSV)', 'org', 'user'],
  ['toggled feature flag assistant.v2', 'admin', 'admin'],
];
export const auditLog: AuditEvent[] = Array.from({length: 70}, (_, i) => {
  const [action, kind, actorType] = pick(AUDIT);
  const o = pick(organizations);
  return {
    id: `ev_${(300000 + i * 97).toString(36)}`,
    actor: actorType === 'admin' ? pick(['Rohit Yadav', 'Sunny Arora', 'Manish K.']) : actorType === 'system' ? 'System' : o.owner,
    actorType,
    action,
    target: o.name,
    kind,
    ip: actorType === 'system' ? '—' : `${int(23, 203)}.${int(0, 255)}.${int(0, 255)}.${int(1, 254)}`,
    at: new Date(NOW.getTime() - i * int(9, 55) * 60_000).toISOString(),
  };
});

/* ------------------------------------------------------------ feature flags */

export interface Flag {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  rollout: number;
  plans: Plan[];
}
export const flags: Flag[] = [
  {key: 'assistant.v2', name: 'Ask RealtyVA v2', description: 'New assistant with CRM tools and approval cards.', enabled: true, rollout: 60, plans: ['PROFESSIONAL', 'BUSINESS']},
  {key: 'voice.ai_calls', name: 'AI voice calls', description: 'Outbound qualification calls placed by the AI agent.', enabled: true, rollout: 25, plans: ['BUSINESS']},
  {key: 'imports.airtable_two_way', name: 'Airtable two-way sync', description: 'Write lead status back to the Airtable table.', enabled: false, rollout: 0, plans: ['PROFESSIONAL', 'BUSINESS']},
  {key: 'sequences.smart_timing', name: 'Smart send timing', description: 'Send follow-ups when each lead usually replies.', enabled: true, rollout: 100, plans: ['STARTER', 'PROFESSIONAL', 'BUSINESS']},
  {key: 'billing.usage_overage', name: 'Usage overage billing', description: 'Charge for SMS and AI credits above plan limits.', enabled: false, rollout: 0, plans: ['STARTER', 'PROFESSIONAL', 'BUSINESS']},
  {key: 'calendar.round_robin', name: 'Round-robin booking', description: 'Spread booked appointments across agents.', enabled: true, rollout: 40, plans: ['BUSINESS']},
];

/* ---------------------------------------------------------- notifications */

export const notifications = [
  {id: 'n1', tone: 'bad' as const, title: 'Payment failed', body: `${organizations.find((o) => o.status === 'past_due')?.name ?? 'An org'} — card declined, retry in 2 days`, at: daysAgo(0, 0, 18)},
  {id: 'n2', tone: 'warn' as const, title: 'HubSpot degraded', body: 'Sync error rate above 2% for 2 hours', at: daysAgo(0, 2, 10)},
  {id: 'n3', tone: 'good' as const, title: 'New Business signup', body: `${organizations.find((o) => o.plan === 'BUSINESS')?.name} upgraded from Professional`, at: daysAgo(0, 4, 2)},
  {id: 'n4', tone: 'info' as const, title: '2 urgent tickets', body: 'Waiting for a first reply', at: daysAgo(0, 5, 40)},
];
