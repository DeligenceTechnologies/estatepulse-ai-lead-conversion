import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ActivityService } from './activity.service';

/**
 * Who picked up decides how an AI call opens. A person (Telnyx's
 * answering-machine verdict, or no verdict within AI_OPENING_WAIT_MS) gets
 * the assistant, exactly once. A machine never does: it gets the voicemail
 * message after its greeting, or a hangup when voicemail is off.
 */
describe('ActivityService call opening', () => {
  const plan = { apiKey: 'KEY', assistantId: 'assistant-1', record: false, variables: { first_name: 'Ana' } };
  const CALL = { id: 'call-1', orgId: 'org-1', leadId: 'lead-1', status: 'in_progress', endedAt: null };
  let actions: { name: string; body: any }[];
  let refuse: (name: string, body: any) => boolean;

  const make = (opts: { waitMs?: number; voicemail?: boolean; voice?: string | null; call?: object | null; notices?: object; message?: string } = {}) => {
    const config = { get: vi.fn(() => opts.waitMs ?? 5000) };
    const prisma = {
      call: {
        findFirst: vi.fn(async () => (opts.call === undefined ? CALL : opts.call)),
        update: vi.fn(async () => ({})),
        updateMany: vi.fn(async (_args?: any) => ({ count: 1 })),
      },
      organizationSetting: { findUnique: vi.fn(async () => opts.notices ?? null) },
    };
    const creds = { getCreds: vi.fn(async () => ({ apiKey: 'KEY', fromNumber: '+12895550100' })) };
    const assistants = { voiceFor: vi.fn(async () => (opts.voice === undefined ? 'Telnyx.Ultra.v1' : opts.voice)) };
    const state = { quietly: vi.fn() };
    const voicemail = {
      settings: vi.fn(async () => ({ enabled: opts.voicemail ?? true, message: opts.message ?? 'Hi {{firstName}}, this is the AI assistant for {{brokerage}}. Text us back!' })),
    };
    const service = new ActivityService(prisma as any, creds as any, {} as any, assistants as any, {} as any, config as any, state as any, voicemail as any, {} as any, { get: vi.fn(async () => []) } as any);
    service.leadVariables = vi.fn(async () => ({ firstName: 'Ana', brokerage: 'Sunny Homes' }));
    return { service, prisma, state };
  };
  const attach = (s: ActivityService) => (s as any).attach('cc-1', plan) as Promise<void>;
  const names = () => actions.map((a) => a.name);
  const count = (name: string) => names().filter((n) => n === name).length;
  const flush = () => new Promise((r) => setImmediate(r));

  /** prepareAttach for an office with these settings and this saved greeting (null: unreadable, so the default). */
  const prepareWith = (settings: Record<string, unknown>, greeting: string | null) => {
    const prisma = { organizationSetting: { findUnique: vi.fn(async () => settings) } };
    const service = new ActivityService(
      prisma as any,
      { getCreds: vi.fn(async () => ({ apiKey: 'KEY', assistantId: 'assistant-1', fromNumber: '+12895550100' })) } as any,
      { ensureProvisioned: vi.fn(async () => undefined) } as any,
      { ensureCallSetup: vi.fn(async () => undefined), greetingOf: vi.fn(async () => greeting) } as any,
      {} as any,
      { get: vi.fn(() => 5000) } as any,
      {} as any,
      {} as any,
      { ensure: vi.fn(async () => undefined) } as any,
      { get: vi.fn(async () => []) } as any,
    );
    service.leadVariables = vi.fn(async () => ({ firstName: 'Ana', brokerage: 'Sunny Homes' }));
    return (ccid: string) => (service as any).prepareAttach(ccid, 'org-1', 'lead-1');
  };

  beforeEach(() => {
    actions = [];
    refuse = () => false;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => {
      const name = String(url).split('/actions/')[1];
      const body = JSON.parse(init.body);
      actions.push({ name, body });
      const ok = !refuse(name, body);
      return { ok, status: ok ? 200 : 422, text: async () => '' };
    }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe('a person', () => {
    it('waits for the verdict instead of starting the assistant', async () => {
      const { service } = make();
      await attach(service);
      expect(names()).toEqual([]);
    });

    it('starts the assistant when Telnyx says a person answered, once', async () => {
      const { service } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', 'human_residence');
      await service.onMachineDetection('cc-1', 'human_residence');
      vi.advanceTimersByTime(6000);
      await flush();
      expect(count('ai_assistant_start')).toBe(1);
    });

    it.each(['human_business', 'not_sure', 'silence'])('treats %s as a person', async (verdict) => {
      const { service } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', verdict);
      expect(count('ai_assistant_start')).toBe(1);
    });

    it('starts the assistant by itself when no verdict comes within the wait', async () => {
      const { service } = make();
      await attach(service);
      vi.advanceTimersByTime(4999);
      await flush();
      expect(count('ai_assistant_start')).toBe(0);
      vi.advanceTimersByTime(1);
      await flush();
      expect(count('ai_assistant_start')).toBe(1);
    });

    it('keeps a verdict that arrived before the answer was handled', async () => {
      const { service } = make();
      await service.onMachineDetection('cc-1', 'human_residence');
      await attach(service);
      expect(names()).toEqual(['ai_assistant_start']);
    });

    it('never starts the assistant once the call has hung up', async () => {
      const { service } = make({ call: null });
      await attach(service);
      await service.onCallHangup('cc-1');
      vi.advanceTimersByTime(6000);
      await flush();
      expect(count('ai_assistant_start')).toBe(0);
    });

    it('a callback call opens with its own greeting', async () => {
      const { service } = make({ waitMs: 0 });
      await (service as any).attach('cc-1', { ...plan, greeting: 'Hi Ana, calling you back as you asked.' });
      expect(actions).toEqual([
        { name: 'ai_assistant_start', body: { assistant: { id: 'assistant-1' }, dynamic_variables: plan.variables, greeting: 'Hi Ana, calling you back as you asked.' } },
      ]);
    });

    it('hangs up when Telnyx refuses to start the assistant, instead of leaving the lead in silence', async () => {
      const { service } = make({ waitMs: 0 });
      refuse = (name) => name === 'ai_assistant_start';
      await attach(service);
      expect(names()).toEqual(['ai_assistant_start', 'hangup']);
    });

    it('starts at once when the wait is switched off (0)', async () => {
      const { service } = make({ waitMs: 0 });
      await attach(service);
      expect(names()).toEqual(['ai_assistant_start']);
    });
  });

  describe('recording notice', () => {
    const NOTICE = 'Just so you know, this call is recorded for quality and training.';
    const announced = { ...plan, record: true, announce: true, greeting: `${NOTICE} Hi Ana, this is an AI assistant.` };

    it('the assistant starts at once and says it first; the recording starts when it begins speaking', async () => {
      const { service } = make({ waitMs: 0 });
      await (service as any).attach('cc-1', announced);
      expect(actions).toEqual([
        { name: 'ai_assistant_start', body: { assistant: { id: 'assistant-1' }, dynamic_variables: plan.variables, greeting: announced.greeting } },
      ]);
      await service.onConversationStarted('cc-1');
      await service.onConversationStarted('cc-1');
      expect(names()).toEqual(['ai_assistant_start', 'record_start']);
    });

    it('a lost conversation-started webhook still records, a little later', async () => {
      const { service } = make({ waitMs: 0 });
      await (service as any).attach('cc-1', announced);
      vi.advanceTimersByTime(10_000);
      await flush();
      expect(names()).toEqual(['ai_assistant_start', 'record_start']);
    });

    it('waits for a person like the assistant does: nothing starts or records before the verdict', async () => {
      const { service } = make();
      await (service as any).attach('cc-1', announced);
      expect(names()).toEqual([]);
      await service.onMachineDetection('cc-1', 'human_residence');
      expect(names()).toEqual(['ai_assistant_start']);
    });

    it('a machine found after the wait gets no recording', async () => {
      const { service } = make();
      await (service as any).attach('cc-1', announced);
      vi.advanceTimersByTime(5000);
      await flush();
      await service.onMachineDetection('cc-1', 'machine');
      vi.advanceTimersByTime(10_000);
      await flush();
      expect(count('record_start')).toBe(0);
    });

    it('without announcing, the call records from the pick-up', async () => {
      const { service } = make({ waitMs: 0 });
      await (service as any).attach('cc-1', { ...plan, record: true, announce: false });
      expect(names()).toEqual(['record_start', 'ai_assistant_start']);
    });

    it("puts the notice in front of the assistant's own greeting, filled in for the lead", async () => {
      const settings = { callRecordingEnabled: true, callRecordingAnnounce: true };
      const prepare = prepareWith(settings, 'Hi {{firstName}}, this is the AI assistant for {{brokerage}}.');
      expect(await prepare('cc-1')).toMatchObject({ record: true, announce: true, greeting: `${NOTICE} Hi Ana, this is the AI assistant for Sunny Homes.`, disclosed: [] });

      // Not announced: the greeting is still sent, so the disclosures below are always said.
      settings.callRecordingAnnounce = false;
      expect((await prepare('cc-2')).greeting).toBe('Hi Ana, this is the AI assistant for Sunny Homes.');
    });
  });

  describe('disclosures a custom greeting cannot drop', () => {
    const quiet = { callRecordingEnabled: false, callRecordingAnnounce: false };

    it('a greeting that hides the AI, or names no business, gets the identity sentence in front', async () => {
      const p = await prepareWith(quiet, "Hi {{firstName}}, it's Sarah! Got a minute to talk about homes?")('cc-1');
      expect(p.greeting).toBe("This is an AI assistant calling on behalf of Sunny Homes. Hi Ana, it's Sarah! Got a minute to talk about homes?");
      expect(p.disclosed).toEqual(['ai_identity']);
    });

    it('the default greeting already says both: nothing is added', async () => {
      const p = await prepareWith(quiet, null)('cc-1');
      expect(p.greeting).toBe('Hi Ana, this is an AI assistant calling on behalf of Sunny Homes about your recent home inquiry. Are you looking to buy a home sometime soon?');
      expect(p.disclosed).toEqual([]);
    });

    it('the opt-out and number notices the office switched on come before the closing question', async () => {
      const p = await prepareWith({ ...quiet, callOptOutNotice: true, callNumberNotice: true }, null)('cc-1');
      expect(p.greeting).toBe(
        "Hi Ana, this is an AI assistant calling on behalf of Sunny Homes about your recent home inquiry. If you'd rather we didn't call, just say so and we'll stop. " +
          'You can reach Sunny Homes at 289-555-0100. Are you looking to buy a home sometime soon?',
      );
      expect(p.disclosed).toEqual(['opt_out', 'callback_number']);
    });

    it('the opening line, with what was added, is kept on the call once the assistant starts; not when Telnyx refuses', async () => {
      const { service, prisma } = make({ waitMs: 0 });
      await (service as any).attach('cc-1', { ...plan, greeting: 'This is an AI assistant calling on behalf of Sunny Homes. Hi Ana.', disclosed: ['ai_identity'] });
      expect(prisma.call.updateMany).toHaveBeenCalledWith({
        where: { providerCallId: 'cc-1' },
        data: { openingLine: 'This is an AI assistant calling on behalf of Sunny Homes. Hi Ana.\n[added: ai_identity]' },
      });

      const refused = make({ waitMs: 0 });
      refuse = (name) => name === 'ai_assistant_start';
      await (refused.service as any).attach('cc-1', { ...plan, greeting: 'Hi' });
      expect(refused.prisma.call.updateMany).not.toHaveBeenCalled();
    });

    it("a voicemail script without the disclosure gets it too, and the spoken message is kept on the call", async () => {
      const { service, prisma } = make({ message: 'Hi {{firstName}}, call me back!', notices: { callOptOutNotice: true, callNumberNotice: true } });
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      const said = "This is an AI assistant calling on behalf of Sunny Homes. Hi Ana, call me back! If you'd rather we didn't call, text STOP to this number. You can reach Sunny Homes at 289-555-0100.";
      expect(actions).toEqual([{ name: 'speak', body: { payload: said, voice: 'Telnyx.Ultra.v1' } }]);
      expect(prisma.call.updateMany).toHaveBeenCalledWith({ where: { providerCallId: 'cc-1' }, data: { openingLine: `${said}\n[added: ai_identity, opt_out, callback_number]` } });
    });
  });

  describe('an answering machine', () => {
    it('never hears the assistant: the message is left after the beep, then the call ends', async () => {
      const { service, prisma, state } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      expect(prisma.call.update).toHaveBeenCalledWith({ where: { id: 'call-1' }, data: { disposition: 'voicemail' } });
      expect(names()).toEqual([]);

      await service.onGreetingEnded('cc-1');
      expect(actions).toEqual([{ name: 'speak', body: { payload: 'Hi Ana, this is the AI assistant for Sunny Homes. Text us back!', voice: 'Telnyx.Ultra.v1' } }]);

      await service.onSpeakEnded('cc-1', 'completed');
      expect(names()).toEqual(['speak', 'hangup']);
      expect(count('ai_assistant_start')).toBe(0);
      expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'voicemail_left', callId: 'call-1' }));
    });

    it('a machine the wait mistook for a person: the assistant is stopped at the verdict', async () => {
      const { service } = make();
      await attach(service);
      vi.advanceTimersByTime(5000);
      await flush();
      await service.onMachineDetection('cc-1', 'machine');
      expect(names()).toEqual(['ai_assistant_start', 'ai_assistant_stop']);
    });

    it('a beep before the verdict: Telnyx sends only greeting.ended, and the message still goes', async () => {
      const { service } = make();
      await attach(service);
      await service.onGreetingEnded('cc-1');
      expect(names()).toEqual(['speak']);
      await service.onMachineDetection('cc-1', 'machine');
      expect(names()).toEqual(['speak']);
    });

    it('a beep while the verdict is still being handled is not missed', async () => {
      const { service } = make();
      await attach(service);
      const verdict = service.onMachineDetection('cc-1', 'machine');
      const greeting = service.onGreetingEnded('cc-1');
      await Promise.all([verdict, greeting]);
      expect(count('speak')).toBe(1);
    });

    it('with voicemail off, hangs up at the verdict', async () => {
      const { service } = make({ voicemail: false });
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      expect(names()).toEqual(['hangup']);
    });

    it("a call step's own choice wins over the organization's voicemail setting, both ways", async () => {
      const off = make({ voicemail: false });
      await attach(off.service);
      await off.service.onMachineDetection('cc-1', 'machine', { voicemail: 'leave' });
      await off.service.onGreetingEnded('cc-1', { voicemail: 'leave' });
      expect(names()).toEqual(['speak']);

      actions = [];
      const on = make({ voicemail: true });
      await attach(on.service);
      await on.service.onMachineDetection('cc-1', 'machine', { voicemail: 'skip' });
      expect(names()).toEqual(['hangup']);
    });

    it('a fax is hung up without a message', async () => {
      const { service, prisma } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', 'fax_detected');
      expect(names()).toEqual(['hangup']);
      expect(prisma.call.update).not.toHaveBeenCalled();
    });

    it("falls back to a stock voice when the assistant's voice cannot speak", async () => {
      const { service } = make();
      refuse = (name, body) => name === 'speak' && body.voice === 'Telnyx.Ultra.v1';
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      expect(actions.map((a) => a.body.voice ?? a.name)).toEqual(['Telnyx.Ultra.v1', 'AWS.Polly.Joanna-Neural']);
    });

    it('logs a warning naming the voice when voicemail falls back, so a mismatched voice is visible', async () => {
      const { service } = make();
      const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
      refuse = (name, body) => name === 'speak' && body.voice === 'Telnyx.Ultra.v1';
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('speak refused voice Telnyx.Ultra.v1'));
    });

    it('does not warn when the assistant voice speaks the voicemail', async () => {
      const { service } = make();
      const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('fell back'));
    });

    it('hangs up without a message when speaking fails entirely', async () => {
      const { service, state } = make({ voice: null });
      refuse = (name) => name === 'speak';
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      expect(names()).toEqual(['speak', 'hangup']);
      expect(state.quietly).not.toHaveBeenCalled();
    });

    it('hangs up when the end of the greeting never arrives', async () => {
      const { service } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      vi.advanceTimersByTime(35_000);
      await flush();
      expect(names()).toEqual(['hangup']);
    });

    it('hangs up when the message never reports that it finished', async () => {
      const { service, state } = make();
      await attach(service);
      await service.onMachineDetection('cc-1', 'machine');
      await service.onGreetingEnded('cc-1');
      vi.advanceTimersByTime(60_000);
      await flush();
      expect(names()).toEqual(['speak', 'hangup']);
      expect(state.quietly).not.toHaveBeenCalled();
    });
  });
});
