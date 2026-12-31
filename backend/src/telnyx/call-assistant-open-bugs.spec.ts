import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InCallBookingSettingsService } from '@/calendar/booking/in-call-booking-settings.service';
import { AssistantService } from './assistant.service';
import { ASSISTANT_VARIABLES_PATH, SmsConversationService } from './sms/sms-conversation.service';

/**
 * Bugs from the Call Assistant review (section 6: bugs 10, 11 and 13). 10 and 11 are fixed and are
 * plain tests now. 13 is half done: the office is warned and shown its address before it is
 * replaced; giving it back when texts are turned off waits until after launch, as does bug 17 in
 * engine.service.spec.ts.
 *
 * An unfixed bug's test states what an office expects and is marked `it.fails`: it passes while the
 * bug is there and turns red on the day the bug is fixed. When that happens, change it to `it`.
 */
const ORG = 'org-1';
const OLD_AI = 'assistant-11111111-1111-1111-1111-111111111111';
const NEW_AI = 'assistant-22222222-2222-2222-2222-222222222222';
const THIRD_AI = 'assistant-33333333-3333-3333-3333-333333333333';
const PROFILE = 'profile-1';
const API = 'https://api.example.com';

type Refuse = (method: string, url: string) => number | false;

/**
 * One Telnyx account with three AIs and one messaging profile, and the office's settings row.
 * `telnyx.refuse` makes Telnyx answer a call with an error status, `telnyx.slow` makes a call take
 * that many milliseconds (so two requests really overlap), `db.failSave` makes the settings save fail.
 */
function world(opts: { ownVariablesUrl?: string; booking?: object } = {}) {
  const assistant = (id: string) => ({ id, name: id, greeting: 'Hi, the AI assistant for Oakline Realty.', instructions: '# Role', tools: [], telephony_settings: {}, enabled_features: ['telephony'], dynamic_variables_webhook_url: opts.ownVariablesUrl ?? null });
  const assistants: Record<string, any> = { [OLD_AI]: assistant(OLD_AI), [NEW_AI]: assistant(NEW_AI), [THIRD_AI]: assistant(THIRD_AI) };
  const profile: Record<string, any> = { id: PROFILE, ai_assistant_id: null };
  const telnyx: { refuse: Refuse; slow: (method: string, url: string) => number } = { refuse: () => false, slow: () => 0 };
  const db = { failSave: false };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      const write = init?.method === 'PATCH' || init?.method === 'POST';
      const ai = /\/ai\/assistants\/(assistant-[0-9a-f-]+)$/.exec(url)?.[1];
      const wait = telnyx.slow(init?.method ?? 'GET', url);
      if (wait) await new Promise((done) => setTimeout(done, wait));
      const refused = telnyx.refuse(init?.method ?? 'GET', url);
      if (refused) return { ok: false, status: refused, json: async () => ({}), text: async () => JSON.stringify({ errors: [{ detail: 'Telnyx is having a bad day' }] }) };
      let data: any = {};
      if (ai) data = write ? Object.assign(assistants[ai], body) : assistants[ai];
      else if (url.includes(`/messaging_profiles/${PROFILE}`)) data = write ? Object.assign(profile, body) : profile;
      return { ok: true, status: 200, json: async () => ({ data }), text: async () => JSON.stringify({ data }) };
    }),
  );

  const row: { smsConversation: unknown; inCallBooking: unknown } = { smsConversation: null, inCallBooking: opts.booking ?? null };
  const prisma = {
    organizationSetting: {
      findUnique: vi.fn(async () => ({ ...row })),
      upsert: vi.fn(async ({ update }: { update: { smsConversation?: unknown } }) => {
        if (db.failSave) throw new Error('database is away');
        if ('smsConversation' in update) row.smsConversation = update.smsConversation === Prisma.DbNull ? null : update.smsConversation;
        return row;
      }),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    organization: { findUnique: vi.fn(async () => ({ name: 'Oakline Realty' })) },
    calendarConnection: { findFirst: vi.fn(async () => null) },
  };
  const credentials = { apiKey: 'KEY', assistantId: OLD_AI, messagingProfileId: PROFILE, fromNumber: '+14155550123' };
  const creds = {
    getCreds: vi.fn(async () => ({ ...credentials })),
    saveCreds: vi.fn(async (_org: string, patch: Partial<typeof credentials>) => void Object.assign(credentials, patch)),
  };
  const config = { get: vi.fn(() => API) };
  /** A new service over the same Telnyx and database: what the server is after a restart, and what a page refresh reads. */
  const afterRestart = () => new SmsConversationService(prisma as any, creds as any, config as any, { ensure: vi.fn(async () => undefined) } as any);
  const conversations = afterRestart();
  const assistantService = new AssistantService(creds as any, prisma as any, conversations, { get: vi.fn(async () => []) } as any);
  const booking = new InCallBookingSettingsService(prisma as any, creds as any, {} as any, {} as any, config as any);
  /** The AIs that carry the text-chat feature right now. */
  const texting = () => Object.keys(assistants).filter((id) => (assistants[id].enabled_features ?? []).includes('messaging'));
  return { assistants, profile, conversations, assistantService, booking, credentials, telnyx, db, afterRestart, texting };
}

const patchOf = (id: string): Refuse => (method, url) => (method === 'PATCH' && url.endsWith(id) ? 500 : false);

describe('Call Assistant: bugs from the review', () => {
  afterEach(() => vi.unstubAllGlobals());

  // Was: AssistantService.setAssistantId only saved the new id, so the messaging profile and the
  // stored smsConversation.assistantId still named the old AI.
  it('bug 10: after switching the AI, the new AI answers the texts', async () => {
    const w = world();
    await w.conversations.enable(ORG);
    expect(w.profile.ai_assistant_id).toBe(OLD_AI);

    await w.assistantService.setAssistantId(ORG, NEW_AI);
    expect(w.credentials.assistantId).toBe(NEW_AI);

    expect(w.profile.ai_assistant_id).toBe(NEW_AI);
    expect((await w.conversations.status(ORG)).assistantId).toBe(NEW_AI);
    expect(w.assistants[NEW_AI].enabled_features).toContain('messaging');
    // The old AI no longer carries the text-chat parts.
    expect(w.assistants[OLD_AI].enabled_features).not.toContain('messaging');
    expect(w.assistants[OLD_AI].dynamic_variables_webhook_url).toBeNull();
    expect(await w.assistantService.textsLeftBehind(ORG)).toBe(false);
  });

  it('bug 10: with texting off, a switch links nothing', async () => {
    const w = world();
    await w.assistantService.setAssistantId(ORG, NEW_AI);
    expect(w.profile.ai_assistant_id).toBeNull();
    expect((await w.conversations.status(ORG)).enabled).toBe(false);
    expect(w.assistants[NEW_AI].enabled_features).not.toContain('messaging');
  });

  it('bug 10: when Telnyx refuses the move, the switch still happens and the page is told the texts stayed behind', async () => {
    const w = world();
    await w.conversations.enable(ORG);
    w.credentials.messagingProfileId = '';

    await w.assistantService.setAssistantId(ORG, NEW_AI);
    expect(w.credentials.assistantId).toBe(NEW_AI);
    // The old AI keeps answering texts: nothing was unlinked.
    expect(w.profile.ai_assistant_id).toBe(OLD_AI);
    expect(await w.assistantService.textsLeftBehind(ORG)).toBe(true);
  });

  // The rest of bug 10: what a lead's text meets when the move breaks part-way. The messaging
  // profile names one AI at a time, and that AI is the one that answers. So the rules are: the
  // profile always names an AI while texts are on, and whenever it is not plainly the AI in use
  // (or the AI used before is not cleaned), `health` says so, also to a freshly started server.
  describe('bug 10: when the move breaks part-way', () => {
    it('turning texts on for the new AI fails: the old AI keeps answering, the warning survives a refresh, and the retry finishes the move', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = patchOf(NEW_AI);

      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect(w.credentials.assistantId).toBe(NEW_AI);
      expect(w.profile.ai_assistant_id).toBe(OLD_AI);
      expect(w.texting()).toEqual([OLD_AI]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: true, notCleaned: false });
      expect(await w.afterRestart().health(ORG)).toEqual({ leftBehind: true, notCleaned: false });

      // A retry while Telnyx still refuses says so and changes nothing.
      await expect(w.conversations.moveToAssistantInUse(ORG)).rejects.toThrow(/Telnyx/);
      expect(w.profile.ai_assistant_id).toBe(OLD_AI);
      expect((await w.conversations.health(ORG)).leftBehind).toBe(true);

      w.telnyx.refuse = () => false;
      await w.afterRestart().moveToAssistantInUse(ORG);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(w.texting()).toEqual([NEW_AI]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('linking the messaging profile to the new AI fails: still the old AI answers, with the warning', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = (method, url) => (method === 'PATCH' && url.includes('/messaging_profiles/') ? 503 : false);

      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect(w.profile.ai_assistant_id).toBe(OLD_AI);
      expect((await w.afterRestart().health(ORG)).leftBehind).toBe(true);

      w.telnyx.refuse = () => false;
      await w.conversations.moveToAssistantInUse(ORG);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(w.texting()).toEqual([NEW_AI]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('Telnyx is changed but the save here fails: the new AI answers, and the warning stays until a retry saves it', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.db.failSave = true;

      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect((await w.afterRestart().health(ORG)).leftBehind).toBe(true);

      w.db.failSave = false;
      await w.conversations.moveToAssistantInUse(ORG);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(w.texting()).toEqual([NEW_AI]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('turning the old AI off fails: only the new AI is on the profile, the leftover is remembered, and the retry cleans it', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = patchOf(OLD_AI);

      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect((await w.conversations.status(ORG)).assistantId).toBe(NEW_AI);
      // The old AI still carries the text-chat feature: not silent.
      expect(w.texting().sort()).toEqual([OLD_AI, NEW_AI].sort());
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: true });
      expect(await w.afterRestart().health(ORG)).toEqual({ leftBehind: false, notCleaned: true });

      await expect(w.conversations.moveToAssistantInUse(ORG)).rejects.toThrow(/Telnyx/);
      expect((await w.conversations.health(ORG)).notCleaned).toBe(true);

      w.telnyx.refuse = () => false;
      await w.afterRestart().moveToAssistantInUse(ORG);
      expect(w.texting()).toEqual([NEW_AI]);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('the old AI was deleted on Telnyx: there is nothing to clean and no warning', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = (_method, url) => (url.endsWith(OLD_AI) ? 404 : false);

      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('a second switch while the first clean-up is still owed: both earlier AIs end up clean after the retry', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = patchOf(OLD_AI);
      await w.assistantService.setAssistantId(ORG, NEW_AI);
      w.telnyx.refuse = () => false;

      await w.assistantService.setAssistantId(ORG, OLD_AI);
      // Back on the first AI: it answers, and the one in between is cleaned.
      expect(w.profile.ai_assistant_id).toBe(OLD_AI);
      expect(w.texting()).toEqual([OLD_AI]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('two quick switches do not cross: one AI is in use, on the profile and saved, and only it has texts', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      // The first switch is stuck writing to its AI while the second one runs start to end. Without
      // the one-at-a-time rule the first then finishes on top of it: profile and saved texts on the
      // second-to-last AI, the last AI in use, texts on both.
      w.telnyx.slow = (method, url) => (method === 'PATCH' && url.endsWith(NEW_AI) ? 25 : 1);

      const first = w.assistantService.setAssistantId(ORG, NEW_AI);
      await new Promise((done) => setTimeout(done, 8));
      await Promise.all([first, w.assistantService.setAssistantId(ORG, THIRD_AI)]);

      const inUse = w.credentials.assistantId;
      expect(inUse).toBe(THIRD_AI);
      expect(w.profile.ai_assistant_id).toBe(inUse);
      expect((await w.conversations.status(ORG)).assistantId).toBe(inUse);
      expect(w.texting()).toEqual([inUse]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('a switch and the texting switch pressed together do not cross either', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.slow = () => 2;

      await Promise.all([w.assistantService.setAssistantId(ORG, NEW_AI), w.conversations.disable(ORG)]);

      expect(w.credentials.assistantId).toBe(NEW_AI);
      expect((await w.conversations.status(ORG)).enabled).toBe(false);
      expect(w.profile.ai_assistant_id).toBe('');
      expect(w.texting()).toEqual([]);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    // The way out the warning names for a retry that keeps failing.
    it('turning texts off and on again clears a clean-up that keeps failing', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      w.telnyx.refuse = patchOf(OLD_AI);
      await w.assistantService.setAssistantId(ORG, NEW_AI);
      expect((await w.conversations.health(ORG)).notCleaned).toBe(true);

      await w.conversations.disable(ORG);
      expect(w.profile.ai_assistant_id).toBe('');
      await w.conversations.enable(ORG);
      expect(w.profile.ai_assistant_id).toBe(NEW_AI);
      expect(await w.conversations.health(ORG)).toEqual({ leftBehind: false, notCleaned: false });
    });

    it('a failed change does not block the next one', async () => {
      const w = world();
      w.telnyx.refuse = patchOf(OLD_AI);
      await expect(w.conversations.enable(ORG)).rejects.toThrow(/Telnyx/);
      w.telnyx.refuse = () => false;
      await w.conversations.enable(ORG);
      expect(w.profile.ai_assistant_id).toBe(OLD_AI);
    });
  });

  // Was: InCallBookingSettingsService.status answered `enabled: !!config` and never compared
  // config.assistantId with the AI now in use. The booking tools are still on the old AI.
  it('bug 11: after switching the AI, In-call booking does not still read plainly "On"', async () => {
    const w = world({
      booking: { eventTypeUri: 'https://api.calendly.com/event_types/et', eventTypeName: 'Intro call', durationMinutes: 30, tokenHash: 'hash', secretId: 's', secretIdentifier: 'id', toolIds: ['t1', 't2'], assistantId: OLD_AI },
    });
    await w.assistantService.setAssistantId(ORG, NEW_AI);

    const status = await w.booking.status(ORG);
    // The new AI has no booking tools: the card must say so (off, or on with a problem line).
    expect(status.enabled && !status.problem).toBe(false);
    expect(status.onAnotherAi).toBe(true);
    expect(status.problem).toMatch(/still set up on the AI you used before/);
  });

  it('bug 11: on the AI in use, In-call booking shows no such problem', async () => {
    const w = world({
      booking: { eventTypeUri: 'https://api.calendly.com/event_types/et', eventTypeName: 'Intro call', durationMinutes: 30, tokenHash: 'hash', secretId: 's', secretIdentifier: 'id', toolIds: ['t1', 't2'], assistantId: OLD_AI },
    });
    const status = await w.booking.status(ORG);
    expect(status.onAnotherAi).toBe(false);
    expect(status.problem).toBeNull();
  });

  // Bug 13, first half (done): before texts replace an office's own lead-details address, the page
  // can read it and show it, so the office can copy it.
  describe('bug 13: the address that turning texts on would replace', () => {
    const own = 'https://crm.office.example/lead-context';

    it('is read from the AI in use, and from any AI named', async () => {
      const w = world({ ownVariablesUrl: own });
      expect(await w.conversations.ownVariablesUrl(ORG)).toEqual({ textsOn: false, url: own });
      expect(await w.conversations.ownVariablesUrl(ORG, NEW_AI)).toEqual({ textsOn: false, url: own });
    });

    it('refuses an id that is not an id', async () => {
      const w = world({ ownVariablesUrl: own });
      await expect(w.conversations.ownVariablesUrl(ORG, '../messaging_profiles/profile-1')).rejects.toThrow(/not an AI assistant id/);
    });

    it('is nothing when the AI has none', async () => {
      const w = world();
      expect(await w.conversations.ownVariablesUrl(ORG)).toEqual({ textsOn: false, url: null });
    });

    it('is nothing when the address is already this app\'s own (texts are on)', async () => {
      const w = world();
      await w.conversations.enable(ORG);
      expect(await w.conversations.ownVariablesUrl(ORG)).toEqual({ textsOn: true, url: null });
      // Another AI in the same account still has its own address: a switch would replace it.
      w.assistants[NEW_AI].dynamic_variables_webhook_url = own;
      expect(await w.conversations.ownVariablesUrl(ORG, NEW_AI)).toEqual({ textsOn: true, url: own });
    });

    it('a new AI made here starts without an address of its own, so "create" has nothing to replace', async () => {
      const w = world();
      const posted: any[] = [];
      const inner = globalThis.fetch as any;
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
          if (init?.method === 'POST' && /\/ai\/assistants$/.test(url)) {
            posted.push(JSON.parse(init.body ?? '{}'));
            return { ok: true, status: 200, json: async () => ({ data: { id: NEW_AI, name: 'New' } }), text: async () => '{}' };
          }
          return inner(url, init);
        }),
      );
      await w.assistantService.createAssistant(ORG, { model: 'model-1' });
      expect(posted).toHaveLength(1);
      expect(posted[0].dynamic_variables_webhook_url ?? null).toBeNull();
    });
  });

  // Cause: enable() sets dynamic_variables_webhook_url to the app's own address without keeping the
  // office's, and disable() sets it to null.
  it.fails('bug 13: turning "answer texts" on and off again gives the office its own lead-details URL back', async () => {
    const own = 'https://crm.office.example/lead-context';
    const w = world({ ownVariablesUrl: own });

    await w.conversations.enable(ORG);
    // While the AI answers texts the app needs its own address there: that part is right.
    expect(w.assistants[OLD_AI].dynamic_variables_webhook_url).toBe(`${API}${ASSISTANT_VARIABLES_PATH}`);

    await w.conversations.disable(ORG);
    expect(w.assistants[OLD_AI].dynamic_variables_webhook_url).toBe(own);
  });
});
