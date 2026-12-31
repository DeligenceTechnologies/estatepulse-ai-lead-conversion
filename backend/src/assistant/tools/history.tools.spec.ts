import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { fakeRefs } from './fake-refs.test';
import { historyTools } from './history.tools';

const owner: AuthContext = { userId: 'owner-1', organizationId: 'org-1', sessionId: 's', roleIds: [], permissions: ['call.view', 'call.view_all'] };

const row = (id: string, result: string, outcome = 'ANSWERED') => ({
  id,
  leadId: 'lead-1',
  leadName: 'Maria Lopez',
  leadPhone: '(512) 555-0101',
  temperature: 'warm',
  provider: 'telnyx',
  providerCallId: `v3:${id}`,
  direction: 'outbound',
  status: 'completed',
  outcome,
  result,
  durationSeconds: 21,
  recordingUrl: 'https://recordings.example/x.mp3',
  hasTranscript: true,
  startedAt: null,
  endedAt: null,
  createdAt: '2026-12-15T10:00:00.000Z',
  agentId: null,
  agentName: null,
});

function setup() {
  const history = {
    listCalls: vi.fn(async () => [row('call-1', 'voicemail'), row('call-2', 'talked')]),
    callResults: vi.fn(async () => ({ total: 40, byResult: { talked: 9, handoff: 1, voicemail: 12, no_answer: 14, failed: 4, running: 0 } })),
  };
  const tool = historyTools(history as any, {} as any).find((t) => t.name === 'call_list')!;
  return { history, tool, refs: fakeRefs() };
}

describe('call_list', () => {
  it('counts every matching call by how it ended, so voicemail is not read as answered and the count does not stop at the page', async () => {
    const s = setup();
    const out: any = await s.tool.run({ auth: owner, refs: s.refs, threadId: 't' } as any, { limit: 2 } as any);
    expect(out.total).toBe(40);
    expect(out.shown).toBe(2);
    expect(out.results).toEqual({ talked: 9, handoff: 1, voicemail: 12, no_answer: 14, failed: 4, running: 0 });
    expect(out.calls.map((c: any) => c.result)).toEqual(['voicemail', 'talked']);
    // The counts use the same filters as the list.
    expect(s.history.callResults).toHaveBeenCalledWith(owner, (s.history.listCalls.mock.calls[0] as any[])[1]);
  });

  it('gives refs, never ids, the recording link or the provider id', async () => {
    const s = setup();
    const out: any = await s.tool.run({ auth: owner, refs: s.refs, threadId: 't' } as any, { limit: 2 } as any);
    expect(out.calls[0]).toMatchObject({ ref: 'C1', leadRef: 'L1', agentRef: null });
    expect(JSON.stringify(out)).not.toMatch(/call-1|lead-1|recordings\.example|v3:/);
  });

  it('tells the model which results count as answered', () => {
    expect(setup().tool.description).toMatch(/voicemail \(it reached voicemail; the lead did NOT pick up\)/);
    expect(setup().tool.description).toMatch(/Only talked and handoff count as answered/);
  });
});
