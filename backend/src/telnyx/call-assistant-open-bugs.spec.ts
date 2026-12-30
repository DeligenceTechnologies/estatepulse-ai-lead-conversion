import { Prisma } from '@prisma/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InCallBookingSettingsService } from '@/calendar/booking/in-call-booking-settings.service';
import { AssistantService } from './assistant.service';
import { ASSISTANT_VARIABLES_PATH, SmsConversationService } from './sms/sms-conversation.service';

/**
 * Bugs from the Call Assistant review (section 6: bugs 10, 11 and 13). 10 and 11 are fixed and are
 * plain tests now. 13 is confirmed and NOT fixed yet (it waits for a decision), as is bug 17 in
 * engine.service.spec.ts.
 *
 * An unfixed bug's test states what an office expects and is marked `it.fails`: it passes while the
 * bug is there and turns red on the day the bug is fixed. When that happens, change it to `it`.
 */
const ORG = 'org-1';
const OLD_AI = 'assistant-11111111-1111-1111-1111-111111111111';
const NEW_AI = 'assistant-22222222-2222-2222-2222-222222222222';
const PROFILE = 'profile-1';
const API = 'https://api.example.com';

/** One Telnyx account with two AIs and one messaging profile, and the office's settings row. */
function world(opts: { ownVariablesUrl?: string; booking?: object } = {}) {
  const assistant = (id: string) => ({ id, name: id, greeting: 'Hi, the AI assistant for Oakline Realty.', instructions: '# Role', tools: [], telephony_settings: {}, enabled_features: ['telephony'], dynamic_variables_webhook_url: opts.ownVariablesUrl ?? null });
  const assistants: Record<string, any> = { [OLD_AI]: assistant(OLD_AI), [NEW_AI]: assistant(NEW_AI) };
  const profile: Record<string, any> = { id: PROFILE, ai_assistant_id: null };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
      const body = init?.body ? JSON.parse(init.body) : null;
      const write = init?.method === 'PATCH' || init?.method === 'POST';
      const ai = /\/ai\/assistants\/(assistant-[0-9a-f-]+)$/.exec(url)?.[1];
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
  const conversations = new SmsConversationService(prisma as any, creds as any, config as any, { ensure: vi.fn(async () => undefined) } as any);
  const assistantService = new AssistantService(creds as any, prisma as any, conversations, { get: vi.fn(async () => []) } as any);
  const booking = new InCallBookingSettingsService(prisma as any, creds as any, {} as any, {} as any, config as any);
  return { assistants, profile, conversations, assistantService, booking, credentials };
}

describe('Call Assistant: confirmed bugs that still wait for a decision', () => {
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
