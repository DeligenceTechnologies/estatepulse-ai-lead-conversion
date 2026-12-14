import { UnrecoverableError } from 'bullmq';
import { describe, expect, it } from 'vitest';
import type { SlackPostJobData } from '@/queue/slack/slack.types';
import { SlackPostWorker } from './slack-post.worker';

type Call = { method?: string; endpoint: string; data?: any; params?: any; retries?: number };

/** Answers Nango proxy calls by Slack method. */
const setup = (opts: { status?: string; answers?: Record<string, unknown>; links?: { orgId: string; userId: string; teamId: string; slackUserId: string }[] } = {}) => {
  const calls: Call[] = [];
  const cache = new Map<string, string>();
  const reauth: string[] = [];
  const answers: Record<string, unknown> = { '/chat.postMessage': { ok: true, ts: '1.0' }, '/users.lookupByEmail': { ok: true, user: { id: 'U_AGENT' } }, ...opts.answers };
  const worker = new SlackPostWorker(
    {
      integrationConnection: {
        findFirst: async () => ({ status: opts.status ?? 'connected', providerConfigKey: 'slack', nangoConnectionId: 'nango-1', externalAccountId: 'T1' }),
      },
      slackUserLink: {
        findFirst: async ({ where }: any) =>
          (opts.links ?? []).find((l) => l.orgId === where.orgId && l.userId === where.userId && l.teamId === where.teamId) ?? null,
      },
    } as any,
    { proxy: async (config: Call) => (calls.push(config), answers[config.endpoint]) } as any,
    { markReauthRequired: async (id: string) => void reauth.push(id) } as any,
    { client: { get: async (k: string) => cache.get(k) ?? null, set: async (k: string, v: string) => (cache.set(k, v), 'OK') } } as any,
    { get: () => true } as any,
  );
  return { worker, calls, cache, reauth };
};

const job = (to: SlackPostJobData['to']) =>
  ({ name: 'post', id: 'j1', data: { kind: 'lead_hot', orgId: 'org-1', connectionId: 'conn-1', to, text: 'hi', blocks: [{ type: 'section' }] } }) as any;

describe('SlackPostWorker', () => {
  it('posts to a channel once, never retried by Nango, with link previews off', async () => {
    const { worker, calls } = setup();
    expect(await worker.process(job({ channel: 'C1' }))).toBe('posted');
    expect(calls).toEqual([
      expect.objectContaining({
        method: 'POST',
        endpoint: '/chat.postMessage',
        retries: 0,
        data: { channel: 'C1', text: 'hi', blocks: [{ type: 'section' }], unfurl_links: false, unfurl_media: false },
      }),
    ]);
  });

  it('finds the agent by email once and DMs them', async () => {
    const { worker, calls } = setup();
    await worker.process(job({ userId: 'agent-1', email: 'Agent@Office.com ' }));
    await worker.process(job({ userId: 'agent-1', email: 'agent@office.com' }));
    expect(calls.filter((c) => c.endpoint === '/users.lookupByEmail')).toHaveLength(1);
    expect(calls.filter((c) => c.endpoint === '/chat.postMessage').map((c) => c.data.channel)).toEqual(['U_AGENT', 'U_AGENT']);
  });

  it('DMs the Slack account the agent linked, whatever its email, without looking anyone up by email', async () => {
    const { worker, calls } = setup({ links: [{ orgId: 'org-1', userId: 'agent-1', teamId: 'T1', slackUserId: 'U_LINKED' }] });
    expect(await worker.process(job({ userId: 'agent-1', email: 'rahul@abc.com' }))).toBe('posted');
    expect(calls.map((c) => [c.endpoint, c.data?.channel])).toEqual([['/chat.postMessage', 'U_LINKED']]);
  });

  it('never uses a link from another office or workspace for an agent', async () => {
    const { worker, calls } = setup({ links: [{ orgId: 'org-2', userId: 'agent-1', teamId: 'T1', slackUserId: 'U_OTHER' }, { orgId: 'org-1', userId: 'agent-1', teamId: 'T9', slackUserId: 'U_OLD' }] });
    await worker.process(job({ userId: 'agent-1', email: 'agent@office.com' }));
    expect(calls.filter((c) => c.endpoint === '/chat.postMessage').map((c) => c.data.channel)).toEqual(['U_AGENT']);
  });

  it('skips an agent who is not in the workspace, and remembers that for a while', async () => {
    const { worker, calls } = setup({ answers: { '/users.lookupByEmail': { ok: false, error: 'users_not_found' } } });
    expect(await worker.process(job({ userId: 'agent-1', email: 'new@office.com' }))).toBe('skipped');
    expect(await worker.process(job({ userId: 'agent-1', email: 'new@office.com' }))).toBe('skipped');
    expect(calls.map((c) => c.endpoint)).toEqual(['/users.lookupByEmail']);
  });

  it('drops the alert when Slack was disconnected after it was queued', async () => {
    const { worker, calls } = setup({ status: 'disconnected' });
    expect(await worker.process(job({ channel: 'C1' }))).toBe('skipped');
    expect(calls).toHaveLength(0);
  });

  it('gives up on a channel that is gone, and parks the connection when the token is revoked', async () => {
    const gone = setup({ answers: { '/chat.postMessage': { ok: false, error: 'channel_not_found' } } });
    await expect(gone.worker.process(job({ channel: 'C1' }))).rejects.toBeInstanceOf(UnrecoverableError);
    expect(gone.reauth).toHaveLength(0);

    const revoked = setup({ answers: { '/chat.postMessage': { ok: false, error: 'token_revoked' } } });
    await expect(revoked.worker.process(job({ channel: 'C1' }))).rejects.toBeInstanceOf(UnrecoverableError);
    expect(revoked.reauth).toEqual(['nango-1']);
  });

  it('retries later when Slack rate-limits it', async () => {
    const { worker } = setup({ answers: { '/chat.postMessage': { ok: false, error: 'ratelimited' } } });
    const error = await worker.process(job({ channel: 'C1' })).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(UnrecoverableError);
    expect((error as Error).message).toContain('ratelimited');
  });
});
