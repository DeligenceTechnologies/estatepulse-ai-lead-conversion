import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DemoCallService } from './demo-call.service';
import { DemoTranscriptService, toLines } from './demo-transcript.service';

const sig = vi.hoisted(() => ({ ok: true }));
vi.mock('@/common/utils/crypto', () => ({ verifyTelnyxSignature: () => sig.ok }));

const NOW = new Date('2026-12-22T10:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;

/** As Telnyx sends them: newest first, with the tool call and its result in between. */
const MESSAGES = [
  { role: 'user', text: 'Bye', sent_at: '2026-12-22T09:51:30Z' },
  { role: 'tool', text: '{"ok":true}', sent_at: '2026-12-22T09:51:21Z' },
  { role: 'assistant', text: null, sent_at: '2026-12-22T09:51:20Z' },
  { role: 'user', text: ' Two\u0000 bedrooms ', sent_at: '2026-12-22T09:51:10Z' },
  { role: 'assistant', text: 'Hi Sam', sent_at: '2026-12-22T09:51:00Z' },
];
const LINES = [
  { who: 'ai', text: 'Hi Sam', at: '2026-12-22T09:51:00.000Z' },
  { who: 'visitor', text: 'Two bedrooms', at: '2026-12-22T09:51:10.000Z' },
  { who: 'visitor', text: 'Bye', at: '2026-12-22T09:51:30.000Z' },
];

const finished = { id: 'r1', outcome: 'placed', callControlId: 'v3:a b', createdAt: ago(10 * MIN), answeredAt: ago(9 * MIN), endedAt: ago(5 * MIN) };

function setup({ call = finished as any, saved = null as any, pages = [MESSAGES] as any[][], found = true, status = 200, key = 'KEY' } = {}) {
  const fetchMock = vi.fn(async (url: string) => {
    const page = Number(/page\[number\]=(\d+)/.exec(url)?.[1] ?? 1);
    const body = url.includes('/messages') ? { data: pages[page - 1] ?? [], meta: { total_pages: pages.length } } : { data: found ? [{ id: 'c1' }] : [] };
    return { ok: status === 200, status, text: async () => JSON.stringify(body) };
  });
  vi.stubGlobal('fetch', fetchMock);
  const prisma = {
    demoCallRequest: { findUnique: vi.fn(async () => call), findMany: vi.fn(async () => (call ? [call] : [])) },
    demoCallTranscript: { findUnique: vi.fn(async () => (saved ? { lines: saved } : null)), upsert: vi.fn(async () => ({})) },
  };
  const service = new DemoTranscriptService(prisma as any, { get: () => key } as any);
  return { service, prisma, fetchMock, upsert: prisma.demoCallTranscript.upsert };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('toLines', () => {
  it('keeps what was said, oldest first, without tool calls or blank turns', () => {
    expect(toLines(MESSAGES)).toEqual(LINES);
  });
  it('does not turn messages around that already come oldest first', () => {
    expect(toLines([...MESSAGES].reverse())).toEqual(LINES);
  });
  it('answers nothing for nothing', () => {
    expect(toLines([])).toEqual([]);
  });
});

describe('read', () => {
  it('reads a finished call from Telnyx and keeps a copy', async () => {
    const { service, upsert, fetchMock } = setup();
    expect(await service.read('r1')).toEqual({ status: 'ready', lines: LINES });
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { requestId: 'r1' }, create: { requestId: 'r1', lines: LINES } }));
    expect(fetchMock.mock.calls[0][0]).toContain('call_control_id=eq.v3%3Aa%20b');
  });
  it('answers from the copy without asking Telnyx', async () => {
    const { service, fetchMock } = setup({ saved: LINES });
    expect(await service.read('r1')).toEqual({ status: 'ready', lines: LINES });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('still answers when the copy can be neither read nor written', async () => {
    const { service, prisma } = setup();
    prisma.demoCallTranscript.findUnique.mockRejectedValue(new Error('no table'));
    prisma.demoCallTranscript.upsert.mockRejectedValue(new Error('no table'));
    expect((await service.read('r1')).status).toBe('ready');
  });
  it('joins every page of a long call', async () => {
    const { service, fetchMock } = setup({ pages: [MESSAGES.slice(0, 3), MESSAGES.slice(3)] });
    expect((await service.read('r1')).lines).toEqual(LINES);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it.each([
    ['still going', { endedAt: null }, 'live'],
    ['just ended', { endedAt: ago(5_000) }, 'processing'],
  ])('shows the lines so far without keeping them when the call is %s', async (_, change, status) => {
    const { service, upsert } = setup({ call: { ...finished, ...change } });
    expect(await service.read('r1')).toEqual({ status, lines: LINES });
    expect(upsert).not.toHaveBeenCalled();
  });
  it('treats an old call whose hang-up event was lost as over', async () => {
    const { service } = setup({ call: { ...finished, createdAt: ago(60 * MIN), endedAt: null } });
    expect((await service.read('r1')).status).toBe('ready');
  });
  it.each([
    [5, 'processing'],
    [11, 'empty'],
  ])('with no conversation %i minutes after the call: %s', async (minutes, status) => {
    const { service, upsert } = setup({ call: { ...finished, endedAt: ago(minutes * MIN) }, found: false });
    expect(await service.read('r1')).toEqual({ status, lines: [] });
    expect(upsert).not.toHaveBeenCalled();
  });
  it.each([
    ['refused', { outcome: 'refused', callControlId: null }],
    ['never answered', { answeredAt: null }],
  ])('has none for a call that was %s, and does not ask Telnyx', async (_, change) => {
    const { service, fetchMock } = setup({ call: { ...finished, ...change } });
    expect(await service.read('r1')).toEqual({ status: 'none', lines: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('404s an unknown request, and says plainly when Telnyx or the key fails', async () => {
    await expect(setup({ call: null }).service.read('x')).rejects.toMatchObject({ status: 404 });
    await expect(setup({ status: 500 }).service.read('r1')).rejects.toMatchObject({ status: 502, message: expect.not.stringContaining('/ai/') });
    await expect(setup({ key: '' }).service.read('r1')).rejects.toMatchObject({ status: 503, code: 'TELNYX_NOT_SET' });
  });
});

describe('saving after the call', () => {
  it('waits for the last lines, then keeps them', async () => {
    const { service, upsert } = setup();
    service.saveSoon({ id: 'r1' });
    await vi.advanceTimersByTimeAsync(19_000);
    expect(upsert).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(upsert).toHaveBeenCalledTimes(1);
  });
  it('keeps nothing while Telnyx has no lines yet, so the catch-up tries again', async () => {
    const { service, upsert } = setup({ pages: [[]] });
    service.saveSoon({ callControlId: 'v3:a b' });
    await vi.advanceTimersByTimeAsync(21_000);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('the catch-up records an old silent call as empty, and survives Telnyx being down', async () => {
    const silent = setup({ call: { ...finished, endedAt: ago(30 * MIN) }, pages: [[]] });
    await silent.service.catchUp();
    expect(silent.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: { requestId: 'r1', lines: [] } }));
    const down = setup({ status: 500 });
    await expect(down.service.catchUp()).resolves.toBeUndefined();
    expect(down.upsert).not.toHaveBeenCalled();
  });
  it('starts from a signed hang-up event of a demo call only', async () => {
    const env: Record<string, unknown> = { DEMO_TELNYX_API_KEY: 'K', DEMO_TELNYX_FROM_NUMBER: '+15550001234', DEMO_TELNYX_PUBLIC_KEY: 'p', PUBLIC_API_URL: 'https://api.example.com' };
    const history = { ended: vi.fn(async () => undefined) };
    const transcripts = { saveSoon: vi.fn() };
    const demo = new DemoCallService({} as any, { get: (k: string) => env[k] } as any, {} as any, {} as any, history as any, transcripts as any);
    const rid = '019411aa-0000-7000-8000-000000000001';
    const hangup = (state: object) => ({
      data: { event_type: 'call.hangup', payload: { call_control_id: 'v3:a', client_state: Buffer.from(JSON.stringify(state)).toString('base64') } },
    });
    await demo.onEvent(hangup({ leadId: 'x' }), {});
    sig.ok = false;
    await demo.onEvent(hangup({ demo: 1, firstName: 'Sam', rid }), {});
    sig.ok = true;
    expect(transcripts.saveSoon).not.toHaveBeenCalled();
    await demo.onEvent(hangup({ demo: 1, firstName: 'Sam', rid }), {});
    expect(transcripts.saveSoon).toHaveBeenCalledWith({ id: rid, callControlId: 'v3:a' });
  });
});
