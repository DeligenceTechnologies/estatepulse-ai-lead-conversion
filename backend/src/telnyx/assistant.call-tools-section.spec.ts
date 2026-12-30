import { afterEach, describe, expect, it, vi } from 'vitest';
import { AssistantService } from './assistant.service';
import { CALL_TOOLS_PROMPT_END, CALL_TOOLS_PROMPT_START, withCallToolsSection } from './tools/call-tools';

/**
 * "Save changes" on Call Assistant sends the instructions, and the server writes the app's own
 * "callbacks and outcomes" part again. With live transfer on, that part also holds the lines that
 * tell the AI when to call transfer_to_agent. A save must write them again too: without them the
 * transfer tool is still on the AI, but nothing tells it when to use it (QA review, bug 12).
 */
describe('saving the instructions keeps the live-transfer lines', () => {
  afterEach(() => vi.unstubAllGlobals());

  const TRANSFER_HEADING = '# Live transfer to an agent (phone calls only)';

  const setup = (callTools: object, live: string) => {
    const patches: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
        const body = init?.body ? JSON.parse(init.body) : null;
        if (init?.method === 'PATCH' || init?.method === 'POST') patches.push(body);
        return { ok: true, status: 200, json: async () => ({ data: { greeting: 'Hi, the AI assistant for Oakline Realty.', instructions: body?.instructions ?? live, tools: [], telephony_settings: {} } }), text: async () => '' };
      }),
    );
    const prisma = {
      organizationSetting: {
        findUnique: vi.fn(async ({ select }: { select?: Record<string, boolean> }) => (select?.callTools ? { callTools } : select?.knowledge ? { knowledge: null } : { callRecordingEnabled: false })),
        updateMany: vi.fn(async () => ({ count: 1 })),
      },
      organization: { findUnique: vi.fn(async () => ({ name: 'Oakline Realty' })) },
      integration: { findFirst: vi.fn(async () => null) },
    };
    const creds = { getCreds: vi.fn(async () => ({ apiKey: 'KEY', assistantId: 'assistant-1' })) };
    const service = new AssistantService(creds as any, prisma as any, { isEnabled: vi.fn(async () => false) } as any, { get: vi.fn(async () => []) } as any);
    const savedInstructions = () => String(patches.find((p) => typeof p?.instructions === 'string')?.instructions ?? '');
    return { service, savedInstructions };
  };

  const provisioned = (transfer: string, enabled = true) => ({
    enabled,
    telnyx: { tokenHash: 'h', secretId: 's', secretIdentifier: 'id', toolIds: ['t1'], assistantId: 'assistant-1', url: 'https://api.example.com', full: enabled, transfer },
  });

  it('live transfer on for hot leads and on request: the lines are still there after a save', async () => {
    const live = withCallToolsSection('# Role\nYou are Sarah.', true, { onHotLead: true, onRequest: true });
    expect(live).toContain(TRANSFER_HEADING);
    const { service, savedInstructions } = setup(provisioned('hot,request'), live);

    await service.updateAssistant('org-1', { instructions: live.replace('You are Sarah.', 'You are Sarah, a friendly assistant.') });

    const saved = savedInstructions();
    expect(saved).toContain('You are Sarah, a friendly assistant.');
    expect(saved).toContain(TRANSFER_HEADING);
    expect(saved).toContain('the lead asks to speak with a real person or an agent');
    expect(saved).toContain('the lead is ready to move');
  });

  it('only "when the lead asks for a person": the save keeps that trigger and does not add the other', async () => {
    const live = withCallToolsSection('# Role', true, { onHotLead: false, onRequest: true });
    const { service, savedInstructions } = setup(provisioned('request'), live);

    await service.updateAssistant('org-1', { instructions: live });

    const saved = savedInstructions();
    expect(saved).toContain(TRANSFER_HEADING);
    expect(saved).toContain('the lead asks to speak with a real person or an agent');
    expect(saved).not.toContain('the lead is ready to move');
  });

  it('live transfer off: a save adds no transfer lines', async () => {
    const live = withCallToolsSection('# Role', true, null);
    const { service, savedInstructions } = setup(provisioned(''), live);

    await service.updateAssistant('org-1', { instructions: live });

    const saved = savedInstructions();
    expect(saved).toContain(CALL_TOOLS_PROMPT_START);
    expect(saved).not.toContain(TRANSFER_HEADING);
  });

  it('"Callbacks and outcomes" off: only the opt-out part is kept, with no transfer lines', async () => {
    const live = withCallToolsSection('# Role', false);
    const { service, savedInstructions } = setup(provisioned('hot,request', false), live);

    await service.updateAssistant('org-1', { instructions: live });

    const saved = savedInstructions();
    expect(saved).toContain('# Opting out');
    expect(saved).not.toContain(TRANSFER_HEADING);
    expect(saved.split(CALL_TOOLS_PROMPT_END).length - 1).toBe(1);
  });
});
