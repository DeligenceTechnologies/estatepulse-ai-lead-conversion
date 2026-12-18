import { afterEach, describe, expect, it, vi } from 'vitest';
import { DemoCallService } from './demo-call.service';
import { DemoScenarioService } from './demo-scenario.service';
import { DEFAULT_TEMPLATE } from '@/telnyx/assistant.service';
import { qualificationSection } from '@/telnyx/qualification';
import { DEFAULT_SCENARIOS, demoInstructions, demoTools, parseConfig, type DemoScenarioRecord } from './demo-scenarios';
import { DemoToolsService, LISTEN_MS, goodbyeMs, onlyFarewell, openSlots } from './demo-tools.service';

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
    expect(new Set(greetings).size).toBe(1);
  });

  it('follows the picked scenario: a seller call asks seller questions, not buyer ones', async () => {
    const { answer } = setup();
    const { started } = await answer('seller-qualification');
    expect(started.greeting).toBe('Hi Priya, this is an AI assistant calling on behalf of RealtyVA. How may I help you today?');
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
    // Enough made-up history to read back when they ask what they told us.
    expect(started.dynamic_variables.knownInfo).toContain('18 Birchwood Drive');
    expect(started.dynamic_variables.knownInfo).toContain('fenced backyard');
    expect(started.assistant.instructions).toContain('If they ask what they told you before');
    expect(started.assistant.instructions).toContain('Never say these details are made up');
  });

  it('keeps the buyer demo on the default script and questions, with the plain greeting', async () => {
    const { answer } = setup();
    const { started } = await answer('buyer-qualification');
    expect(started.greeting).toBe('Hi Priya, this is an AI assistant calling on behalf of RealtyVA. How may I help you today?');
    // The app's buyer script, minus its own ending (the demo's end_call rules replace it) and its
    // promises of a human (nobody follows up after a demo, and it has no transfer).
    const script = DEFAULT_TEMPLATE.instructions
      .replace(/\n*# Ending the call\n[^#]*$/, '')
      .replace(', and offer to have a human agent follow up.', '.')
      .replace(', and escalate to a human whenever uncertain.', '.');
    expect(started.assistant.instructions.startsWith(script)).toBe(true);
    expect(started.assistant.instructions).toContain('# Wrap up');
    expect(started.assistant.instructions.match(/# Ending the call/g)).toHaveLength(1);
    expect(started.assistant.instructions).not.toContain('then use the hangup tool. Never stay silent');
    expect(started.dynamic_variables.questionsToAsk).toContain('price range');
  });

  it('opens every demo with the same plain greeting, and starts the scenario after the first reply', async () => {
    const { answer } = setup();
    for (const [i, s] of DEFAULT_SCENARIOS.filter((x) => x.enabled).entries()) {
      const { started } = await answer(s.slug, `+1289555020${i}`);
      expect(started.greeting).toBe('Hi Priya, this is an AI assistant calling on behalf of RealtyVA. How may I help you today?');
      expect(started.greeting).not.toContain('demo');
      expect(started.assistant.instructions).toContain('Never tell them this is a demo');
      // Every call ends itself: the shared ending rules are in every prompt.
      expect(started.assistant.instructions).toContain('never wait for the person to say "bye"');
      expect(started.dynamic_variables.demo_name).toBe(s.label);
      expect(started.assistant.instructions).toContain('{{demo_name}}');
    }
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
    expect((await answer('seller-qualification')).started.assistant.instructions).toContain('Never give a price');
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
    // With texting, the booking goes straight to the confirmation text, whose reply explains both.
    expect(booked.say).toContain('Call send_sms with the confirmation now, before saying anything');
    const text = await use('send_sms', { message: 'Your viewing is booked for tomorrow at 10 AM.' });
    // Seen on a live call: the time was never said aloud, only "your booking".
    expect(text.say).toContain(`they are booked for ${slots[0]}`);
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

  /** Makes Telnyx's copy of the conversation (newest first) read as `msgs`. */
  const transcript = (fetchMock: any, msgs: { role: string; text: string }[]) =>
    fetchMock.mockImplementation(async (url: string) => {
      const u = String(url);
      const body = u.includes('/ai/conversations/c1/messages') ? { data: msgs } : u.includes('/ai/conversations?') ? { data: [{ id: 'c1' }] } : {};
      return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
    });
  const hangupsOf = (fetchMock: any) => () => fetchMock.mock.calls.filter(([url]: [string]) => String(url).endsWith('/calls/ccid-1/actions/hangup')).length;
  const goodbye = 'Thanks so much for your time. Have a great day, goodbye!';

  it('ends every scenario’s call itself: after the goodbye, and a pause for the person to answer it', async () => {
    vi.useFakeTimers();
    try {
      for (const slug of DEFAULT_SCENARIOS.filter((x) => x.enabled).map((x) => x.slug)) {
        const { use, fetchMock, started } = await call(slug);
        // Every scenario has end_call, and its prompt says to use it before the goodbye.
        expect(toolNames(started)).toContain('end_call');
        expect(started.assistant.instructions).toContain('Never say goodbye before calling end_call');
        expect(started.assistant.instructions).toContain('Never answer a goodbye with another goodbye');
        const r = await use('end_call', { goodbye });
        expect(r).toMatchObject({ ok: true, goodbye });
        expect(r.say).toContain(`"${goodbye}"`);
        const hangups = hangupsOf(fetchMock);
        const before = hangups();
        // Not while the line is said, nor while they may still answer it…
        await vi.advanceTimersByTimeAsync(goodbyeMs(goodbye) + LISTEN_MS - 100);
        expect(hangups()).toBe(before);
        // …then, with nothing said, at once.
        await vi.advanceTimersByTimeAsync(200);
        expect(hangups()).toBe(before + 1);
        // An end_call after that does not hang up twice.
        expect((await use('end_call', { goodbye: 'Bye!' })).say).toBe('The call has ended.');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(hangups()).toBe(before + 1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('hangs up on a "bye" back, with no second goodbye from the AI', async () => {
    vi.useFakeTimers();
    try {
      const { use, fetchMock } = await call('seller-qualification');
      await use('end_call', { goodbye });
      const hangups = hangupsOf(fetchMock);
      transcript(fetchMock, [
        { role: 'user', text: 'Okay, bye bye. Thank you!' },
        { role: 'assistant', text: goodbye },
      ]);
      // The AI reacts to the "bye" by ending again: the call is cut there and then.
      expect((await use('end_call', { goodbye: 'Bye!' })).say).toBe('The call has ended.');
      await vi.advanceTimersByTimeAsync(0);
      expect(hangups()).toBe(1);
      // And the pending check does not hang up a second time.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(hangups()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hangs up after the pause when the person only said goodbye back', async () => {
    vi.useFakeTimers();
    try {
      const { use, fetchMock } = await call('seller-qualification');
      await use('end_call', { goodbye });
      transcript(fetchMock, [
        { role: 'user', text: 'Thanks, you too.' },
        { role: 'assistant', text: goodbye },
      ]);
      await vi.advanceTimersByTimeAsync(goodbyeMs(goodbye) + LISTEN_MS + 100);
      expect(hangupsOf(fetchMock)()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the call open when the person asks something after the goodbye, and ends it after the answer', async () => {
    vi.useFakeTimers();
    try {
      const { use, fetchMock } = await call('seller-qualification');
      await use('end_call', { goodbye });
      const hangups = hangupsOf(fetchMock);
      transcript(fetchMock, [
        { role: 'user', text: 'Wait, what time was the visit again?' },
        { role: 'assistant', text: goodbye },
      ]);
      await vi.advanceTimersByTimeAsync(goodbyeMs(goodbye) + LISTEN_MS + 100);
      expect(hangups()).toBe(0);
      // The AI answers and says goodbye again: a fresh goodbye, timed afresh.
      const again = 'It is tomorrow at 10 AM. Have a great day, goodbye!';
      expect((await use('end_call', { goodbye: again })).say).toContain(`"${again}"`);
      transcript(fetchMock, [
        { role: 'assistant', text: again },
        { role: 'user', text: 'Wait, what time was the visit again?' },
        { role: 'assistant', text: goodbye },
      ]);
      await vi.advanceTimersByTimeAsync(goodbyeMs(again) + LISTEN_MS + 100);
      expect(hangups()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('tells a goodbye back from anything more', () => {
    for (const said of ['', 'Bye!', 'Okay bye bye', 'Thanks, you too.', 'Thank you so much, have a good day!', 'Alright, take care. Bye.', 'Cheers, see ya']) {
      expect(onlyFarewell(said)).toBe(true);
    }
    for (const said of ['Wait, what time was it?', 'Actually can you text me the address?', 'Bye, but call me next week', 'No']) {
      expect(onlyFarewell(said)).toBe(false);
    }
  });

  it('times the hangup to the goodbye’s length: a few seconds, never cut short', () => {
    expect(goodbyeMs('Bye!')).toBeGreaterThan(1500);
    expect(goodbyeMs('Thanks so much, Priya. Have a great day, goodbye!')).toBeLessThan(7000);
    expect(goodbyeMs('a'.repeat(100))).toBeGreaterThan(goodbyeMs('a'.repeat(50)));
  });

  it('keeps a last confirmation and the goodbye together in end_call, so none of it is cut off', async () => {
    const { use, started } = await call('seller-qualification');
    expect(started.assistant.instructions).toContain('anything you say before end_call is not waited for and gets cut off');
    expect(started.assistant.instructions).not.toContain('never inside the goodbye');
    const long =
      "Your valuation visit is set for tomorrow at 10 AM. Since this is a demo nothing is really booked, but on a live account it would now be in the agent's calendar and you would get a confirmation text. Thanks so much for trying the demo, Priya. Goodbye!";
    expect(long.length).toBeGreaterThan(200);
    expect((await use('end_call', { goodbye: long })).goodbye).toBe(long);
  });

  it('explains a booking without texting as a demo booking, and a first CRM note as a practice record', async () => {
    const seller = await call('seller-qualification');
    const slot = ((await seller.use('check_availability')).slots as string[])[0];
    const booked = await seller.use('book_appointment', { slot, meeting_type: 'valuation visit' });
    expect(booked.say).toContain('since this is a demo nothing is really booked');
    expect(booked.say).toContain('end the call with end_call, with both sentences and then your thanks and goodbye as its goodbye');
    const live = await call('live-actions');
    const sent = await live.use('send_sms', { message: 'Your search: 3 beds under $600k.' });
    expect(sent.say).toContain('end the call with end_call, with this and then your thanks and goodbye as its goodbye');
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
    expect(r.say).toContain('end the call with end_call, with those sentences and then your thanks and goodbye as its goodbye');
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

  it('never steers a call toward booking or a handover it has no tool for', () => {
    const prompt = (slug: string) => demoInstructions(DEFAULT_SCENARIOS.find((s) => s.slug === slug)!.config);
    for (const slug of ['call-transfer', 'live-actions']) {
      const text = prompt(slug);
      expect(text).not.toContain('move on to booking a meeting');
      expect(text).not.toContain('after you book');
      expect(text).toContain('When none are left, move on to what this demo is for');
      expect(text).toContain("  - booking a meeting (a consultation, showing, valuation visit or viewing): on a live account, you book it straight into the agent's calendar.");
    }
    expect(prompt('call-transfer')).toContain('- In this demo you can do these, each with its tool: putting the call through to an agent.');
    expect(prompt('live-actions')).toContain('  - putting the call through to an agent: on a live account, you put them straight through to the agent on duty.');
    expect(prompt('appointment-scheduling')).toContain('you can do these, each with its tool: booking a meeting (a consultation, showing, valuation visit or viewing); texting them.');
  });

  it('takes the buyer script’s promises of a human out, and says what a live account does instead', () => {
    const text = demoInstructions(DEFAULT_SCENARIOS.find((s) => s.slug === 'buyer-qualification')!.config);
    expect(text).not.toContain('offer to have a human agent follow up');
    expect(text).not.toContain('escalate to a human');
    expect(text).toContain('If asked, say plainly that you are an AI assistant for {{brokerage}}.');
    expect(text).toContain('Never give legal advice, never guarantee mortgage approval.');
    expect(text).toContain('- Not in this demo, with what you do on a live account instead:\n  - putting the call through to an agent: on a live account, you put them straight through to the agent on duty.');
    expect(text).toContain('this demo shows "{{demo_name}}"');
    expect(text).toContain('Nobody will call, text or check back with them after this demo: not you and not the team.');
    expect(text).toContain('everything you write is spoken aloud');
  });

  it('does the same for scenario rows saved before these rules, as the table already holds them', () => {
    // A row as seeded on 2026-12-16: the old ending, the old wrap-up, the old sms rule's world.
    const old = parseConfig({
      greeting: 'Hi',
      instructions:
        '# Role\nYou are calling a buyer.\n\n# Wrap up\nIf they are not ready yet, thank them, say an agent will follow up, and wrap up.' +
        '\n\n# Ending the call\nOnce you are done, thank them, say a short goodbye, then use the hangup tool. Never stay silent on the line after saying goodbye.',
      questions: [{ key: 'budget', question: 'What price range are you working with?' }],
      capabilities: ['qualification', 'sms', 'crm_update', 'opt_out'],
    })!;
    const text = demoInstructions(old);
    expect(text.match(/# Ending the call/g)).toHaveLength(1);
    expect(text).not.toContain('booking a meeting or wrapping up');
    expect(text).toContain('say it as what happens on a live account');
    expect(text).toContain('  - booking a meeting (a consultation');
  });

  it('leaves the app’s own qualification section word for word', () => {
    // assistant.service finds the section in a customer's saved prompt by this exact text.
    expect(qualificationSection()).toContain('If the lead would rather not answer one, move on without pushing. When none are left, move on to booking a meeting or wrapping up.');
    expect(qualificationSection('Then stop.')).toContain('move on without pushing. Then stop.');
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
