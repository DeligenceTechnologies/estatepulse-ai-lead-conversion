import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantService } from './assistant.service';

/**
 * AI Settings shows the call notices next to the greeting and says when the greeting leaves out that
 * this is an AI for the business (every call then opens with that sentence in front). The notices are
 * the office's own settings: saving them never goes to Telnyx.
 */
describe('call notices and the greeting check in AI Settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  const setup = (greeting: string, notices = { callOptOutNotice: false, callNumberNotice: false }) => {
    const sent: { method: string; body: any }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
        const body = init?.body ? JSON.parse(init.body) : null;
        sent.push({ method: init?.method ?? 'GET', body });
        return { ok: true, status: 200, json: async () => ({ data: { greeting: body?.greeting ?? greeting, instructions: '# Role', tools: [], telephony_settings: {} } }), text: async () => '' };
      }),
    );
    const settings = { callRecordingEnabled: true, ...notices };
    const prisma = {
      organizationSetting: {
        findUnique: vi.fn(async () => settings),
        updateMany: vi.fn(async ({ data }: { data: object }) => Object.assign(settings, data)),
      },
      organization: { findUnique: vi.fn(async () => ({ name: 'Oakline Realty' })) },
    };
    const creds = { getCreds: vi.fn(async () => ({ apiKey: 'KEY', assistantId: 'assistant-1' })) };
    const service = new AssistantService(creds as any, prisma as any, { isEnabled: vi.fn(async () => false) } as any, { get: vi.fn(async () => []) } as any);
    return { service, prisma, sent };
  };

  it('a greeting that says it is an AI for the office needs nothing added', async () => {
    const { service } = setup('Hi {{firstName}}, this is the AI assistant for {{brokerage}}.');
    expect(await service.getAssistant('org-1')).toMatchObject({ opt_out_notice: false, number_notice: false, greeting_identity_added: false });
  });

  it('a greeting without it is flagged, so the form can say the sentence will be added', async () => {
    const { service } = setup("Hi {{firstName}}, it's Sarah!");
    expect(await service.getAssistant('org-1')).toMatchObject({ greeting_identity_added: true });
  });

  it('saving the notices keeps them on the office, not on Telnyx', async () => {
    const { service, prisma, sent } = setup('Hi, the AI assistant for Oakline Realty.');
    const saved = await service.updateAssistant('org-1', { opt_out_notice: true, number_notice: true });
    expect(prisma.organizationSetting.updateMany).toHaveBeenCalledWith({ where: { orgId: 'org-1' }, data: { callOptOutNotice: true, callNumberNotice: true } });
    expect(saved).toMatchObject({ opt_out_notice: true, number_notice: true });
    for (const r of sent.filter((x) => x.method === 'PATCH')) {
      expect(r.body).not.toHaveProperty('opt_out_notice');
      expect(r.body).not.toHaveProperty('number_notice');
    }
  });
});
