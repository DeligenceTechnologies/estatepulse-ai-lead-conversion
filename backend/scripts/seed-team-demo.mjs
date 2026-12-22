/**
 * Small team demo, for checking the permission flow by hand: one owner and two agents, ten leads
 * (some on each agent, some unassigned), with call history, text (chat) history, Ask RealtyVA chats
 * and AI usage for each of the three people.
 *
 *   pnpm demo                         # create (or recreate) the demo team, print the 3 logins
 *   pnpm demo -- --remove             # delete the demo team and everything in it
 *   pnpm demo -- --allow-remote       # DATABASE_URL is not on this machine
 *                                     # (or SEED_ALLOW_REMOTE=true in .env)
 *
 * What to check after signing in:
 *   Owner  → sees all 10 leads, every call, text thread and everyone's AI usage.
 *   Aisha  → sees only her 4 leads, their calls and texts, and only her own AI usage.
 *   Kabir  → sees only his 3 leads, their calls and texts, and only his own AI usage.
 *   The 3 unassigned leads are visible to the owner only.
 *
 * Safe to re-run: it only touches the organization that owns OWNER_EMAIL, which it deletes and
 * builds again. Every lead has automation paused and an @example.com email, so no real call or text
 * is ever started. Do not resume outreach on demo leads.
 *
 * Guards: refuses a database whose name contains "prod", and a database on another machine unless
 * --allow-remote is passed (or SEED_ALLOW_REMOTE=true).
 */
import 'dotenv/config';
import { randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import { PrismaClient } from '@prisma/client';

const PASSWORD = process.env.TEAM_DEMO_PASSWORD ?? 'Demo@12345';
const ORG_NAME = 'Skyline Realty (Team Demo)';
const TIMEZONE = 'Asia/Kolkata';
const DOMAIN = 'team-demo.example.com';

const OWNER = { firstName: 'Rohan', lastName: 'Malhotra', email: `owner@${DOMAIN}`, phone: '+91 90000 10001' };
const AISHA = { firstName: 'Aisha', lastName: 'Khan', email: `aisha@${DOMAIN}`, phone: '+91 90000 10002' };
const KABIR = { firstName: 'Kabir', lastName: 'Sethi', email: `kabir@${DOMAIN}`, phone: '+91 90000 10003' };

// The model and prices the platform has on file (ai_model_prices), US dollars per million tokens.
const MODEL = 'claude-sonnet-5-5';
const PRICE = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 };

const args = new Set(process.argv.slice(2));

// ---------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------

function checkDatabase() {
  const raw = process.env.DATABASE_URL;
  if (!raw) fail('DATABASE_URL is not set.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('DATABASE_URL is not a valid URL.');
  }
  const db = url.pathname.replace(/^\//, '');
  const host = url.hostname;
  if (/prod/i.test(db)) fail(`Refusing to seed demo data into "${db}": the name looks like production.`);
  const local = ['localhost', '127.0.0.1', '::1', '[::1]', 'postgres', 'db'].includes(host);
  const allowRemote = args.has('--allow-remote') || process.env.SEED_ALLOW_REMOTE === 'true';
  if (!local && !allowRemote) {
    fail(
      `DATABASE_URL points at ${host}, not this machine.\n  Run: pnpm demo -- --allow-remote\n  Or set SEED_ALLOW_REMOTE=true in backend/.env to always allow this database.`,
    );
  }
  return `${host}/${db}`;
}

function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const scrypt = promisify(scryptCb);

/** Same format as src/common/utils/password.ts, so the normal login accepts it. */
async function hashPassword(password) {
  const salt = randomBytes(12);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

const now = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms) => new Date(now - ms);
const after = (date, ms) => new Date(date.getTime() + ms);
const lakh = (n) => `₹${n} L`;
const digits = (phone) => phone.replace(/[^\d+]/g, '');

/** Cost in US dollars × 1,000,000, the way the app stores it. */
const costMicros = ({ input, output, cacheRead, cacheWrite }) =>
  Math.round(input * PRICE.input + output * PRICE.output + cacheRead * PRICE.cacheRead + cacheWrite * PRICE.cacheWrite);

const period = (date) => date.toISOString().slice(0, 7);

// ---------------------------------------------------------------------------
// The ten leads
// ---------------------------------------------------------------------------
//
// owner: 'aisha' | 'kabir' | null (unassigned). daysAgo: when the lead came in.
// calls: oldest first. connected calls carry a transcript; the others are missed attempts.
// texts: the SMS thread; 'agent' lines are sent by the assigned agent (chat takeover).

const LEADS = [
  // ---- Aisha: 4 leads ------------------------------------------------------
  {
    owner: 'aisha', firstName: 'Aarav', lastName: 'Sharma', phone: '+91 98100 20001', daysAgo: 9,
    status: 'appointment_booked', temperature: 'hot', score: 92,
    location: 'Gurugram, Haryana', bedrooms: 3, budget: [140, 170], intent: 'buy', timeline: 'Within 30 days',
    financing: 'Home loan pre-approved', motivation: 'Growing family',
    summary: 'Pre-approved buyer for a 3 BHK in Gurugram (Sector 65 or Golf Course Ext.), budget up to ₹1.7 Cr. Site visit booked for Saturday 11 am.',
    calls: [
      { disposition: 'connected', minutes: 6, transcript: [
        'AI: Hi Aarav, this is the assistant from Skyline Realty. You enquired about 3 BHK flats in Gurugram — is now a good time?',
        'Aarav: Yes, go ahead.',
        'AI: Great. Which sectors are you looking at, and what budget do you have in mind?',
        'Aarav: Sector 65 or Golf Course Extension. Up to 1.7 crore. Our home loan is already approved.',
        'AI: That helps a lot. Would you like to see two or three options this weekend?',
        'Aarav: Saturday morning works.',
        'AI: Done — Aisha from our team will meet you at 11 am on Saturday. You will get a confirmation by text.',
      ] },
    ],
    texts: [
      ['ai', 'Hi Aarav, thanks for your interest in 3 BHK homes in Gurugram! I am the assistant for Skyline Realty. Are you looking to buy soon?'],
      ['lead', 'Yes, within a month. Budget around 1.5-1.7 Cr.'],
      ['ai', 'Perfect. Is a quick call in 10 minutes okay?'],
      ['lead', 'Sure.'],
      ['agent', 'Hi Aarav, Aisha here from Skyline. Confirming your site visit on Saturday at 11 am — Sector 65. See you there!'],
      ['lead', 'Thanks Aisha, see you.'],
    ],
    note: 'Wife joining the site visit. Prefers east-facing, higher floor.',
  },
  {
    owner: 'aisha', firstName: 'Ananya', lastName: 'Iyer', phone: '+91 98100 20002', daysAgo: 6,
    status: 'interested', temperature: 'hot', score: 81,
    location: 'Bengaluru, Karnataka', bedrooms: 2, budget: [85, 110], intent: 'buy', timeline: '1-3 months',
    financing: 'Talking to a bank', motivation: 'Relocating for work',
    summary: 'Moving to Bengaluru for a new job. Wants a 2 BHK near Whitefield, ₹85 L – 1.1 Cr. Loan in progress with HDFC.',
    calls: [
      { disposition: 'no_answer' },
      { disposition: 'connected', minutes: 4, transcript: [
        'AI: Hi Ananya, calling from Skyline Realty about 2 BHK flats in Bengaluru. Do you have a minute?',
        'Ananya: Yes, I just moved for work. Looking near Whitefield.',
        'AI: What budget are you working with?',
        'Ananya: Around 1 crore. HDFC is processing my loan.',
        'AI: Great, I will share a shortlist by text and Aisha will follow up this week.',
      ] },
    ],
    texts: [
      ['ai', 'Hi Ananya, this is Skyline Realty. Tried calling you about 2 BHK homes in Bengaluru — when is a good time?'],
      ['lead', 'After 6 pm please.'],
      ['ai', 'Noted! Will call you after 6 pm today.'],
    ],
  },
  {
    owner: 'aisha', firstName: 'Rahul', lastName: 'Gupta', phone: '+91 98100 20003', daysAgo: 12,
    status: 'follow_up', followUpReason: 'callback_requested', temperature: 'warm', score: 48,
    location: 'Noida, UP', bedrooms: 3, budget: [90, 120], intent: 'buy', timeline: '3-6 months',
    financing: 'Not started', motivation: 'Upgrading from rent',
    summary: 'Interested in a 3 BHK in Noida Sector 150 but wants to discuss with family first. Asked for a call back next week.',
    calls: [
      { disposition: 'connected', minutes: 3, transcript: [
        'AI: Hi Rahul, calling from Skyline Realty about homes in Noida.',
        'Rahul: Hi, yes. I am interested but need to talk to my family first.',
        'AI: Of course. Shall I call you back next week?',
        'Rahul: Yes, Monday evening is fine.',
      ] },
    ],
    texts: [
      ['ai', 'Hi Rahul, thanks for enquiring about 3 BHK homes in Noida. Are you looking to buy soon?'],
      ['lead', 'Maybe in a few months.'],
    ],
  },
  {
    owner: 'aisha', firstName: 'Sneha', lastName: 'Patel', phone: '+91 98100 20004', daysAgo: 3,
    status: 'engaged', temperature: 'warm', score: 55,
    location: 'Pune, Maharashtra', bedrooms: 2, budget: [70, 90], intent: 'buy', timeline: '1-3 months',
    financing: 'Cash buyer', motivation: 'First home',
    summary: 'First-time buyer in Pune (Baner / Wakad), 2 BHK, ₹70–90 L, paying cash. Asked about schools nearby.',
    calls: [],
    texts: [
      ['ai', 'Hi Sneha, thanks for your interest in 2 BHK homes in Pune! Are you looking to buy soon?'],
      ['lead', 'Yes! Looking at Baner or Wakad. Are there good schools near those?'],
      ['ai', 'Both have good options — Baner has Orchid School and Vibgyor nearby. What is your budget?'],
      ['lead', 'Around 80 L, full cash.'],
    ],
  },

  // ---- Kabir: 3 leads ------------------------------------------------------
  {
    owner: 'kabir', firstName: 'Vivek', lastName: 'Reddy', phone: '+91 98100 20005', daysAgo: 5,
    status: 'appointment_requested', temperature: 'hot', score: 84,
    location: 'Hyderabad, Telangana', bedrooms: 4, budget: [200, 260], intent: 'buy', timeline: 'ASAP',
    financing: 'Home loan pre-approved', motivation: 'Bigger home for parents',
    summary: 'Wants a 4 BHK villa in Gachibowli / Kokapet, up to ₹2.6 Cr, pre-approved. Asked for a site visit on a weekend.',
    calls: [
      { disposition: 'connected', minutes: 5, transcript: [
        'AI: Hi Vivek, this is Skyline Realty. You asked about 4 BHK villas in Hyderabad?',
        'Vivek: Yes, in Gachibowli or Kokapet. My parents will live with us.',
        'AI: What budget and timeline?',
        'Vivek: Up to 2.6 crore, loan approved. As soon as possible.',
        'AI: Would you like to visit a couple of projects this weekend?',
        'Vivek: Yes, Sunday please.',
      ] },
    ],
    texts: [
      ['ai', 'Hi Vivek, thanks for your interest in villas in Hyderabad! Are you looking to buy soon?'],
      ['lead', 'Yes, ASAP. 4 BHK.'],
      ['agent', 'Hi Vivek, Kabir from Skyline here. Which time on Sunday suits you for the site visit?'],
    ],
  },
  {
    owner: 'kabir', firstName: 'Meera', lastName: 'Nair', phone: '+91 98100 20006', daysAgo: 20,
    status: 'closed', temperature: 'hot', score: 97,
    location: 'Mumbai, Maharashtra', bedrooms: 2, budget: [180, 210], intent: 'buy', timeline: 'Within 30 days',
    financing: 'Home loan pre-approved', motivation: 'Closer to office',
    summary: 'Bought a 2 BHK in Powai for ₹2.05 Cr. Very happy with the process; open to referrals.',
    calls: [
      { disposition: 'connected', minutes: 7, transcript: [
        'AI: Hi Meera, calling from Skyline Realty about 2 BHK homes in Mumbai.',
        'Meera: Hi! I want something in Powai, close to my office.',
        'AI: Budget?',
        'Meera: About 2 crore, loan approved.',
        'AI: Kabir will take you to see three Powai listings this week.',
      ] },
    ],
    texts: [
      ['ai', 'Hi Meera, thanks for your interest in homes in Mumbai! Are you looking to buy soon?'],
      ['lead', 'Yes, in Powai.'],
      ['agent', 'Congratulations on your new home, Meera! Thanks for choosing Skyline. — Kabir'],
      ['lead', 'Thank you Kabir, you made it so easy!'],
    ],
    note: 'Deal closed at ₹2.05 Cr. Ask for a referral in a month.',
  },
  {
    owner: 'kabir', firstName: 'Karan', lastName: 'Joshi', phone: '+91 98100 20007', daysAgo: 15,
    status: 'not_interested', temperature: 'cold', score: 12, lostReason: 'Bought with another agent',
    location: 'Jaipur, Rajasthan', bedrooms: 3, budget: [60, 80], intent: 'buy', timeline: '6+ months',
    financing: 'Not started', motivation: null,
    summary: 'Already bought through another agent. Polite, no further contact wanted.',
    calls: [
      { disposition: 'connected', minutes: 2, transcript: [
        'AI: Hi Karan, calling from Skyline Realty about homes in Jaipur.',
        'Karan: Thanks, but I already bought a flat last month.',
        'AI: Congratulations! I will not call again. All the best.',
      ] },
    ],
    texts: [['ai', 'Hi Karan, thanks for your interest in homes in Jaipur! Are you looking to buy soon?']],
  },

  // ---- Unassigned: 3 leads -------------------------------------------------
  {
    owner: null, firstName: 'Isha', lastName: 'Desai', phone: '+91 98100 20008', daysAgo: 0,
    status: 'new', temperature: 'cold', score: 10,
    location: 'Ahmedabad, Gujarat', bedrooms: 2, budget: [50, 65], intent: 'buy', timeline: '3-6 months',
    financing: 'Not started', motivation: null, summary: null, calls: [], texts: [],
  },
  {
    owner: null, firstName: 'Nikhil', lastName: 'Bansal', phone: '+91 98100 20009', daysAgo: 2,
    status: 'contacting', temperature: 'cold', score: 22,
    location: 'Chandigarh', bedrooms: 3, budget: [95, 120], intent: 'invest', timeline: '1-3 months',
    financing: 'Cash buyer', motivation: null, summary: null,
    calls: [{ disposition: 'no_answer' }, { disposition: 'busy' }],
    texts: [['ai', 'Hi Nikhil, this is Skyline Realty. We tried calling about investment flats in Chandigarh — when is a good time to talk?']],
  },
  {
    owner: null, firstName: 'Pooja', lastName: 'Mehta', phone: '+91 98100 20010', daysAgo: 18,
    status: 'unresponsive', temperature: 'cold', score: 8,
    location: 'Chennai, Tamil Nadu', bedrooms: 1, budget: [40, 55], intent: 'rent', timeline: '6+ months',
    financing: 'Not started', motivation: null, summary: null,
    calls: [{ disposition: 'no_answer' }, { disposition: 'voicemail' }, { disposition: 'no_answer' }],
    texts: [
      ['ai', 'Hi Pooja, thanks for your interest in homes in Chennai! Are you looking soon?'],
      ['ai', 'Hi Pooja, just following up — happy to help whenever you are ready.'],
    ],
  },
];

// ---------------------------------------------------------------------------
// Ask RealtyVA chats (each turn also becomes an AI usage row)
// ---------------------------------------------------------------------------

const CHATS = {
  owner: [
    { title: 'Unassigned hot leads', daysAgo: 1, turns: [
      ['Which leads are still unassigned?', 'Three leads have no agent yet: **Isha Desai** (new, Ahmedabad), **Nikhil Bansal** (contacting, Chandigarh — 2 missed calls) and **Pooja Mehta** (unresponsive, Chennai). None of them is hot right now.'],
      ['Who has the most hot leads?', 'Aisha has 2 hot leads (Aarav Sharma — site visit booked, Ananya Iyer — interested). Kabir has 2 (Vivek Reddy — site visit requested, Meera Nair — closed).'],
    ] },
    { title: 'This week summary', daysAgo: 4, turns: [
      ['Give me a quick summary of this week.', 'This week: 10 leads in the pipeline, 1 deal closed (Meera Nair, ₹2.05 Cr), 1 site visit booked and 1 requested. 3 leads are waiting for an agent.'],
    ] },
  ],
  aisha: [
    { title: 'My follow-ups today', daysAgo: 0, turns: [
      ['What should I do first today?', 'Start with **Ananya Iyer** — she is hot and asked to be called after 6 pm. Then confirm **Aarav Sharma**\'s Saturday site visit. **Rahul Gupta** asked for a call back on Monday evening.'],
      ['Draft a text to Sneha about schools in Baner.', 'Here is a draft: "Hi Sneha, Aisha from Skyline here. Baner has Orchid School and Vibgyor High within 2 km of the projects I shortlisted for you. Shall I send you the list?"'],
    ] },
  ],
  kabir: [
    { title: 'Vivek site visit', daysAgo: 2, turns: [
      ['When is Vivek free for the site visit?', 'Vivek Reddy asked for a weekend visit and said Sunday on his last call. He is pre-approved for up to ₹2.6 Cr and wants a 4 BHK villa in Gachibowli or Kokapet.'],
    ] },
  ],
};

// ---------------------------------------------------------------------------
// Remove
// ---------------------------------------------------------------------------

async function removeDemo(prisma) {
  const owner = await prisma.user.findUnique({ where: { email: OWNER.email }, select: { orgId: true } });
  if (!owner) return false;
  // user_roles -> roles is ON DELETE RESTRICT, so clear it before the organization cascade.
  await prisma.userRole.deleteMany({ where: { user: { orgId: owner.orgId } } });
  await prisma.organization.delete({ where: { id: owner.orgId } });
  return true;
}

async function checkEmailsFree(prisma) {
  const taken = await prisma.user.findMany({
    where: { email: { in: [AISHA.email, KABIR.email] } },
    select: { email: true },
  });
  if (taken.length) fail(`These emails already belong to another organization: ${taken.map((t) => t.email).join(', ')}`);
}

// ---------------------------------------------------------------------------
// Build
// ---------------------------------------------------------------------------

async function buildDemo(prisma) {
  const password = await hashPassword(PASSWORD);
  const counts = { leads: 0, calls: 0, texts: 0, chats: 0, aiRequests: 0 };

  const org = await prisma.organization.create({
    data: { name: ORG_NAME, settings: { create: { timezone: TIMEZONE } } },
  });

  // The two roles every organization starts with (DEFAULT_ROLES in src/role/permissions.ts). The
  // Agent role only makes someone a lead receiver; their own pages come with being a member.
  const ownerRole = await prisma.role.create({
    data: { orgId: org.id, name: 'Owner', description: 'Full access to everything in the organization.', isSystem: true, permissions: [] },
  });
  const agentRole = await prisma.role.create({
    data: {
      orgId: org.id,
      name: 'Agent',
      description: 'Gets leads and works only the leads assigned to them.',
      isSystem: false,
      permissions: ['lead.receive'],
    },
  });

  const verified = ago(30 * DAY);
  const member = (person, roleId) =>
    prisma.user.create({
      data: {
        orgId: org.id,
        ...person,
        password,
        timezone: TIMEZONE,
        emailVerifiedAt: verified,
        createdAt: verified,
        roles: { create: [{ roleId }] },
      },
    });
  const users = {
    owner: await member(OWNER, ownerRole.id),
    aisha: await member(AISHA, agentRole.id),
    kabir: await member(KABIR, agentRole.id),
  };

  const source = await prisma.leadSource.create({
    data: { orgId: org.id, name: 'Team demo', code: 'team-demo', provider: 'FILE_UPLOAD', connectionMethod: 'UPLOAD' },
  });

  const perAgent = { aisha: 0, kabir: 0, unassigned: 0 };

  for (const [i, l] of LEADS.entries()) {
    const agent = l.owner ? users[l.owner] : null;
    perAgent[l.owner ?? 'unassigned']++;
    const createdAt = ago(l.daysAgo * DAY + (3 + i) * HOUR);
    const email = `${l.firstName}.${l.lastName}@${DOMAIN}`.toLowerCase();
    const contacted = l.status !== 'new';
    const talked = l.calls.some((c) => c.disposition === 'connected') || l.texts.some(([who]) => who === 'lead');
    const lastTouch = contacted ? ago(Math.max(1, l.daysAgo * 24 - 6) * HOUR) : null;

    const lead = await prisma.lead.create({
      data: {
        orgId: org.id,
        leadSourceId: source.id,
        firstName: l.firstName,
        lastName: l.lastName,
        email,
        normalizedEmail: email,
        emailValid: true,
        phone: l.phone,
        normalizedPhone: digits(l.phone),
        phoneValid: true,
        timezone: TIMEZONE,
        status: l.status,
        followUpReason: l.followUpReason ?? null,
        temperature: l.temperature,
        score: l.score,
        aiSummary: l.summary,
        lostReason: l.lostReason ?? null,
        buyingIntent: l.intent,
        timeline: l.timeline,
        minBudget: l.budget[0] * 100_000,
        maxBudget: l.budget[1] * 100_000,
        financingStatus: l.financing,
        location: l.location,
        bedrooms: l.bedrooms,
        motivation: l.motivation,
        utmSource: i % 2 ? 'facebook' : 'google',
        utmMedium: i % 2 ? 'paid_social' : 'cpc',
        consentStatus: 'granted',
        consentSource: 'demo',
        consentAt: createdAt,
        // Demo leads must never be called or texted for real.
        automationPaused: true,
        assignedToId: agent?.id ?? null,
        assignedAt: agent ? after(createdAt, 2 * HOUR) : null,
        assignmentType: agent ? (i % 2 ? 'manual' : 'ai') : null,
        firstContactAt: contacted ? after(createdAt, 2 * MIN) : null,
        firstResponseAt: talked ? after(createdAt, 25 * MIN) : null,
        lastContactAt: lastTouch,
        lastSubmissionAt: createdAt,
        createdAt,
      },
    });
    counts.leads++;

    if (l.status !== 'new') {
      await prisma.leadEvent.create({
        data: {
          orgId: org.id,
          leadId: lead.id,
          type: 'status_changed',
          fromStatus: 'new',
          toStatus: l.status,
          source: talked ? 'call' : 'strategy',
          actorType: 'ai',
          createdAt: after(createdAt, 45 * MIN),
        },
      });
    }

    // Text thread, a few minutes apart, starting just after the lead came in.
    for (const [k, [who, body]] of l.texts.entries()) {
      const at = after(createdAt, (2 + k * 15) * MIN + (who === 'agent' ? 3 * HOUR : 0));
      await prisma.message.create({
        data: {
          orgId: org.id,
          leadId: lead.id,
          direction: who === 'lead' ? 'inbound' : 'outbound',
          senderType: who === 'lead' ? 'lead' : who === 'agent' ? 'user' : 'ai',
          senderUserId: who === 'agent' ? agent?.id ?? null : null,
          body,
          deliveryStatus: 'delivered',
          sentAt: at,
          deliveredAt: at,
          createdAt: at,
        },
      });
      counts.texts++;
    }

    // Calls: one per entry, a day apart for repeated attempts.
    for (const [k, c] of l.calls.entries()) {
      const startedAt = after(createdAt, 10 * MIN + k * DAY);
      const connected = c.disposition === 'connected';
      const seconds = connected ? c.minutes * 60 + 17 : c.disposition === 'voicemail' ? 28 : 0;
      await prisma.call.create({
        data: {
          orgId: org.id,
          leadId: lead.id,
          status: connected ? 'completed' : 'no_answer',
          disposition: c.disposition,
          startedAt,
          endedAt: after(startedAt, seconds * 1000),
          durationSeconds: seconds,
          transcript: connected ? c.transcript.join('\n') : null,
          aiSummary: connected ? l.summary : null,
          extractedIntel: connected
            ? { bedrooms: l.bedrooms, location: l.location, timeline: l.timeline, financingStatus: l.financing, maxBudget: l.budget[1] * 100_000 }
            : undefined,
          handoffRequested: connected && l.temperature === 'hot',
          createdAt: startedAt,
        },
      });
      counts.calls++;
    }

    if (l.note && agent) {
      await prisma.leadNote.create({
        data: { orgId: org.id, leadId: lead.id, authorId: agent.id, body: l.note, createdAt: after(createdAt, 5 * HOUR) },
      });
    }
  }

  // Ask RealtyVA chats, and the AI usage they cost.
  const usageByPeriod = new Map();
  const recordUsage = async (user, at, tokens, { feature = 'virtual_assistant', failed = false } = {}) => {
    const cost = failed ? null : costMicros(tokens);
    const input = failed ? 0 : tokens.input + tokens.cacheRead + tokens.cacheWrite;
    const output = failed ? 0 : tokens.output;
    await prisma.aiUsageEvent.create({
      data: {
        orgId: org.id,
        userId: user.id,
        provider: 'claude',
        model: MODEL,
        feature,
        mode: 'APP_KEY',
        status: failed ? 'FAILED' : 'SUCCESS',
        errorCategory: failed ? 'rate_limited' : null,
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: failed ? 0 : tokens.cacheRead,
        cacheWriteTokens: failed ? 0 : tokens.cacheWrite,
        totalTokens: input + output,
        costMicros: cost,
        createdAt: at,
      },
    });
    counts.aiRequests++;
    if (failed) return;
    const p = period(at);
    const u = usageByPeriod.get(p) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, requests: 0 };
    u.input += input;
    u.output += output;
    u.cacheRead += tokens.cacheRead;
    u.cacheWrite += tokens.cacheWrite;
    u.cost += cost;
    u.requests++;
    usageByPeriod.set(p, u);
  };

  for (const [who, threads] of Object.entries(CHATS)) {
    const user = users[who];
    for (const t of threads) {
      const start = ago(t.daysAgo * DAY + 2 * HOUR);
      const thread = await prisma.assistantThread.create({
        data: { orgId: org.id, userId: user.id, title: t.title, messageCount: t.turns.length * 2, lastMessageAt: start, createdAt: start },
      });
      let position = 0;
      let at = start;
      for (const [k, [question, answer]] of t.turns.entries()) {
        await prisma.assistantMessage.create({
          data: {
            orgId: org.id, threadId: thread.id, position: position++, role: 'user',
            content: [{ type: 'text', text: question }], text: question, createdAt: at,
          },
        });
        at = after(at, 8_000);
        const tokens = { input: 900 + k * 150, output: 180 + answer.length / 3, cacheRead: k ? 7_400 : 0, cacheWrite: k ? 300 : 7_400 };
        tokens.output = Math.round(tokens.output);
        await prisma.assistantMessage.create({
          data: {
            orgId: org.id, threadId: thread.id, position: position++, role: 'assistant',
            content: [{ type: 'text', text: answer }], model: MODEL,
            inputTokens: tokens.input, outputTokens: tokens.output, cacheReadTokens: tokens.cacheRead, cacheWriteTokens: tokens.cacheWrite,
            stopReason: 'end_turn', costMicros: costMicros(tokens), createdAt: at,
          },
        });
        await recordUsage(user, at, tokens);
        at = after(at, 2 * MIN);
      }
      await prisma.assistantThread.update({ where: { id: thread.id }, data: { lastMessageAt: at } });
      counts.chats++;
    }
  }

  // Earlier usage over the last two weeks, so the usage chart has a shape: more for the owner,
  // one long-chat summary, and one failed (rate limited) request.
  const history = [
    ['owner', 13, 3], ['owner', 10, 2], ['owner', 7, 4], ['owner', 5, 2], ['owner', 3, 3],
    ['aisha', 12, 2], ['aisha', 8, 3], ['aisha', 6, 1], ['aisha', 2, 2],
    ['kabir', 11, 1], ['kabir', 9, 2], ['kabir', 4, 2],
  ];
  for (const [who, daysAgo, requests] of history) {
    for (let r = 0; r < requests; r++) {
      const at = ago(daysAgo * DAY + (10 - r * 2) * HOUR);
      await recordUsage(users[who], at, { input: 1_100 + r * 200, output: 320 + r * 60, cacheRead: r ? 7_600 : 0, cacheWrite: r ? 250 : 7_600 });
    }
  }
  await recordUsage(users.owner, ago(7 * DAY + 3 * HOUR), { input: 4_200, output: 600, cacheRead: 0, cacheWrite: 0 }, { feature: 'chat_summary' });
  await recordUsage(users.aisha, ago(8 * DAY + HOUR), {}, { failed: true });

  // The monthly allowance counter the assistant checks before each request.
  for (const [p, u] of usageByPeriod) {
    await prisma.assistantUsage.create({
      data: {
        orgId: org.id,
        period: p,
        inputTokens: BigInt(u.input),
        outputTokens: BigInt(u.output),
        cacheReadTokens: BigInt(u.cacheRead),
        cacheWriteTokens: BigInt(u.cacheWrite),
        costMicros: BigInt(u.cost),
        requests: u.requests,
      },
    });
  }

  return { org, counts, perAgent };
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function printLogins(target, replaced, { org, counts, perAgent }) {
  const frontend = process.env.FRONTEND_URL ?? process.env.APP_URL ?? 'http://localhost:3000';
  const rows = [
    ['Owner', `${OWNER.firstName} ${OWNER.lastName}`, OWNER.email, 'all 10 leads, whole office'],
    ['Agent', `${AISHA.firstName} ${AISHA.lastName}`, AISHA.email, `only her ${perAgent.aisha} leads`],
    ['Agent', `${KABIR.firstName} ${KABIR.lastName}`, KABIR.email, `only his ${perAgent.kabir} leads`],
  ];
  const w = [5, 15, Math.max(...rows.map((r) => r[2].length)), 10];
  const line = (cells) => `  │ ${cells.map((c, i) => String(c).padEnd(w[i])).join(' │ ')} │`;
  const bar = (l, m, r) => `  ${l}${w.map((n) => '─'.repeat(n + 2)).join(m)}${r}`;

  console.log(`\n✔ Team demo ready in ${target}${replaced ? ' (previous team demo replaced)' : ''}`);
  console.log(`  Organization : ${org.name}`);
  console.log(`  Leads        : ${counts.leads}  (Aisha ${perAgent.aisha} · Kabir ${perAgent.kabir} · unassigned ${perAgent.unassigned})`);
  console.log(`  History      : ${counts.calls} calls · ${counts.texts} texts · ${counts.chats} Ask RealtyVA chats · ${counts.aiRequests} AI requests`);
  console.log(`\n  Sign in at ${frontend}  —  password for all three: ${PASSWORD}\n`);
  console.log(bar('┌', '┬', '┐'));
  console.log(line(['Role', 'Name', 'Email', 'Password']));
  console.log(bar('├', '┼', '┤'));
  for (const r of rows) console.log(line([r[0], r[1], r[2], PASSWORD]));
  console.log(bar('└', '┴', '┘'));
  console.log('\n  What each should see:');
  for (const r of rows) console.log(`    ${r[1].padEnd(15)} → ${r[3]}`);
  console.log('\n  Remove it again: pnpm demo -- --remove\n');
}

async function main() {
  const target = checkDatabase();
  const prisma = new PrismaClient();
  try {
    const removed = await removeDemo(prisma);
    if (args.has('--remove')) {
      console.log(removed ? `\n✔ Removed the team demo from ${target}.\n` : '\nNo team demo to remove.\n');
      return;
    }
    await checkEmailsFree(prisma);
    const result = await buildDemo(prisma);
    printLogins(target, removed, result);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
