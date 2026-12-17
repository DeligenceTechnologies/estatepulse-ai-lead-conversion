import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoCallService } from './demo-call.service';
import { DemoScenarioService } from './demo-scenario.service';
import { DEFAULT_TEMPLATE } from '@/telnyx/assistant.service';
import { DEFAULT_SCENARIOS, demoInstructions, demoTools, parseConfig, type DemoScenarioRecord } from './demo-scenarios';
import { DemoToolsService, goodbyeMs, openSlots } from './demo-tools.service';

vi.mock('@/common/utils/crypto', () => ({ verifyTelnyxSignature: () => true }));

const ENV: Record<string, unknown> = {
  DEMO_TELNYX_API_KEY: 'KEY_demo',
  DEMO_TELNYX_FROM_NUMBER: '+15550001234',
  DEMO_TELNYX_PUBLIC_KEY: 'pub',
  DEMO_TELNYX_ASSISTANT_ID: 'asst-demo',
  DEMO_TELNYX_CONNECTION_ID: 'conn-demo',
  PUBLIC_API_URL: 'https://api.example.com',
  DEMO_CALL_COUNTRIES: '+1,+91',
  DEMO_CALL_DAILY_LIMIT: 50,
  DEMO_CALL_PER_IP_PER_HOUR: 0,
  DEMO_CALL_PER_NUMBER_PER_DAY: 3,
};

function fakeRedis() {
  const store = new Map<string, string>();
  const client = {
    incr: vi.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, String(n));
      return n;
    }),
    decr: vi.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) - 1;
      store.set(k, String(n));
      return n;
    }),
    expire: vi.fn(),
    get: vi.fn(async (k: string) => store.get(k) ?? null),
    set: vi.fn(async (k: string, v: string) => {
      store.set(k, v);
      return 'OK';
    }),
  };
  return { store, redis: { client } as any };
}

function fakePrisma(rows: DemoScenarioRecord[] | Error = DEFAULT_SCENARIOS) {
  return {
    demoScenario: {
      findMany: vi.fn(async () => {
        if (rows instanceof Error) throw rows;
        return rows.filter((r) => r.enabled).sort((a, b) => a.sortOrder - b.sortOrder);
      }),
      count: vi.fn(async () => (rows instanceof Error ? 0 : rows.length)),
      createMany: vi.fn(async ({ data }: { data: unknown[] }) => ({ count: data.length })),
    },
  };
}

function setup(rows: DemoScenarioRecord[] | Error = DEFAULT_SCENARIOS, env: Record<string, unknown> = {}) {
  const { store, redis } = fakeRedis();
  const values = { ...ENV, ...env };
  const config = { get: vi.fn((k: string) => values[k]) };
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit = {}) => ({ ok: true, status: 200, text: async () => '{}', json: async () => ({}) }));
  vi.stubGlobal('fetch', fetchMock);
  const tools = new DemoToolsService(redis, config as any);
  const scenarios = new DemoScenarioService(fakePrisma(rows) as any);
  const service = new DemoCallService(redis, config as any, scenarios, tools);
  const bodies = (part: string) =>
    fetchMock.mock.calls.filter(([url]) => String(url).includes(part)).map(([, init]) => JSON.parse(String(init?.body ?? '{}')));
  /** Places a call for a scenario and answers it; returns what ai_assistant_start was sent. */
  const answer = async (scenario: string, phone = '+12895550100') => {
    await service.request({ firstName: 'Priya', phone, scenario }, '1.2.3.4');
    const placed = bodies('/v2/calls').at(-1)!;
    await service.onEvent(
      { data: { event_type: 'call.answered', payload: { call_control_id: 'ccid-1', client_state: placed.client_state } } },
      { signature: 's', timestamp: 't', rawBody: Buffer.from('') },
    );
    return { placed, started: bodies('ai_assistant_start').at(-1)! };
  };
  return { service, tools, store, fetchMock, bodies, answer, scenarios };
}

const tokenOf = (started: any): string => {
  const url: string = started.assistant.tools.find((t: any) => t.type === 'webhook').webhook.url;
  return url.split('/tools/')[1].split('/')[0];
};
const toolNames = (started: any): string[] => started.assistant.tools.map((t: any) => t.webhook?.name ?? t.type);

afterEach(() => vi.unstubAllGlobals());

describe('demo scenarios: one number, one assistant', () => {
  it('starts with the seven homepage scenarios, in order', async () => {
    const { service } = setup();
    expect((await service.listScenarios()).map((s) => s.label)).toEqual([
      'Buyer Lead Qualification',
      'Seller Lead Qualification',
      'Lead Follow-up & Nurturing',
      'Appointment Scheduling',
      'Live Call Transfer to Agent',
      'Property-Specific Inquiry',
      'Real-Time Actions During Calls',
    ]);
  });

  it('keeps the rental scenario in the table, turned off', async () => {
    const { service } = setup();
    expect(DEFAULT_SCENARIOS.find((s) => s.slug === 'rental-qualification')?.enabled).toBe(false);
    expect((await service.listScenarios()).map((s) => s.slug)).not.toContain('rental-qualification');
  });

  it('gives the form only what it shows: never prompts or config', async () => {
    const { service } = setup();
    for (const s of await service.listScenarios()) {
      expect(Object.keys(s).sort()).toEqual(['description', 'example', 'icon', 'label', 'slug', 'summary']);
      expect(s.example).toBeTruthy();
    }
  });

  it('dials every scenario from the same number with the same assistant, changing only the script and tools', async () => {
    const { answer } = setup();
    const seen = new Map<string, any>();
    for (const [i, s] of DEFAULT_SCENARIOS.filter((x) => x.enabled).entries()) {
      const { placed, started } = await answer(s.slug, `+1289555010${i}`);
      expect(placed.from).toBe('+15550001234');
      expect(placed.connection_id).toBe('conn-demo');
      expect(JSON.parse(Buffer.from(placed.client_state, 'base64').toString()).scenario).toBe(s.slug);
      expect(started.assistant.id).toBe('asst-demo');
      seen.set(s.slug, started);
    }
    const instructions = [...seen.values()].map((s) => s.assistant.instructions);
    expect(new Set(instructions).size).toBe(7);
    const greetings = [...seen.values()].map((s) => s.greeting);
    expect(new Set(greetings).size).toBeGreaterThanOrEqual(5);
  });

  it('follows the picked scenario: a seller call asks seller questions, not buyer ones', async () => {
    const { answer } = setup();
    const { started } = await answer('seller-qualification');
    expect(started.greeting).toContain('Seller Lead Qualification demo');
    expect(started.assistant.instructions).toContain('Never give a price');
    expect(started.dynamic_variables.questionsToAsk).toContain('price in mind');
    expect(started.dynamic_variables.questionsToAsk).not.toContain('pre-approved');
  });

  it('gives each scenario only the tools of its capabilities, always with hangup', async () => {
    const { answer } = setup();
    expect(toolNames((await answer('buyer-qualification', '+12895550101')).started)).toEqual([
      'save_lead_details',
      'check_availability',
      'book_appointment',
      'end_call',
      'hangup',
    ]);
    expect(toolNames((await answer('property-inquiry', '+12895550102')).started)).toEqual([
      'save_lead_details',
      'check_availability',
      'book_appointment',
      'get_property_details',
      'end_call',
      'hangup',
    ]);
    expect(toolNames((await answer('call-transfer', '+12895550103')).started)).toEqual(['save_lead_details', 'transfer_to_agent', 'end_call', 'hangup']);
    expect(toolNames((await answer('appointment-scheduling', '+12895550104')).started)).toEqual([
      'save_lead_details',
      'check_availability',
      'book_appointment',
      'send_sms',
      'end_call',
      'hangup',
    ]);
    expect(toolNames((await answer('live-actions', '+12895550105')).started)).toEqual([
      'save_lead_details',
      'send_sms',
      'update_crm',
      'record_do_not_contact',
      'end_call',
      'hangup',
    ]);
  });

  it('gives the re-engagement call what the lead said months ago', async () => {
    const { answer } = setup();
    const { started } = await answer('follow-up');
    expect(started.dynamic_variables.knownInfo).toContain('$450,000');
  });

  it('keeps the buyer demo on the default script and questions, with a greeting that names the demo', async () => {
    const { answer } = setup();
    const { started } = await answer('buyer-qualification');
    expect(started.greeting).toBe(
      'Hi Priya, this is an AI assistant calling on behalf of RealtyVA. This is your Buyer Lead Qualification demo: I’ll call you the way I call every new buyer lead. Are you looking to buy a home sometime soon?'.replace('’', "'"),
    );
    // The app's buyer script, minus its own ending (the demo's end_call rules replace it).
    const script = DEFAULT_TEMPLATE.instructions.replace(/\n*# Ending the call\n[^#]*$/, '');
    expect(started.assistant.instructions.startsWith(script)).toBe(true);
    expect(started.assistant.instructions).toContain('# Wrap up');
    expect(started.assistant.instructions.match(/# Ending the call/g)).toHaveLength(1);
    expect(started.assistant.instructions).not.toContain('then use the hangup tool. Never stay silent');
    expect(started.dynamic_variables.questionsToAsk).toContain('price range');
  });

  it('opens every demo by naming it, each with its own greeting', async () => {
    const { answer } = setup();
    const greetings: string[] = [];
    for (const [i, s] of DEFAULT_SCENARIOS.filter((x) => x.enabled).entries()) {
      const { started } = await answer(s.slug, `+1289555020${i}`);
      const shortName = s.label.replace(' to Agent', '').replace(' & Nurturing', '').replace(' During Calls', '');
      expect(started.greeting).toMatch(new RegExp(`(This is your|for your) ${shortName} demo`));
      // Every call ends itself: the shared ending rules are in every prompt.
      expect(started.assistant.instructions).toContain('never wait for the person to say "bye"');
      expect(started.dynamic_variables.demo_name).toBe(s.label);
      expect(started.assistant.instructions).toContain('{{demo_name}}');
      greetings.push(started.greeting);
    }
    expect(new Set(greetings).size).toBe(greetings.length);
  });

  it('gets the transfer call to the transfer fast: a short question list and an offer to connect', () => {
    const transfer = DEFAULT_SCENARIOS.find((s) => s.slug === 'call-transfer')!.config;
    expect(transfer.questions.length).toBeLessThanOrEqual(3);
    expect(transfer.instructions).toContain('connect you with one of our agents right now');
    expect(transfer.instructions).toContain('do not mention transferring until then');
  });

  it('uses the first scenario when none is picked (an older form)', async () => {
    const { service, bodies } = setup();
    await service.request({ firstName: 'Priya', phone: '+12895550100' }, 'ip');
    expect(JSON.parse(Buffer.from(bodies('/v2/calls')[0].client_state, 'base64').toString()).scenario).toBe('buyer-qualification');
  });

  it('refuses a scenario that is unknown or disabled, before counting any limit', async () => {
    const rows = DEFAULT_SCENARIOS.map((s) => (s.slug === 'follow-up' ? { ...s, enabled: false } : s));
    const { service, store, fetchMock } = setup(rows);
    await expect(service.request({ firstName: 'Priya', phone: '+12895550100', scenario: 'follow-up' }, 'ip')).rejects.toThrow(/not available/);
    await expect(service.request({ firstName: 'Priya', phone: '+12895550100', scenario: 'made-up' }, 'ip')).rejects.toThrow(/not available/);
    expect(store.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await service.listScenarios()).map((s) => s.slug)).not.toContain('follow-up');
  });

  it('runs a scenario added to the table, with no code change', async () => {
    const extra: DemoScenarioRecord = {
      slug: 'open-house-follow-up',
      label: 'Open House Follow-up',
      summary: 'Follows up after an open house',
      description: 'Calls a visitor after an open house.',
      example: '“I liked the kitchen.”',
      icon: 'sparkles',
      enabled: true,
      sortOrder: 70,
      config: { greeting: 'Hi {{firstName}}, thanks for visiting the open house!', instructions: '# Role\nFollow up.', callContext: 'Open house.', questions: [], capabilities: ['appointment_booking'] },
    };
    const { answer } = setup([...DEFAULT_SCENARIOS, extra]);
    const { started } = await answer('open-house-follow-up');
    expect(started.greeting).toBe('Hi Priya, thanks for visiting the open house!');
    expect(toolNames(started)).toEqual(['check_availability', 'book_appointment', 'end_call', 'hangup']);
  });

  it('carries on with the built-in scenarios while the table cannot be read', async () => {
    const { service, answer } = setup(new Error('relation "demo_scenarios" does not exist'));
    expect(await service.listScenarios()).toHaveLength(7);
    expect((await answer('seller-qualification')).started.greeting).toContain('Seller Lead Qualification demo');
  });
});

describe('demo call limits', () => {
  it('calls one number up to three times a day, then refuses the fourth', async () => {
    const { service } = setup();
    const ask = () => service.request({ firstName: 'Priya', phone: '+12895550100', scenario: 'buyer-qualification' }, 'ip');
    await ask();
    await ask();
    await ask();
    await expect(ask()).rejects.toThrow(/already had its 3 demo calls today/);
  });

  it('keeps the site-wide daily total at 50', async () => {
    const { service, store } = setup();
    store.set(`demo-call:day:${new Date().toISOString().slice(0, 10)}`, '50');
    await expect(service.request({ firstName: 'Priya', phone: '+12895550100' }, 'ip')).rejects.toThrow(/all its calls for today/);
  });
});

describe('demo call tools', () => {
  const call = async (scenario: string) => {
    const s = setup();
    const { started } = await s.answer(scenario);
    const token = tokenOf(started);
    return { ...s, started, token, use: (tool: string, body: object = {}) => s.tools.handle(token, tool, body as Record<string, unknown>) };
  };

  it('points every tool at this call’s own token on the public API', async () => {
    const { started, token } = await call('buyer-qualification');
    expect(token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    for (const t of started.assistant.tools.filter((x: any) => x.type === 'webhook')) {
      expect(t.webhook.url).toBe(`https://api.example.com/api/demo-call/tools/${token}/${t.webhook.name}`);
    }
  });

  it('saves qualification answers and says what is still to ask', async () => {
    const { use } = await call('seller-qualification');
    const first = await use('save_lead_details', { address: 'Maple Street', timeline: 'this spring', unknown_key: 'x' });
    expect(first.ok).toBe(true);
    expect(first.saved).toEqual(['address', 'timeline']);
    expect(first.still_to_ask).toHaveLength(4);
    expect(first.say).toContain('What kind of home');
  });

  it('offers times, books one, and moves it when the person changes their mind', async () => {
    const { use } = await call('appointment-scheduling');
    const slots = (await use('check_availability', { preference: 'Thursday afternoon' })).slots as string[];
    expect(slots).toHaveLength(12);
    const booked = await use('book_appointment', { slot: slots[0], meeting_type: 'viewing' });
    expect(booked).toMatchObject({ ok: true, slot: slots[0] });
    // With texting, the booking goes straight to the confirmation text, which explains both.
    expect(booked.say).toContain('call send_sms with the confirmation straight away');
    const text = await use('send_sms', { message: 'Your viewing is booked for tomorrow at 10 AM.' });
    expect(text.say).toContain('Since this is a demo, nothing is really booked or sent');
    expect(text.say).toContain('Never say the text is on its way');
    expect(text.say).toContain('"Your viewing is booked for tomorrow at 10 AM."');
    expect(await use('book_appointment', { slot: slots[2] })).toMatchObject({ ok: true, slot: slots[2], released: slots[0] });
  });

  it('“sends” a confirmation text without texting anyone', async () => {
    const { use, fetchMock } = await call('appointment-scheduling');
    const before = fetchMock.mock.calls.length;
    const r = await use('send_sms', { message: 'Your viewing is booked for tomorrow at 1 PM.' });
    expect(r).toMatchObject({ ok: true, message: 'Your viewing is booked for tomorrow at 1 PM.' });
    expect(fetchMock.mock.calls.length).toBe(before);
    expect((await use('send_sms', {})).ok).toBe(false);
  });

  it('takes every real-time action on the live-actions call', async () => {
    const { use } = await call('live-actions');
    await use('save_lead_details', { budget: '$600k' });
    const crm = await use('update_crm', { status: 'qualified', note: 'Needs a big backyard' });
    expect(crm.record).toMatchObject({ name: 'Priya', status: 'qualified', budget: '$600k' });
    expect((await use('send_sms', { message: 'Your search: 3 beds under $600k with a yard.' })).ok).toBe(true);
    // Booking and transfer belong to their own demos, so this call refuses them.
    expect((await use('book_appointment', { slot: 'tomorrow at 10 AM' })).ok).toBe(false);
    expect((await use('transfer_to_agent', { reason: 'requested_agent', summary: 'Priya, 600k' })).ok).toBe(false);
    expect((await use('record_do_not_contact', { note: 'stop calling me' })).ok).toBe(true);
    // After "do not contact", nothing more is texted.
    expect((await use('send_sms', { message: 'hi' })).ok).toBe(false);
  });

  it('ends every scenario’s call itself, right after the goodbye is spoken', async () => {
    vi.useFakeTimers();
    try {
      for (const slug of DEFAULT_SCENARIOS.filter((x) => x.enabled).map((x) => x.slug)) {
        const { use, fetchMock, started } = await call(slug);
        // Every scenario has end_call, and its prompt says to use it before the goodbye.
        expect(toolNames(started)).toContain('end_call');
        expect(started.assistant.instructions).toContain('Never say goodbye before calling end_call');
        const goodbye = 'Thanks so much, Priya. Have a great day, goodbye!';
        const r = await use('end_call', { goodbye });
        expect(r).toMatchObject({ ok: true, goodbye });
        expect(r.say).toContain(`"${goodbye}"`);
        const hangups = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/calls/ccid-1/actions/hangup')).length;
        const before = hangups();
        // Not before the line has been said…
        await vi.advanceTimersByTimeAsync(goodbyeMs(goodbye) - 100);
        expect(hangups()).toBe(before);
        // …then at once.
        await vi.advanceTimersByTimeAsync(200);
        expect(hangups()).toBe(before + 1);
        // A second end_call does not hang up twice.
        expect((await use('end_call', { goodbye: 'Bye!' })).say).toContain('Say nothing more');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(hangups()).toBe(before + 1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('times the hangup to the goodbye’s length: a few seconds, never cut short', () => {
    expect(goodbyeMs('Bye!')).toBeGreaterThan(1500);
    expect(goodbyeMs('Thanks so much, Priya. Have a great day, goodbye!')).toBeLessThan(7000);
    expect(goodbyeMs('a'.repeat(100))).toBeGreaterThan(goodbyeMs('a'.repeat(50)));
  });

  it('explains a booking without texting as a demo booking, and a first CRM note as a practice record', async () => {
    const seller = await call('seller-qualification');
    const slot = ((await seller.use('check_availability')).slots as string[])[0];
    const booked = await seller.use('book_appointment', { slot, meeting_type: 'valuation visit' });
    expect(booked.say).toContain('since this is a demo nothing is really booked');
    expect(booked.say).toContain('end the call with end_call');
    const live = await call('live-actions');
    expect((await live.use('update_crm', { status: 'qualified', note: 'Needs a yard' })).say).toContain('only a practice record');
    expect((await live.use('update_crm', { status: 'qualified', note: 'Budget 500k' })).say).not.toContain('practice record');
  });

  it('answers listing questions from the scenario’s property', async () => {
    const { use } = await call('property-inquiry');
    const r = await use('get_property_details');
    expect(r.ok).toBe(true);
    expect((r.property as Record<string, string>).price).toBe('$549,000');
  });

  it('simulates the agent transfer: nobody is rung, the AI explains, and only once', async () => {
    const { use, fetchMock } = await call('call-transfer');
    const before = fetchMock.mock.calls.length;
    const r = await use('transfer_to_agent', { reason: 'requested_agent', summary: 'Priya, pre-approved for 600k, wants a Saturday showing' });
    expect(r).toMatchObject({ ok: true, mode: 'simulated', agent: 'Sarah' });
    // Says plainly it's a demo that can't reach a real person, never reads the summary out, and ends the call.
    expect(r.say).toContain('you cannot put them through to a real person');
    expect(r.say).toContain('Do not read out the summary');
    expect(r.say).toContain('end the call with end_call');
    // The summary goes to the (future) agent, not into what the AI says.
    expect(r.handoff_summary).toBe('Priya, pre-approved for 600k, wants a Saturday showing');
    expect(r.say).not.toContain('Priya, pre-approved');
    expect(fetchMock.mock.calls.length).toBe(before);
    expect((await use('transfer_to_agent', { reason: 'requested_agent', summary: 'again' })).ok).toBe(false);
  });

  it('refuses a tool the scenario does not have', async () => {
    const { use } = await call('buyer-qualification');
    expect((await use('transfer_to_agent', { reason: 'requested_agent', summary: 'x' })).ok).toBe(false);
    expect((await use('get_property_details')).ok).toBe(false);
    expect((await use('send_sms', { message: 'hi' })).ok).toBe(false);
    expect((await use('record_do_not_contact', {})).ok).toBe(false);
  });

  it('refuses an unknown or malformed token', async () => {
    const { tools } = setup();
    expect((await tools.handle('A'.repeat(32), 'check_availability', {})).ok).toBe(false);
    expect((await tools.handle('../../etc', 'check_availability', {})).ok).toBe(false);
  });
});

describe('scenario config', () => {
  it('drops unknown capabilities and malformed questions; refuses a config with no greeting', () => {
    const cfg = parseConfig({
      greeting: 'Hi',
      instructions: 'Do it',
      questions: [{ key: 'ok_key', question: 'Q?' }, { key: 'Bad Key', question: 'Q?' }, { key: 'ok_key', question: 'dup' }, { key: 'x' }],
      capabilities: ['qualification', 'launch_rockets', 'qualification'],
      transfer: { mode: 'teleport' },
    });
    expect(cfg?.questions.map((q) => q.key)).toEqual(['ok_key']);
    expect(cfg?.capabilities).toEqual(['qualification']);
    expect(cfg?.transfer?.mode).toBe('simulated');
    expect(parseConfig({ instructions: 'x' })).toBeNull();
    expect(parseConfig(null)).toBeNull();
  });

  it('tells the AI how to use only the tools the call has', () => {
    const transfer = DEFAULT_SCENARIOS.find((s) => s.slug === 'call-transfer')!.config;
    const text = demoInstructions(transfer);
    expect(text).toContain('transfer_to_agent');
    expect(text).not.toContain('book_appointment');
    expect(text).toContain('{{questionsToAsk}}');
    expect(demoTools({ ...transfer, capabilities: [] }, 'https://x').map((t: any) => t.webhook?.name ?? t.type)).toEqual(['end_call', 'hangup']);
  });

  it('keeps every starting greeting within Telnyx’s 3000 characters and every question key tool-safe', () => {
    for (const s of DEFAULT_SCENARIOS) {
      expect(parseConfig(s.config)).toEqual(s.config);
      expect(s.config.greeting.length).toBeLessThanOrEqual(3000);
    }
  });

  it('offers morning, midday and afternoon times on the next four days but Sunday', () => {
    const monday = openSlots(new Date('2026-12-14T12:00:00Z'));
    expect(monday.slice(0, 3)).toEqual(['tomorrow at 10 AM', 'tomorrow at 1 PM', 'tomorrow at 4 PM']);
    expect(monday.at(-1)).toBe('Friday at 4 PM');
    const friday = openSlots(new Date('2026-12-18T12:00:00Z'));
    expect([...new Set(friday.map((s) => s.split(' at ')[0]))]).toEqual(['tomorrow', 'Monday', 'Tuesday', 'Wednesday']);
  });
});

describe('DemoScenarioService.seed', () => {
  it('fills an empty table with the starting scenarios, and leaves a filled one alone', async () => {
    const empty = fakePrisma([]);
    expect(await new DemoScenarioService(empty as any).seed()).toBe(8);
    const filled = fakePrisma(DEFAULT_SCENARIOS);
    expect(await new DemoScenarioService(filled as any).seed()).toBe(0);
    expect(filled.demoScenario.createMany).not.toHaveBeenCalled();
  });
});
