import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoCallService } from './demo-call.service';
import { DemoScenarioService } from './demo-scenario.service';
import { DEFAULT_SCENARIOS, DEMO_VOICE, type DemoScenarioRecord } from './demo-scenarios';
import { DemoToolsService } from './demo-tools.service';

const sig = vi.hoisted(() => ({ ok: true }));
vi.mock('@/common/utils/crypto', () => ({ verifyTelnyxSignature: () => sig.ok }));

const ENV = {
  DEMO_TELNYX_API_KEY: 'KEY_demo',
  DEMO_TELNYX_FROM_NUMBER: '+15550001234',
  DEMO_TELNYX_PUBLIC_KEY: 'pub',
  PUBLIC_API_URL: 'https://api.example.com/',
  DEMO_CALL_COUNTRIES: '+1,+91',
  DEMO_CALL_DAILY_LIMIT: 50,
  DEMO_CALL_PER_IP_PER_HOUR: 3,
  DEMO_CALL_PER_NUMBER_PER_DAY: 1,
};

type Reply = { ok: boolean; status?: number; body?: unknown };

function setup(
  env: Record<string, unknown> = {},
  replies: (url: string, init: RequestInit) => Reply | undefined = () => undefined,
  rows: DemoScenarioRecord[] = DEFAULT_SCENARIOS,
) {
  const store = new Map<string, number | string>();
  const client = {
    incr: vi.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) + 1;
      store.set(k, n);
      return n;
    }),
    expire: vi.fn(),
    get: vi.fn(async (k: string) => (store.get(k) as string) ?? null),
    set: vi.fn(async (k: string, v: string, ...flags: unknown[]) => {
      if (flags.includes('NX') && store.has(k)) return null;
      store.set(k, v);
      return 'OK';
    }),
    decr: vi.fn(async (k: string) => {
      const n = Number(store.get(k) ?? 0) - 1;
      store.set(k, n);
      return n;
    }),
  };
  const values: Record<string, unknown> = { ...ENV, ...env };
  const config = { get: vi.fn((k: string) => values[k]) };
  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const r = replies(url, init) ?? defaultReply(url);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body ?? {});
    return { ok: r.ok, status: r.status ?? (r.ok ? 200 : 500), text: async () => text, json: async () => JSON.parse(text) };
  });
  vi.stubGlobal('fetch', fetchMock);
  const redis = { client } as any;
  // The scenarios as the table holds them: findMany answers with the enabled rows in order.
  const prisma = {
    demoScenario: {
      findMany: vi.fn(async () => rows.filter((r) => r.enabled).sort((a, b) => a.sortOrder - b.sortOrder)),
      count: vi.fn(async () => rows.length),
      createMany: vi.fn(),
    },
  };
  const tools = new DemoToolsService(redis, config as any);
  const service = new DemoCallService(redis, config as any, new DemoScenarioService(prisma as any), tools);
  const calls = (part: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(part));
  /** The URL and parsed JSON body of the nth request to a path. */
  const sent = (part: string, n = 0) => {
    const call = calls(part)[n];
    if (!call) throw new Error(`no request to ${part}`);
    return { url: String(call[0]), body: JSON.parse(String(call[1]?.body ?? '{}')) };
  };
  return { service, store, fetchMock, calls, sent, tools };
}

function defaultReply(url: string): Reply {
  if (url.includes('/turnstile/')) return { ok: true, body: { success: true } };
  if (url.includes('/phone_numbers')) return { ok: true, body: { data: [{ connection_id: 'conn-1' }] } };
  if (url.endsWith('/ai/assistants')) return { ok: true, body: { data: { id: 'asst-1' } } };
  return { ok: true, body: { data: { call_control_id: 'ccid-1' } } };
}

const form = { firstName: 'Priya', phone: '+1 (289) 555-0100' };
const answered = (state: object) => ({
  data: { event_type: 'call.answered', payload: { call_control_id: 'ccid-1', client_state: Buffer.from(JSON.stringify(state)).toString('base64') } },
});

describe('DemoCallService', () => {
  beforeEach(() => {
    sig.ok = true;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('dials from the demo number through the app the number is assigned to', async () => {
    const { service, sent } = setup();
    await service.request(form, '1.2.3.4');
    const { body } = sent('/v2/calls');
    expect(body).toMatchObject({ connection_id: 'conn-1', to: '+12895550100', from: '+15550001234', webhook_url: 'https://api.example.com/api/demo-call/events' });
    expect(JSON.parse(Buffer.from(body.client_state, 'base64').toString())).toEqual({ demo: 1, firstName: 'Priya', scenario: 'buyer-qualification' });
  });

  it('creates the demo assistant once, with the default script, and remembers it', async () => {
    const { service, calls, sent, store } = setup();
    await service.request(form, 'ip');
    await service.request({ ...form, phone: '+12895550101' }, 'ip');
    expect(calls('/ai/assistants')).toHaveLength(1);
    const { body } = sent('/ai/assistants');
    expect(body.instructions).toContain('You are an AI');
    expect(body.instructions).toContain('{{questionsToAsk}}');
    expect(store.get('demo-call:assistant-id')).toBe('asst-1');
  });

  it('uses the configured assistant and connection without looking anything up', async () => {
    const { service, calls, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env', DEMO_TELNYX_CONNECTION_ID: 'conn-env' });
    await service.request(form, 'ip');
    // No assistant is created (its voice is still brought in line: below).
    expect(calls('/ai/assistants').filter(([url]) => String(url).endsWith('/ai/assistants'))).toHaveLength(0);
    expect(calls('/phone_numbers')).toHaveLength(0);
    expect(sent('/v2/calls').body.connection_id).toBe('conn-env');
  });

  it('gives the assistant the demo voice once, before ringing, never after the person answers', async () => {
    const { service, fetchMock, calls, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
    await service.request(form, 'ip');
    await service.request({ ...form, phone: '+12895550101' }, 'ip');
    const patches = calls('/ai/assistants/asst-env');
    expect(patches).toHaveLength(1);
    expect(patches[0][1]?.method).toBe('PATCH');
    expect(JSON.parse(String(patches[0][1]?.body)).voice_settings).toEqual(DEMO_VOICE);
    const urls = fetchMock.mock.calls.map(([url]) => String(url));
    expect(urls.findIndex((u) => u.includes('/ai/assistants/asst-env'))).toBeLessThan(urls.findIndex((u) => u.endsWith('/v2/calls')));
    const state = JSON.parse(Buffer.from(sent('/v2/calls').body.client_state, 'base64').toString());
    await service.onEvent(answered(state), { signature: 's', timestamp: 't', rawBody: Buffer.from('') });
    expect(calls('/ai/assistants/asst-env')).toHaveLength(1);
    expect(calls('ai_assistant_start')).toHaveLength(1);
  });

  it('still rings when the voice cannot be updated, and tries again on the next call', async () => {
    const { service, calls } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' }, (url, init) =>
      url.includes('/ai/assistants/asst-env') && init.method === 'PATCH' ? { ok: false, status: 503, body: 'down' } : undefined,
    );
    await service.request(form, 'ip');
    await service.request({ ...form, phone: '+12895550101' }, 'ip');
    expect(calls('/v2/calls')).toHaveLength(2);
    expect(calls('/ai/assistants/asst-env')).toHaveLength(2);
  });

  it('does not re-send the voice to an assistant it has just created with it', async () => {
    const { service, calls } = setup();
    await service.request(form, 'ip');
    expect(calls('/ai/assistants')).toHaveLength(1);
    expect(calls('/ai/assistants/asst-1')).toHaveLength(0);
  });

  it('dials nothing for a bot that filled the hidden field', async () => {
    const { service, fetchMock } = setup();
    await service.request({ ...form, website: 'spam.example' }, 'ip');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts the demo number with dashes or spaces', async () => {
    const { service, sent } = setup({ DEMO_TELNYX_FROM_NUMBER: '+1-555-000-1234' });
    await service.request(form, 'ip');
    expect(sent('/v2/calls').body.from).toBe('+15550001234');
  });

  it('dials nothing while PUBLIC_API_URL is localhost, which Telnyx cannot reach', async () => {
    const { service, fetchMock } = setup({ PUBLIC_API_URL: 'http://localhost:4000' });
    await expect(service.request(form, 'ip')).rejects.toThrow(/not available/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is unavailable until the demo account is configured', async () => {
    for (const missing of ['DEMO_TELNYX_API_KEY', 'DEMO_TELNYX_FROM_NUMBER', 'DEMO_TELNYX_PUBLIC_KEY', 'PUBLIC_API_URL']) {
      await expect(setup({ [missing]: undefined }).service.request(form, 'ip')).rejects.toThrow(/not available/);
    }
  });

  it('refuses countries outside the allowed list', async () => {
    const { service, fetchMock } = setup({ DEMO_CALL_COUNTRIES: '+1' });
    await expect(service.request({ ...form, phone: '+44 20 7946 0000' }, 'ip')).rejects.toThrow(/\+1/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls a number once a day', async () => {
    const { service, calls } = setup();
    await service.request(form, 'ip-a');
    await expect(service.request(form, 'ip-b')).rejects.toThrow(/already called this number/);
    expect(calls('/v2/calls')).toHaveLength(1);
  });

  it('calls a number as many times a day as set, then says how many it had', async () => {
    const { service, calls } = setup({ DEMO_CALL_PER_NUMBER_PER_DAY: 3, DEMO_CALL_PER_IP_PER_HOUR: 0 });
    for (let i = 0; i < 3; i++) await service.request(form, 'ip');
    await expect(service.request(form, 'ip')).rejects.toThrow(/this number already had its 3 demo calls today/i);
    expect(calls('/v2/calls')).toHaveLength(3);
  });

  it('allows three tries an hour from one address', async () => {
    const { service } = setup();
    for (const n of ['0101', '0102', '0103']) await service.request({ ...form, phone: `+1289555${n}` }, 'ip');
    await expect(service.request({ ...form, phone: '+12895550104' }, 'ip')).rejects.toThrow(/wait an hour/);
  });

  it('turns the per-visitor and per-number limits off at 0, for testing', async () => {
    const { service, calls } = setup({ DEMO_CALL_PER_IP_PER_HOUR: 0, DEMO_CALL_PER_NUMBER_PER_DAY: 0 });
    for (let i = 0; i < 5; i++) await service.request(form, 'ip');
    expect(calls('/v2/calls')).toHaveLength(5);
  });

  it('stops at the daily total', async () => {
    const { service } = setup({ DEMO_CALL_DAILY_LIMIT: 1 });
    await service.request(form, 'ip-a');
    await expect(service.request({ ...form, phone: '+12895550199' }, 'ip-b')).rejects.toThrow(/all its calls for today/);
  });

  it('lets the number try again when Telnyx refused the call, and gives the call back to the day', async () => {
    const { service, store } = setup({}, (url) => (url.endsWith('/v2/calls') ? { ok: false, status: 422, body: 'bad' } : undefined));
    await expect(service.request(form, 'ip')).rejects.toThrow(/not available/);
    expect(store.get('demo-call:phone:+12895550100')).toBe(0);
    expect(store.get(`demo-call:day:${new Date().toISOString().slice(0, 10)}`)).toBe(0);
  });

  it('ends every demo call after ten minutes', async () => {
    const { service, sent } = setup();
    await service.request(form, 'ip');
    expect(sent('/v2/calls').body.time_limit_secs).toBe(600);
  });

  describe('what the AI says aloud', () => {
    it('refuses a first name that is not a name, so a visitor cannot make the AI read out a message', async () => {
      for (const firstName of ['your card is locked, call 888-555-0100 now', 'Your account is locked', 'Visit evil.example', 'evil.com', 'x'.repeat(41)]) {
        const { service, fetchMock } = setup();
        await expect(service.request({ ...form, firstName }, 'ip')).rejects.toThrow(/first name/);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });

    it('takes names with accents, apostrophes and hyphens', async () => {
      for (const firstName of ['José', "D'Angelo", 'Mary-Jane', 'Zoë', 'Mary Ann', 'J.R.']) {
        const { service, sent } = setup();
        await service.request({ ...form, firstName }, 'ip');
        expect(JSON.parse(Buffer.from(sent('/v2/calls').body.client_state, 'base64').toString()).firstName).toBe(firstName);
      }
    });

    it('greets "there" when the name in the call state is not a name', async () => {
      const { service, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.onEvent(answered({ demo: 1, firstName: 'call 888-555-0100 now' }), {});
      expect(sent('/actions/').body.greeting).toMatch(/^Hi there\b/);
    });

    it('calls on behalf of the company the visitor names', async () => {
      const { service, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.request({ ...form, company: '  Oakline   Realty ' }, 'ip');
      const state = JSON.parse(Buffer.from(sent('/v2/calls').body.client_state, 'base64').toString());
      expect(state).toEqual({ demo: 1, firstName: 'Priya', company: 'Oakline Realty', scenario: 'buyer-qualification' });

      await service.onEvent(answered(state), {});
      const { body } = sent('/actions/');
      expect(body.greeting).toContain('on behalf of Oakline Realty. How may I help you');
      expect(body.dynamic_variables.brokerage).toBe('Oakline Realty');
    });

    it('takes company names with numbers and the marks they use', async () => {
      for (const company of ['RE/MAX Gold', 'Century 21 Homes', 'St. John’s Realty', 'Smith & Co.', 'Riverbank Homes', 'Maison Côté']) {
        const { service, sent } = setup();
        await service.request({ ...form, company }, 'ip');
        expect(JSON.parse(Buffer.from(sent('/v2/calls').body.client_state, 'base64').toString()).company).toBe(company);
      }
    });

    it('refuses a company that could carry a message or sound like a bank or the police', async () => {
      const bad = [
        'Visit evil.com',
        'Call 8885550100',
        'Chase Bank',
        'IRS',
        'Police Department',
        'Canada Revenue CRA',
        'your account is locked today now',
        'x'.repeat(41),
        '!!!',
      ];
      for (const company of bad) {
        const { service, fetchMock } = setup();
        await expect(service.request({ ...form, company }, 'ip')).rejects.toThrow(/company/);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });

    it('calls for RealtyVA when the company in the call state is not a company', async () => {
      const { service, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.onEvent(answered({ demo: 1, firstName: 'Priya', company: 'Fraud Department' }), {});
      expect(sent('/actions/').body.greeting).toContain('on behalf of RealtyVA. How may I help you');
      expect(sent('/actions/').body.dynamic_variables.brokerage).toBe('RealtyVA');
    });
  });

  describe('which +1 numbers it calls', () => {
    it('calls US and Canadian area codes, including the shared Canadian ones', async () => {
      for (const phone of ['+1 512 555 0100', '+1 289 555 0100', '+1 902 555 0100', '+1 867 555 0100']) {
        const { service, calls } = setup();
        await service.request({ ...form, phone }, 'ip');
        expect(calls('/v2/calls')).toHaveLength(1);
      }
    });

    it('refuses Caribbean, toll-free and premium numbers that share +1', async () => {
      for (const phone of ['+1 876 555 0100', '+1 809 555 0100', '+1 268 555 0100', '+1 800 555 0100', '+1 900 555 0100']) {
        const { service, fetchMock } = setup();
        await expect(service.request({ ...form, phone }, 'ip')).rejects.toThrow(/US and Canadian numbers only/);
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });
  });

  describe('bot check (Cloudflare Turnstile)', () => {
    const SECRET = { TURNSTILE_SECRET_KEY: 'turnstile-secret' };

    it('refuses a request without a token when the secret is set, and counts nothing', async () => {
      const { service, fetchMock, store } = setup(SECRET);
      await expect(service.request(form, 'ip')).rejects.toThrow(/complete the check/);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(store.size).toBe(0);
    });

    it('sends the token, secret and visitor address to Cloudflare, then dials', async () => {
      const { service, sent, calls } = setup(SECRET);
      await service.request({ ...form, captchaToken: 'tok' }, '1.2.3.4');
      expect(sent('/turnstile/v0/siteverify').body).toEqual({ secret: 'turnstile-secret', response: 'tok', remoteip: '1.2.3.4' });
      expect(calls('/v2/calls')).toHaveLength(1);
    });

    it('dials nothing and counts nothing when Cloudflare says no', async () => {
      const { service, calls, store } = setup(SECRET, (url) =>
        url.includes('/turnstile/') ? { ok: true, body: { success: false, 'error-codes': ['invalid-input-response'] } } : undefined,
      );
      await expect(service.request({ ...form, captchaToken: 'bad' }, 'ip')).rejects.toThrow(/complete the check/);
      expect(calls('/v2/calls')).toHaveLength(0);
      expect(store.size).toBe(0);
    });

    it('is unavailable in production until the secret is set', async () => {
      const { service, fetchMock } = setup({ NODE_ENV: 'production' });
      await expect(service.request(form, 'ip')).rejects.toThrow(/not available/);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('limits that cannot be worked around', () => {
    it('counts IPv6 visitors per /56, so fresh addresses from one network do not buy fresh tries', async () => {
      const { service } = setup();
      const ips = ['2001:db8:0:1::1', '2001:db8:0:2::1', '2001:db8:0:3::1'];
      for (const [i, ip] of ips.entries()) await service.request({ ...form, phone: `+128955501${10 + i}` }, ip);
      await expect(service.request({ ...form, phone: '+12895550120' }, '2001:db8:0:4::1')).rejects.toThrow(/wait an hour/);
    });

    it('does not use up the daily total on a number that was already called', async () => {
      const { service, calls } = setup({ DEMO_CALL_DAILY_LIMIT: 2, DEMO_CALL_PER_IP_PER_HOUR: 0 });
      await service.request(form, 'ip');
      for (let i = 0; i < 5; i++) await expect(service.request(form, 'ip')).rejects.toThrow(/already called this number/);
      await service.request({ ...form, phone: '+12895550101' }, 'ip');
      expect(calls('/v2/calls')).toHaveLength(2);
    });
  });

  describe('call events', () => {
    it('starts the assistant with the greeting and the questions when the person answers', async () => {
      const { service, sent } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.onEvent(answered({ demo: 1, firstName: 'Priya' }), {});
      const { url, body } = sent('/actions/');
      expect(url).toContain('/calls/ccid-1/actions/ai_assistant_start');
      // The same assistant, with the buyer script and tools for this call.
      expect(body.assistant.id).toBe('asst-env');
      expect(body.assistant.instructions).toContain('home-buyer lead');
      expect(body.greeting).toContain('Hi Priya');
      expect(body.greeting).toContain('RealtyVA');
      expect(body.dynamic_variables.questionsToAsk).toContain('price range');
    });

    it('ignores an event without a valid signature', async () => {
      sig.ok = false;
      const { service, fetchMock } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.onEvent(answered({ demo: 1, firstName: 'Priya' }), {});
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('ignores a call that is not a demo call', async () => {
      const { service, fetchMock } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' });
      await service.onEvent(answered({ leadId: 'x' }), {});
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('hangs up rather than leave the person on a silent line', async () => {
      const { service, calls } = setup({ DEMO_TELNYX_ASSISTANT_ID: 'asst-env' }, (url) =>
        url.includes('ai_assistant_start') ? { ok: false, status: 422, body: 'no' } : undefined,
      );
      await service.onEvent(answered({ demo: 1, firstName: 'Priya' }), {});
      expect(calls('/actions/hangup')).toHaveLength(1);
    });
  });
});
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   