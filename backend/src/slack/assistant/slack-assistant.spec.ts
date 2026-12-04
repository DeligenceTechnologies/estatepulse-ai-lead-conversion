import { describe, expect, it } from 'vitest';
import { AppError } from '@/common/errors/app-error';
import { fromSlackText, SlackAssistantService } from './slack-assistant.service';
import { actionCardBlocks, answerBlocks, decidedBlocks, toMrkdwn } from './slack-format';
import { SlackLinkService } from './slack-link.service';
import { SlackTurnSink } from './slack-turn.sink';
import { SlackTurnWorker } from './slack-turn.worker';

const APP = 'https://app.example.com';
const ORG = 'org-1';
const TEAM = 'T1';
const ROW = { id: 'conn-1', orgId: ORG, providerConfigKey: 'slack', nangoConnectionId: 'nango-1' } as any;
const LEAD = { kind: 'lead' as const, id: 'lead-9', name: 'Maria Lopez' };

const redisStub = () => {
  const store = new Map<string, string>();
  return {
    store,
    client: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string, ...rest: unknown[]) => {
        if (rest.includes('NX') && store.has(k)) return null;
        store.set(k, v);
        return 'OK';
      },
      del: async (k: string) => (store.delete(k) ? 1 : 0),
    },
  };
};

const card = (over: Record<string, unknown> = {}) =>
  ({ id: 'a1', messageId: 'm1', tool: 'update_lead', status: 'proposed', title: 'Mark Maria as hot', summary: 'From warm to hot', changes: [{ field: 'Temperature', from: 'warm', to: 'hot' }], error: null, expiresAt: null, decidedAt: null, ...over }) as any;

describe('Slack text', () => {
  it('turns the app’s markdown into Slack mrkdwn, with named leads as links and other refs dropped', () => {
    const out = toMrkdwn('## Hot leads\n- **Maria Lopez [L1]** wants a call\n- Sam [L7] is new\nSee [docs](https://x.y/z) & <stuff>', { L1: LEAD }, APP);
    expect(out).toBe(
      [
        '*Hot leads*',
        '• *<https://app.example.com/leads?lead=lead-9|Maria Lopez>* wants a call',
        '• Sam is new',
        'See <https://x.y/z|docs> &amp; &lt;stuff&gt;',
      ].join('\n'),
    );
  });

  it('gives a lead named elsewhere in the sentence a small link, and never pings anyone', () => {
    expect(toMrkdwn('Call her today [L1]', { L1: LEAD }, APP)).toBe('Call her today <https://app.example.com/leads?lead=lead-9|↗>');
    expect(toMrkdwn('<!channel> hi', {}, APP)).toBe('&lt;!channel&gt; hi');
  });

  it('splits a long answer under Slack’s block limit', () => {
    const blocks = answerBlocks(Array.from({ length: 200 }, (_, i) => `line ${i} ${'x'.repeat(30)}`).join('\n'));
    expect(blocks.length).toBeGreaterThan(1);
    for (const b of blocks as any[]) expect(b.text.text.length).toBeLessThanOrEqual(3000);
  });

  it('reads what a person typed in Slack', () => {
    expect(fromSlackText('<@UBOT> show &lt;hot&gt; leads &amp; <https://a.b|this> to <@U2|sam> in <#C1|sales>', 'UBOT')).toBe(
      'show <hot> leads & this (https://a.b) to @someone in #sales',
    );
  });
});

describe('Approve and Cancel cards', () => {
  it('shows the change with both buttons, and replaces them once decided', () => {
    const blocks = actionCardBlocks(card());
    expect((blocks[0] as any).text.text).toContain('• Temperature: warm → hot');
    const buttons = (blocks[1] as any).elements.map((e: any) => [e.action_id, e.value]);
    expect(buttons).toEqual([
      ['assistant_confirm', 'a1'],
      ['assistant_reject', 'a1'],
    ]);
    const after = decidedBlocks(blocks, 'a1', '✅ Approved');
    expect(after[1]).toEqual({ type: 'context', elements: [{ type: 'mrkdwn', text: '✅ Approved' }] });
  });

  it('sends a bulk card above 10 leads to the app to approve; Slack can only cancel it', () => {
    const blocks = actionCardBlocks(card({ bulk: { total: 25, status: null, sample: ['A', 'B'] } }), `${APP}/assistant?chat=t1`);
    const elements = (blocks[1] as any).elements;
    expect(elements[0]).toMatchObject({ url: `${APP}/assistant?chat=t1` });
    expect(elements.map((e: any) => e.action_id)).not.toContain('assistant_confirm');
  });
});

describe('SlackTurnSink', () => {
  it('collects a turn into one message: answer, lead links, and a card', async () => {
    const updates: { text: string; blocks: any[] }[] = [];
    const progress: string[] = [];
    const sink = new SlackTurnSink(
      { progress: async (label) => void progress.push(label), deliver: async (text, blocks) => void updates.push({ text, blocks }) },
      APP,
      null,
    );
    sink.send({ type: 'thread', threadId: 't1', title: null });
    sink.send({ type: 'text', text: 'Let me look.' });
    sink.send({ type: 'tool.started', toolUseId: 'x', tool: 'search_leads', label: 'Searching leads' });
    sink.send({ type: 'text', text: 'Maria Lopez [L1] is warm. ' });
    sink.send({ type: 'text', text: 'Want me to mark her hot?' });
    sink.send({ type: 'refs', refs: { L1: LEAD } });
    sink.send({ type: 'action', action: card() });
    sink.send({ type: 'done', awaitingConfirmation: true });
    await sink.finish();

    expect(sink.threadId).toBe('t1');
    expect(sink.statusOf('a1')).toBe('proposed');
    const last = updates.at(-1)!;
    expect(last.blocks[0].text.text).toBe('Let me look.\n\n<https://app.example.com/leads?lead=lead-9|Maria Lopez> is warm. Want me to mark her hot?');
    expect(last.blocks.some((b) => b.block_id === 'assistant_action:a1')).toBe(true);
    expect(updates).toHaveLength(1);
    expect(progress).toEqual(['Searching leads']);
  });

  it('shows an error in place of an answer', async () => {
    const updates: any[] = [];
    const sink = new SlackTurnSink({ progress: async () => undefined, deliver: async (_t, blocks) => void updates.push(blocks) }, APP, null);
    sink.fail('You have sent a lot of messages. Try again in a minute.');
    await sink.finish();
    expect(updates[0][0].text.text).toBe('⚠️ You have sent a lot of messages. Try again in a minute.');
  });
});

describe('SlackAssistantService', () => {
  const setup = (linked: string | null, owner = 'user-1') => {
    const turns: { name: string; data: any; opts: any }[] = [];
    const posts: any[] = [];
    const service = new SlackAssistantService(
      { add: async (name: string, data: any, opts: any) => void turns.push({ name, data, opts }) } as any,
      { userFor: async () => linked, offer: async () => `${APP}/slack/link?token=tok` } as any,
      { enqueue: async (job: any) => void posts.push(job) } as any,
      redisStub() as any,
      { assistantAction: { findFirst: async () => ({ userId: owner }) } } as any,
    );
    return { service, turns, posts };
  };

  it('queues a linked member’s message as a turn', async () => {
    const { service, turns, posts } = setup('user-1');
    await service.onDirectMessage(ROW, TEAM, { user: 'U1', channel: 'D1', text: 'my hot leads', ts: '1.0' });
    expect(turns).toEqual([
      {
        name: 'message',
        data: { orgId: ORG, connectionId: 'conn-1', teamId: TEAM, slackUserId: 'U1', channel: 'D1', userId: 'user-1', text: 'my hot leads', messageTs: '1.0' },
        opts: { jobId: expect.stringMatching(/^slack-turn-/) },
      },
    ]);
    expect(posts).toHaveLength(0);
  });

  it('offers an unlinked member the link, once in a while, and passes nothing they wrote on', async () => {
    const { service, turns, posts } = setup(null);
    await service.onDirectMessage(ROW, TEAM, { user: 'U1', channel: 'D1', text: 'hi', ts: '1.0' });
    await service.onDirectMessage(ROW, TEAM, { user: 'U1', channel: 'D1', text: 'hello?', ts: '2.0' });
    expect(turns).toHaveLength(0);
    expect(posts).toHaveLength(1);
    expect(JSON.stringify(posts[0].blocks)).toContain(`${APP}/slack/link?token=tok`);
  });

  it('answers a linked member’s @mention in a thread under it, with a chat for that thread', async () => {
    const { service, turns } = setup('user-1');
    await service.onMention({ ...ROW, metadata: { botUserId: 'UBOT' } }, TEAM, { user: 'U1', channel: 'C1', text: '<@UBOT> who is hot?', ts: '7.0' });
    expect(turns[0]).toMatchObject({ name: 'message', data: { channel: 'C1', threadTs: '7.0', place: 'channel', text: 'who is hot?', userId: 'user-1' } });
  });

  it('offers an unlinked member the link privately, in the thread they wrote in', async () => {
    const { service, turns, posts } = setup(null);
    await service.onMention(ROW, TEAM, { user: 'U1', channel: 'C1', text: 'hi', ts: '8.0', thread_ts: '7.0' });
    expect(turns).toHaveLength(0);
    expect(posts[0].to).toEqual({ channel: 'C1', ephemeralTo: 'U1', threadTs: '7.0' });
  });

  it('offers the link in the channel itself after a mention outside a thread, where Slack can show it', async () => {
    const { service, turns, posts } = setup(null);
    await service.onMention(ROW, TEAM, { user: 'U1', channel: 'C1', text: 'hi', ts: '8.0' });
    expect(turns).toHaveLength(0);
    expect(posts[0].to).toEqual({ channel: 'C1', ephemeralTo: 'U1' });
  });

  it('offers the link on every channel mention, since the private note is gone after a reload', async () => {
    const { service, posts } = setup(null);
    await service.onDirectMessage(ROW, TEAM, { user: 'U1', channel: 'D1', text: 'hi', ts: '1.0' });
    await service.onMention(ROW, TEAM, { user: 'U1', channel: 'C1', text: 'hi', ts: '8.0' });
    await service.onMention(ROW, TEAM, { user: 'U1', channel: 'C1', text: 'still there?', ts: '9.0' });
    expect(posts.map((p) => p.to)).toEqual([{ channel: 'D1' }, { channel: 'C1', ephemeralTo: 'U1' }, { channel: 'C1', ephemeralTo: 'U1' }]);
  });

  it('queues an Approve click once, and ignores clicks from members who are not linked', async () => {
    const click = (action_id: string) => ({
      type: 'block_actions',
      team: { id: TEAM },
      user: { id: 'U1' },
      channel: { id: 'D1' },
      message: { ts: '5.0', blocks: [] },
      actions: [{ action_id, value: 'a1' }],
    });
    const { service, turns } = setup('user-1');
    await service.onBlockActions(ROW, click('assistant_confirm'));
    await service.onBlockActions(ROW, click('open_in_realtyva'));
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ name: 'decide', data: { actionId: 'a1', decision: 'confirm', cardTs: '5.0', userId: 'user-1' } });

    const stranger = setup(null);
    await stranger.service.onBlockActions(ROW, click('assistant_confirm'));
    expect(stranger.turns).toHaveLength(0);
  });

  it('tells a teammate privately that only the asker can approve, and leaves the card alone', async () => {
    const { service, turns, posts } = setup('user-2', 'user-1');
    await service.onBlockActions(ROW, {
      type: 'block_actions',
      team: { id: TEAM },
      user: { id: 'U2' },
      channel: { id: 'C1' },
      message: { ts: '5.0', blocks: [] },
      actions: [{ action_id: 'assistant_confirm', value: 'a1' }],
    });
    expect(turns).toHaveLength(0);
    expect(posts).toEqual([expect.objectContaining({ kind: 'not_yours', to: { channel: 'C1', ephemeralTo: 'U2' } })]);
  });
});

describe('SlackLinkService', () => {
  const auth = { userId: 'user-1', organizationId: ORG, sessionId: 's', roleIds: [], permissions: [] };
  const setup = (slackEmail: string | null) => {
    const redis = redisStub();
    const created: any[] = [];
    const posts: any[] = [];
    const prisma = {
      slackUserLink: { findFirst: async () => null, deleteMany: (a: any) => a, create: (a: any) => (created.push(a.data), a) },
      integrationConnection: { findFirst: async () => ({ accountName: 'Sunny Realty', providerConfigKey: 'slack', nangoConnectionId: 'nango-1' }) },
      user: { findFirst: async () => ({ email: 'Sunny@Office.com', firstName: 'Sunny', lastName: 'P' }) },
      $transaction: async (ops: unknown[]) => ops,
    };
    const nango = { proxy: async () => ({ ok: true, user: { profile: { email: slackEmail ?? undefined } } }) };
    const service = new SlackLinkService(
      prisma as any,
      redis as any,
      nango as any,
      { enqueue: async (job: any) => (posts.push(job), 'j') } as any,
      { quietly: () => undefined } as any,
      { get: () => APP } as any,
    );
    return { service, redis, created, posts };
  };
  const tokenOf = (url: string | null) => new URL(url!).searchParams.get('token')!;

  it('links the member when their Slack email is the RealtyVA sign-in email, once', async () => {
    const { service, redis, created, posts } = setup('sunny@office.com');
    const token = tokenOf(await service.offer({ orgId: ORG, connectionId: 'conn-1', teamId: TEAM, slackUserId: 'U1' }));
    expect(await service.confirm(auth, token)).toEqual({ workspace: 'Sunny Realty' });
    expect(created).toEqual([{ orgId: ORG, userId: 'user-1', teamId: TEAM, slackUserId: 'U1' }]);
    expect(posts[0]).toMatchObject({ kind: 'linked', to: { channel: 'U1' } });
    expect(redis.store.size).toBe(0);
    await expect(service.confirm(auth, token)).rejects.toMatchObject({ code: 'SLACK_LINK_EXPIRED' });
  });

  it('refuses a Slack account with another email, and a link from another office', async () => {
    const other = setup('someone@else.com');
    const token = tokenOf(await other.service.offer({ orgId: ORG, connectionId: 'conn-1', teamId: TEAM, slackUserId: 'U1' }));
    await expect(other.service.confirm(auth, token)).rejects.toMatchObject({ code: 'SLACK_EMAIL_MISMATCH' });
    expect(other.created).toHaveLength(0);

    const elsewhere = setup('sunny@office.com');
    const t2 = tokenOf(await elsewhere.service.offer({ orgId: 'org-2', connectionId: 'conn-9', teamId: TEAM, slackUserId: 'U1' }));
    const error = await elsewhere.service.confirm(auth, t2).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).code).toBe('SLACK_LINK_OTHER_OFFICE');
  });
});

describe('SlackTurnWorker', () => {
  const setup = (opts: { allowed?: boolean; send?: (sink: any, input: any) => Promise<void> } = {}) => {
    const calls: { endpoint: string; data: any }[] = [];
    const redis = redisStub();
    const sent: any[] = [];
    const assistant = {
      status: async () => ({ enabled: true, allowed: opts.allowed ?? true, included: true }),
      send: async (_auth: any, input: any, sink: any) => {
        sent.push(input);
        await (opts.send ?? (async (s: any) => {
          s.send({ type: 'thread', threadId: 'thread-1', title: null });
          s.send({ type: 'text', text: 'You have 2 hot leads.' });
          s.send({ type: 'done', awaitingConfirmation: false });
        }))(sink, input);
      },
    };
    const worker = new SlackTurnWorker(
      {
        integrationConnection: { findFirst: async () => ({ providerConfigKey: 'slack', nangoConnectionId: 'nango-1' }) },
        user: { findFirst: async () => ({ roles: [{ role: { id: 'r1', isSystem: false, permissions: ['assistant.use'] } }] }) },
      } as any,
      { proxy: async (c: any) => (calls.push({ endpoint: c.endpoint, data: c.data }), { ok: true, ts: '9.0' }) } as any,
      redis as any,
      assistant as any,
      { describe: (e: any) => ({ code: e.code ?? 'INTERNAL', message: e.message }) } as any,
      { get: (k: string) => (k === 'APP_URL' ? APP : undefined) } as any,
    );
    const job = { name: 'message', data: { orgId: ORG, connectionId: 'conn-1', teamId: TEAM, userId: 'user-1', slackUserId: 'U1', channel: 'D1', text: 'hot leads?', messageTs: '3.0' } } as any;
    return { worker, calls, redis, sent, job };
  };

  it('answers in the DM: "Working on it" first, then the answer, and keeps the chat for next time', async () => {
    const { worker, calls, redis, sent, job } = setup();
    await worker.process(job);
    // "is thinking" on the person's message, the answer in its thread, then the status cleared.
    expect(calls.map((c) => c.endpoint)).toEqual(['/assistant.threads.setStatus', '/chat.postMessage', '/assistant.threads.setStatus']);
    expect(calls[0].data).toMatchObject({ channel_id: 'D1', thread_ts: '3.0', status: 'is thinking…' });
    expect(calls[1].data).toMatchObject({ channel: 'D1', thread_ts: '3.0', text: 'You have 2 hot leads.' });
    expect(calls[2].data).toMatchObject({ status: '' });
    expect(sent[0]).toMatchObject({ text: 'hot leads?', screen: expect.stringContaining('Slack') });
    expect(redis.store.get(`slack-chat:${TEAM}:U1`)).toBe('thread-1');

    await worker.process(job);
    expect(sent[1].threadId).toBe('thread-1');
  });

  it('starts a new chat when the remembered one was deleted in the app', async () => {
    let first = true;
    const { worker, redis, sent, job } = setup({
      send: async (s, input) => {
        if (first && input.threadId) {
          first = false;
          throw new AppError('NOT_FOUND', 'No such chat.');
        }
        s.send({ type: 'thread', threadId: 'thread-2', title: null });
        s.send({ type: 'text', text: 'Hi' });
      },
    });
    await redis.client.set(`slack-chat:${TEAM}:U1`, 'gone');
    await worker.process(job);
    expect(sent.map((i) => i.threadId)).toEqual(['gone', undefined]);
    expect(redis.store.get(`slack-chat:${TEAM}:U1`)).toBe('thread-2');
  });

  it('answers a channel mention in its thread and says whose question it was', async () => {
    const { worker, calls, redis, job } = setup();
    await worker.process({ ...job, data: { ...job.data, channel: 'C1', place: 'channel', threadTs: '7.0', messageTs: '7.5' } });
    const reply = calls.find((c) => c.endpoint === '/chat.postMessage')!;
    expect(reply.data).toMatchObject({ channel: 'C1', thread_ts: '7.0' });
    expect(JSON.stringify(reply.data.blocks)).toContain('Asked by <@U1>');
    expect(redis.store.get(`slack-chat:${TEAM}:C1:7.0:U1`)).toBe('thread-1');
  });

  it('tells a member whose role has no assistant why, and runs nothing', async () => {
    const { worker, calls, sent, job } = setup({ allowed: false });
    await worker.process(job);
    expect(sent).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(calls[0].data.text).toContain('doesn’t include the assistant');
  });
});
