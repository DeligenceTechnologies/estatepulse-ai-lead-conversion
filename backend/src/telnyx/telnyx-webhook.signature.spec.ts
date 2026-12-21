import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { TelnyxWebhookController } from './telnyx-webhook.controller';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
// The portal shows the raw 32-byte key, base64 — the last 32 bytes of the SPKI DER.
const portalKey = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');

const ORG = 'org-1';
const OUR_CALL = 'ccid-we-placed';
const CHAT_LOG = 'Us: Still looking? | Lead: Yes, north side only';
const LAST_TEXT = 'Still looking?';

/** No live transfer is ringing anyone: every call event is a lead's. */
const NO_TRANSFERS = { findAgentLeg: async () => null, onLeadHangup: async () => undefined } as any;

/** An inbox that takes every event as new and runs it at once. */
const INBOX = {
  register: () => undefined,
  accept: async () => 'stored',
  process: async (e: any, handler: (e: any) => Promise<void>) => (await handler(e), 'processed'),
  run: async (e: any, handler: (e: any) => Promise<void>) => (await handler(e), 'processed'),
} as any;

const controller = (savedKey: string): TelnyxWebhookController =>
  new TelnyxWebhookController(
    {
      callByProvider: async (ccid: string) => (ccid === OUR_CALL ? { orgId: ORG, leadId: 'lead-1' } : null),
      leadVariables: async () => ({ firstName: 'Dana', recent_sms: CHAT_LOG, last_outbound_sms: LAST_TEXT }),
    } as any,
    {} as any,
    {} as any,
    { getCreds: async () => ({ publicKey: savedKey }), orgForNumber: async () => ORG } as any,
    { lead: { findFirst: async () => ({ id: 'lead-1', takenOverById: null }) } } as any,
    {} as any,
    NO_TRANSFERS,
    INBOX,
  );

/** An assistant asking for a lead's details — over the phone, or in a text chat. */
const event = (over: Record<string, unknown> = {}) => ({
  data: { payload: { telnyx_conversation_channel: 'sms_chat', telnyx_agent_target: '+12025550123', telnyx_end_user_target: '+12025550199', ...over } },
});

const request = (body: unknown, signed: boolean) => {
  const rawBody = Buffer.from(JSON.stringify(body));
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = signed
    ? { 'telnyx-signature-ed25519': sign(null, Buffer.concat([Buffer.from(`${timestamp}|`), rawBody]), privateKey).toString('base64'), 'telnyx-timestamp': timestamp }
    : {};
  return { header: (name: string) => headers[name.toLowerCase()], rawBody } as any;
};

const ask = (savedKey: string, over: Record<string, unknown> = {}, signed = false) => {
  const body = event(over);
  return controller(savedKey).assistantVariables(body, request(body, signed));
};

const onCall = { call_control_id: OUR_CALL, telnyx_conversation_channel: 'phone_call' };

describe('Telnyx webhooks are acted on only when signed', () => {
  it('drops an unsigned event for an account with a saved key', async () => {
    expect(await ask(portalKey)).toEqual({});
  });

  it('drops an unsigned event naming nothing we created, key saved or not', async () => {
    expect(await ask('')).toEqual({});
  });

  it('takes a signed event', async () => {
    expect((await ask(portalKey, {}, true)).dynamic_variables?.firstName).toBe('Dana');
  });

  it('takes an unsigned event for a call we placed, until a key is saved', async () => {
    expect((await ask('', onCall)).dynamic_variables?.firstName).toBe('Dana');
  });

  it('drops that same call event once a key is saved and the signature is wrong', async () => {
    expect(await ask(portalKey, onCall)).toEqual({});
  });
});

describe('the assistant is told only the chat context its own channel reads', () => {
  it('never hands a text chat the raw chat log', async () => {
    const v = (await ask(portalKey, {}, true)).dynamic_variables;
    expect(v?.recent_sms).toBe('');
    // The text the lead is replying to is what the chat prompt actually reads.
    expect(v?.last_outbound_sms).toBe(LAST_TEXT);
  });

  it('gives a call the chat so far, and not the text being replied to', async () => {
    const v = (await ask('', onCall)).dynamic_variables;
    expect(v?.recent_sms).toBe(CHAT_LOG);
    expect(v?.last_outbound_sms).toBe('');
  });

  it('sends neither on a channel it does not know', async () => {
    const v = (await ask(portalKey, { telnyx_conversation_channel: 'web_chat' }, true)).dynamic_variables;
    expect(v?.recent_sms).toBe('');
    expect(v?.last_outbound_sms).toBe('');
  });
});

/** The messaging webhook, with an inbound service that records what it was asked to do. */
const texts = (savedKey: string, done: string[], known: boolean): TelnyxWebhookController =>
  new TelnyxWebhookController(
    {} as any,
    {
      onMessageReceived: async () => void done.push('inbound text stored'),
      onMessageFinalized: async () => void done.push('receipt applied'),
    } as any,
    {} as any,
    { getCreds: async () => ({ publicKey: savedKey }), orgForNumber: async () => ORG } as any,
    // `known` is whether the event's message id is one we already have: true is the forger's best case.
    { message: { findFirst: async () => (known ? { id: 'our-text' } : null) } } as any,
    {} as any,
    NO_TRANSFERS,
    INBOX,
  );

const textEvent = (event_type: string) => ({
  data: {
    event_type,
    payload: { id: 'telnyx-msg-1', text: 'STOP', to: [{ phone_number: '+12025550123', status: 'delivered' }], from: { phone_number: '+12025550199' } },
  },
});

/** The handler answers 200 at once and works in the background, so let that finish before looking. */
const deliver = async (savedKey: string, event_type: string, { signed = false, known = true } = {}): Promise<string[]> => {
  const done: string[] = [];
  const body = textEvent(event_type);
  texts(savedKey, done, known).messaging(body, request(body, signed));
  await new Promise((resolve) => setTimeout(resolve, 0));
  return done;
};

describe('an inbound text is acted on only when Telnyx signed it', () => {
  it('ignores an unsigned one, even wearing the id of a text we sent', async () => {
    expect(await deliver('', 'message.received')).toEqual([]);
    expect(await deliver(portalKey, 'message.received')).toEqual([]);
  });

  it('stores a signed one', async () => {
    expect(await deliver(portalKey, 'message.received', { signed: true })).toEqual(['inbound text stored']);
  });

  it('still applies an unsigned receipt for a text we sent, until a key is saved', async () => {
    expect(await deliver('', 'message.finalized')).toEqual(['receipt applied']);
    expect(await deliver(portalKey, 'message.finalized')).toEqual([]);
  });

  // A finalized text whose id we do not have is stored as the AI's own message in the lead's
  // chat, so it must never arrive unsigned — whatever the account's key state.
  it('ignores an unsigned text of an unknown id, which would be filed as the AI speaking', async () => {
    expect(await deliver('', 'message.finalized', { known: false })).toEqual([]);
    expect(await deliver(portalKey, 'message.finalized', { known: false })).toEqual([]);
  });

  it('files one Telnyx signed', async () => {
    expect(await deliver(portalKey, 'message.finalized', { signed: true, known: false })).toEqual(['receipt applied']);
  });
});

describe('a call hang-up', () => {
  const hangupController = (endedNow: boolean) => {
    const done: string[] = [];
    const c = new TelnyxWebhookController(
      {
        callByProvider: async () => ({ orgId: ORG, leadId: 'lead-1' }),
        onCallHangup: async () => (done.push('call closed'), endedNow),
      } as any,
      {} as any,
      {} as any,
      { getCreds: async () => ({ publicKey: '' }), orgForNumber: async () => ORG } as any,
      {} as any,
      { onCallEnded: async () => void done.push('callback follow-up') } as any,
      NO_TRANSFERS,
      INBOX,
    );
    return { c, done };
  };
  const hangup = { data: { id: 'evt-h1', event_type: 'call.hangup', payload: { call_control_id: OUR_CALL, hangup_cause: 'timeout' } } };

  it('runs the callback follow-up only when this hang-up ended the call (a repeat would count a missed callback twice)', async () => {
    const ended = hangupController(true);
    ended.c.voice(hangup, request(hangup, false));
    await vi.waitFor(() => expect(ended.done).toEqual(['call closed', 'callback follow-up']));

    const repeat = hangupController(false);
    repeat.c.voice(hangup, request(hangup, false));
    await vi.waitFor(() => expect(repeat.done).toEqual(['call closed']));
    await new Promise((r) => setTimeout(r, 10));
    expect(repeat.done).toEqual(['call closed']);
  });

  it('is stored in the webhook inbox under Telnyx\'s own event id BEFORE Telnyx gets its 200 (a crash after the 200 cannot lose it)', async () => {
    const stored: any[] = [];
    const c = new TelnyxWebhookController(
      { callByProvider: async () => ({ orgId: ORG, leadId: 'lead-1' }), onCallHangup: async () => false } as any,
      {} as any,
      {} as any,
      { getCreds: async () => ({ publicKey: '' }), orgForNumber: async () => ORG } as any,
      {} as any,
      {} as any,
      NO_TRANSFERS,
      { register: () => undefined, accept: async (e: any) => (stored.push(e), 'stored'), process: async () => 'processed' } as any,
    );
    await c.voice(hangup, request(hangup, false));
    // Already on disk when the handler returns, with nothing awaited after it.
    expect(stored).toEqual([expect.objectContaining({ provider: 'telnyx', eventId: 'evt-h1', eventType: 'call.hangup', orgId: ORG })]);
  });

  it('a repeat of a stored hang-up is not acted on', async () => {
    const done: string[] = [];
    const c = new TelnyxWebhookController(
      { callByProvider: async () => ({ orgId: ORG, leadId: 'lead-1' }), onCallHangup: async () => (done.push('call closed'), true) } as any,
      {} as any,
      {} as any,
      { getCreds: async () => ({ publicKey: '' }), orgForNumber: async () => ORG } as any,
      {} as any,
      {} as any,
      NO_TRANSFERS,
      { register: () => undefined, accept: async () => 'duplicate', process: async () => 'processed' } as any,
    );
    await c.voice(hangup, request(hangup, false));
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toEqual([]);
  });

  it('a failure before the hang-up is stored answers an error, so Telnyx sends it again', async () => {
    const c = new TelnyxWebhookController(
      { callByProvider: async () => { throw new Error('database unavailable'); } } as any,
      {} as any,
      {} as any,
      { getCreds: async () => ({ publicKey: '' }) } as any,
      {} as any,
      {} as any,
      NO_TRANSFERS,
      INBOX,
    );
    await expect(c.voice(hangup, request(hangup, false))).rejects.toThrow('database unavailable');
  });

  it("the inbox's retry of a hang-up asks for what follows the end to be finished", async () => {
    const asked: any[] = [];
    let handler: ((e: any) => Promise<void>) | null = null;
    const c = new TelnyxWebhookController(
      { onCallHangup: async (_ccid: string, _p: unknown, opts: unknown) => (asked.push(opts), true) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { onCallEnded: async () => void asked.push('callback follow-up') } as any,
      NO_TRANSFERS,
      { register: (_p: string, h: any) => void (handler = h) } as any,
    );
    c.onModuleInit();
    await handler!({ provider: 'telnyx', eventId: 'evt-h1', eventType: 'call.hangup', orgId: ORG, payload: hangup.data.payload, retry: true });
    expect(asked).toEqual([{ retry: true }, 'callback follow-up']);
  });
});

describe("a call our worker dialed that is not on record (the server stopped between Telnyx taking the dial and the record)", () => {
  const clientState = (over: Record<string, unknown> = {}) => Buffer.from(JSON.stringify({ orgId: ORG, leadId: 'lead-1', dial: 'call-job-1', amd: true, ...over })).toString('base64');
  const make = (leadInOrg = true) => {
    const done: string[] = [];
    const calls = new Map<string, { orgId: string; leadId: string }>();
    const c = new TelnyxWebhookController(
      {
        callByProvider: async (ccid: string) => calls.get(ccid) ?? null,
        startCall: async (orgId: string, leadId: string, ccid: string) => void (done.push(`recorded ${ccid}`), calls.set(ccid, { orgId, leadId })),
        onCallAnswered: async () => void done.push('AI joins'),
      } as any,
      {} as any,
      {} as any,
      { getCreds: async () => ({ publicKey: portalKey }) } as any,
      { lead: { findFirst: async () => (leadInOrg ? { id: 'lead-1' } : null) } } as any,
      {} as any,
      NO_TRANSFERS,
      INBOX,
    );
    return { c, done };
  };
  const answered = (state: string, type = 'call.answered') => ({ data: { id: 'evt-a1', event_type: type, payload: { call_control_id: 'ccid-lost', client_state: state } } });

  it('is recorded from its own signed event, and the AI still joins when the lead picks up', async () => {
    const { c, done } = make();
    const body = answered(clientState());
    await c.voice(body, request(body, true));
    await vi.waitFor(() => expect(done).toEqual(['recorded ccid-lost', 'AI joins']));
  });

  it('an unsigned event never makes a call record', async () => {
    const { c, done } = make();
    const body = answered(clientState());
    await c.voice(body, request(body, false));
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toEqual([]);
  });

  it('call.initiated is left to the worker (it can come before the worker records the call itself)', async () => {
    const { c, done } = make();
    const body = answered(clientState(), 'call.initiated');
    await c.voice(body, request(body, true));
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toEqual([]);
  });

  it('nothing is adopted without the worker\'s mark, or for a lead of another organization', async () => {
    const unmarked = make();
    const plain = answered(Buffer.from(JSON.stringify({ orgId: ORG, leadId: 'lead-1' })).toString('base64'));
    await unmarked.c.voice(plain, request(plain, true));
    const elsewhere = make(false);
    const body = answered(clientState());
    await elsewhere.c.voice(body, request(body, true));
    await new Promise((r) => setTimeout(r, 10));
    expect(unmarked.done).toEqual([]);
    expect(elsewhere.done).toEqual([]);
  });
});

describe('a text event is stored before Telnyx gets its 200', () => {
  it('stores it first, then acts on it; a repeat is not acted on', async () => {
    const order: string[] = [];
    const make = (taken: string) =>
      new TelnyxWebhookController(
        {} as any,
        { onMessageReceived: async () => void order.push('acted') } as any,
        {} as any,
        { getCreds: async () => ({ publicKey: portalKey }), orgForNumber: async () => ORG } as any,
        {} as any,
        {} as any,
        NO_TRANSFERS,
        {
          register: () => undefined,
          accept: async () => (order.push(`accept:${taken}`), taken),
          process: async (e: any, h: (e: any) => Promise<void>) => (await h(e), 'processed'),
        } as any,
      );
    const body = textEvent('message.received');
    await make('stored').messaging(body, request(body, true));
    expect(order[0]).toBe('accept:stored');
    await vi.waitFor(() => expect(order).toEqual(['accept:stored', 'acted']));
    order.length = 0;
    await make('duplicate').messaging(body, request(body, true));
    await new Promise((r) => setTimeout(r, 10));
    expect(order).toEqual(['accept:duplicate']);
  });

  it("the inbox's retry of a text asks for it to be acted on even though it is stored already", async () => {
    const asked: any[] = [];
    let handler: ((e: any) => Promise<void>) | null = null;
    const c = new TelnyxWebhookController(
      {} as any,
      { onMessageReceived: async (_p: unknown, opts: unknown) => void asked.push(opts) } as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      NO_TRANSFERS,
      { register: (_p: string, h: any) => void (handler = h) } as any,
    );
    c.onModuleInit();
    await handler!({ provider: 'telnyx', eventId: 'e1', eventType: 'message.received', orgId: ORG, payload: textEvent('message.received').data.payload, retry: true });
    await handler!({ provider: 'telnyx', eventId: 'e2', eventType: 'message.received', orgId: ORG, payload: textEvent('message.received').data.payload });
    expect(asked).toEqual([{ retry: true }, { retry: false }]);
  });

  it('a failure before it is stored answers an error, so Telnyx sends it again', async () => {
    const c = new TelnyxWebhookController(
      {} as any,
      {} as any,
      {} as any,
      { orgForNumber: async () => { throw new Error('database unavailable'); } } as any,
      {} as any,
      {} as any,
      NO_TRANSFERS,
      INBOX,
    );
    const body = textEvent('message.received');
    await expect(c.messaging(body, request(body, true))).rejects.toThrow('database unavailable');
  });
});
