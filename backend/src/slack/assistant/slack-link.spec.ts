/**
 * Linking Slack accounts to RealtyVA users, end to end inside the backend: the bot's DM link, Sign in
 * with Slack (start → Slack's callback → result → confirm), the assistant finding the linked user for
 * a DM, unlinking and Slack's user_change. The database, Redis, Nango and Slack's token endpoint are
 * in-memory stand-ins; Slack itself is NOT called here (see the manual test guide for the live run).
 */
import { Prisma } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { SlackAssistantService } from './slack-assistant.service';
import { SlackSignInCallbackController } from './slack-link.controller';
import { SlackLinkService } from './slack-link.service';
import { readIdToken, SLACK_OIDC_TOKEN_URL, SlackSignInError } from './slack-sign-in';
import { SlackSignInService } from './slack-sign-in.service';

const APP = 'https://app.example.com';
const API = 'https://api.example.com';
const CLIENT_ID = '111.222';
const ORG = '00000000-0000-4000-8000-000000000001';
const OTHER_ORG = '00000000-0000-4000-8000-000000000002';
const TEAM = 'T_ABC';
const OTHER_TEAM = 'T_ELSEWHERE';

// ─── In-memory world ───────────────────────────────────────────────────────────────────────

type Row = Record<string, any>;

/** Prisma's `where` for the shapes these services use: equality, in, not, NOT, OR and a nested relation. */
function matches(row: Row, where: Row | undefined, rel: (row: Row, key: string) => Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return (cond as Row[]).some((w) => matches(row, w, rel));
    if (key === 'NOT') return !matches(row, cond as Row, rel);
    if (key === 'user' || key === 'organization') {
      const related = rel(row, key);
      return Boolean(related) && matches(related!, cond as Row, rel);
    }
    const value = row[key];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('in' in cond) return (cond.in as unknown[]).includes(value);
      if ('not' in cond) return value !== cond.not;
      if ('equals' in cond) return value === cond.equals;
    }
    return value === cond;
  });
}

function world() {
  const store = new Map<string, string>();
  const redis = {
    store,
    client: {
      get: async (k: string) => store.get(k) ?? null,
      set: async (k: string, v: string, ...rest: unknown[]) => {
        if (rest.includes('NX') && store.has(k)) return null;
        store.set(k, v);
        return 'OK';
      },
      getdel: async (k: string) => {
        const v = store.get(k) ?? null;
        store.delete(k);
        return v;
      },
      del: async (...keys: string[]) => keys.reduce((n, k) => n + (store.delete(k) ? 1 : 0), 0),
    },
  };

  const users: Row[] = [];
  const connections: Row[] = [
    {
      id: 'conn-1',
      orgId: ORG,
      provider: 'slack',
      status: 'connected',
      externalAccountId: TEAM,
      accountName: 'Abc Realty',
      providerConfigKey: 'slack',
      nangoConnectionId: 'nango-1',
      metadata: { teamUrl: 'https://abc.slack.com/', botUserId: 'UBOT' },
      createdAt: new Date('2026-12-01'),
    },
  ];
  let links: Row[] = [];
  let nextId = 1;
  const rel = (row: Row, key: string) => (key === 'user' ? users.find((u) => u.id === row.userId) : undefined);
  const pick = (row: Row, select?: Row) => {
    if (!select) return { ...row };
    const out: Row = {};
    for (const [k, v] of Object.entries(select)) {
      if (k === 'user' && v && typeof v === 'object') out.user = pick(rel(row, 'user')!, (v as Row).select);
      else out[k] = row[k];
    }
    return out;
  };
  const unique = (data: Row, except?: Row) => {
    const clash = links.find(
      (l) => l !== except && ((l.teamId === data.teamId && l.slackUserId === data.slackUserId) || (l.userId === data.userId && l.teamId === data.teamId)),
    );
    if (clash) throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' });
  };
  const byKey = (where: Row) => links.find((l) => l.teamId === where.teamId_slackUserId.teamId && l.slackUserId === where.teamId_slackUserId.slackUserId);

  const slackUserLink = {
    findFirst: async ({ where, select }: Row) => {
      const row = links.find((l) => matches(l, where, rel));
      return row ? pick(row, select) : null;
    },
    findMany: async ({ where, select }: Row = {}) => links.filter((l) => matches(l, where, rel)).map((l) => pick(l, select)),
    findUnique: async ({ where, select }: Row) => {
      const row = byKey(where);
      return row ? pick(row, select) : null;
    },
    create: async ({ data }: Row) => {
      const row = { id: `link-${nextId++}`, method: 'email_match', slackEmail: null, slackName: null, createdAt: new Date(), ...data };
      unique(row);
      links.push(row);
      return row;
    },
    update: async ({ where, data }: Row) => {
      const row = byKey(where)!;
      Object.assign(row, data);
      return row;
    },
    updateMany: async ({ where, data }: Row) => {
      const rows = links.filter((l) => matches(l, where, rel));
      rows.forEach((r) => Object.assign(r, data));
      return { count: rows.length };
    },
    deleteMany: async ({ where }: Row) => {
      const before = links.length;
      links = links.filter((l) => !matches(l, where, rel));
      return { count: before - links.length };
    },
  };
  const prisma: Row = {
    user: { findFirst: async ({ where, select }: Row) => pick(users.find((u) => matches(u, where, rel)) ?? (null as any), select) },
    integrationConnection: {
      findFirst: async ({ where, select }: Row) => {
        const row = connections.filter((c) => matches(c, where, rel)).sort((a, b) => b.createdAt - a.createdAt)[0];
        return row ? pick(row, select) : null;
      },
    },
    slackUserLink,
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prisma),
  };
  // A user lookup that found nobody: `pick` of null.
  prisma.user.findFirst = async ({ where, select }: Row) => {
    const row = users.find((u) => matches(u, where, rel));
    return row ? pick(row, select) : null;
  };

  /** Members of the Slack workspace, as users.info answers through the office's bot. */
  const slackMembers = new Map<string, { email: string | null; name: string; deleted?: boolean; teamId?: string }>();
  const nango = {
    proxy: async (config: { endpoint: string; params?: { user?: string } }) => {
      if (config.endpoint !== '/users.info') return { ok: true };
      const m = slackMembers.get(String(config.params?.user));
      return m ? { ok: true, user: { id: config.params?.user, deleted: m.deleted ?? false, profile: { email: m.email ?? undefined, real_name: m.name } } } : { ok: false, error: 'user_not_found' };
    },
  };

  const posts: Row[] = [];
  const audits: Row[] = [];
  const env: Record<string, string> = { APP_URL: `${APP}/`, PUBLIC_API_URL: API, SLACK_CLIENT_ID: CLIENT_ID, SLACK_CLIENT_SECRET: 'shh' };
  const config = { get: (k: string) => env[k] };
  const links$ = new SlackLinkService(
    prisma as any,
    redis as any,
    nango as any,
    { enqueue: async (job: Row) => (posts.push(job), 'job') } as any,
    { quietly: (entry: Row) => void audits.push(entry) } as any,
    config as any,
  );
  const signIn = new SlackSignInService(prisma as any, redis as any, links$, config as any);

  /** Slack's token endpoint: a code it handed out, traded once for an id_token. */
  const codes = new Map<string, Row>();
  const fetched: string[] = [];
  signIn.fetchImpl = (async (url: string, init: { body?: URLSearchParams }) => {
    fetched.push(url);
    if (url !== SLACK_OIDC_TOKEN_URL) return { json: async () => ({ ok: true }) };
    const code = init.body?.get('code') ?? '';
    const claims = codes.get(code);
    codes.delete(code);
    if (!claims || init.body?.get('client_secret') !== 'shh') return { json: async () => ({ ok: false, error: 'invalid_code' }) };
    return { json: async () => ({ ok: true, access_token: 'xoxp-test', id_token: idToken(claims) }) };
  }) as any;

  const addUser = (id: string, email: string, firstName: string, orgId = ORG) => {
    users.push({ id, orgId, email, firstName, lastName: 'Test', status: 'active' });
    return { userId: id, organizationId: orgId, sessionId: 's', roleIds: [], permissions: [] } satisfies AuthContext;
  };

  /**
   * The person signs in to Slack in the browser as `slackUserId`: start, Slack's consent, and the
   * callback. Returns the app address the browser lands on.
   */
  const signInWithSlack = async (auth: AuthContext, slackUserId: string, opts: { linkToken?: string; team?: string; deny?: boolean; emailVerified?: boolean; nonce?: string } = {}) => {
    const { url } = await signIn.start(auth, opts.linkToken);
    const authorize = new URL(url);
    const state = authorize.searchParams.get('state')!;
    if (opts.deny) return new URL((await signIn.callback({ state, error: 'access_denied' }))!);
    const m = slackMembers.get(slackUserId)!;
    const code = `code-${codes.size}-${slackUserId}`;
    codes.set(code, {
      iss: 'https://slack.com',
      aud: CLIENT_ID,
      sub: slackUserId,
      exp: Math.floor(Date.now() / 1000) + 300,
      nonce: opts.nonce ?? authorize.searchParams.get('nonce'),
      'https://slack.com/user_id': slackUserId,
      'https://slack.com/team_id': opts.team ?? m.teamId ?? TEAM,
      email: m.email,
      email_verified: opts.emailVerified ?? true,
      name: m.name,
    });
    return new URL((await signIn.callback({ code, state }))!);
  };

  /** The bot's link from a DM to `slackUserId`, as its token. */
  const dmLink = async (slackUserId: string, orgId = ORG) =>
    new URL((await links$.offer({ orgId, connectionId: 'conn-1', teamId: TEAM, slackUserId }))!).searchParams.get('token')!;

  return { redis, users, connections, get links() { return links; }, slackMembers, posts, audits, env, links$, signIn, codes, fetched, addUser, signInWithSlack, dmLink, prisma };
}

function idToken(claims: Row): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64(claims)}.signature`;
}

const resultOf = (landed: URL) => {
  expect(landed.origin + landed.pathname).toBe(`${APP}/slack/connect`);
  return landed.searchParams.get('result')!;
};

// ─── Scenarios from the brief ──────────────────────────────────────────────────────────────

describe('Scenario A: same email', () => {
  it('Sign in with Slack: links at once, the assistant finds the user by Slack id, and welcomes them in the DM', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'Sunny@abc.com', name: 'Sunny P' });

    const landed = await w.signInWithSlack(sunny, 'U_SUNNY');
    const id = resultOf(landed);
    expect(await w.signIn.result(sunny, id)).toMatchObject({ sameEmail: true, linked: false, linkedToOther: false, slack: { email: 'sunny@abc.com' }, realtyvaEmail: 'sunny@abc.com' });
    expect(await w.signIn.confirm(sunny, id, false)).toEqual({ workspace: 'Abc Realty' });

    expect(await w.links$.userFor(ORG, TEAM, 'U_SUNNY')).toBe('u-sunny');
    expect(w.links).toEqual([expect.objectContaining({ userId: 'u-sunny', slackUserId: 'U_SUNNY', method: 'slack_sign_in', slackEmail: 'sunny@abc.com', orgId: ORG, teamId: TEAM })]);
    expect(w.posts[0]).toMatchObject({ kind: 'linked', to: { channel: 'U_SUNNY' } });
    expect(w.audits[0]).toMatchObject({ action: 'slack.user_linked', actorId: 'u-sunny', payload: { method: 'slack_sign_in', emailMatched: true } });
    // The sign-in's user token is thrown away at once.
    expect(w.fetched).toContain('https://slack.com/api/auth.revoke');
  });

  it('the bot’s DM link: one click, used once', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny P' });
    const token = await w.dmLink('U_SUNNY');

    expect(await w.links$.preview(sunny, token)).toMatchObject({ sameEmail: true, linked: false, linkedToOther: false, signIn: true });
    expect(await w.links$.confirm(sunny, token)).toEqual({ workspace: 'Abc Realty' });
    expect(w.links).toEqual([expect.objectContaining({ userId: 'u-sunny', slackUserId: 'U_SUNNY', method: 'email_match' })]);
    await expect(w.links$.confirm(sunny, token)).rejects.toMatchObject({ code: 'SLACK_LINK_EXPIRED' });
  });
});

describe('Scenario B: different email', () => {
  it('Sign in with Slack: shows both emails, links only after an explicit yes', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul S' });

    const id = resultOf(await w.signInWithSlack(rahul, 'U_RAHUL'));
    expect(await w.signIn.result(rahul, id)).toMatchObject({ sameEmail: false, slack: { email: 'rahul@gmail.com', name: 'Rahul S' }, realtyvaEmail: 'rahul@abc.com' });
    await expect(w.signIn.confirm(rahul, id, false)).rejects.toMatchObject({ code: 'SLACK_CONFIRM_REQUIRED' });
    expect(w.links).toHaveLength(0);

    await w.signIn.confirm(rahul, id, true);
    expect(await w.links$.userFor(ORG, TEAM, 'U_RAHUL')).toBe('u-rahul');
    expect(w.audits.at(-1)).toMatchObject({ payload: { method: 'slack_sign_in', emailMatched: false } });
  });

  it('the bot’s DM link: one click is refused, then Sign in with Slack as that same Slack member links it and uses up the DM link', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul S' });
    const token = await w.dmLink('U_RAHUL');

    expect(await w.links$.preview(rahul, token)).toMatchObject({ sameEmail: false, slack: { email: 'rahul@gmail.com' }, realtyvaEmail: 'rahul@abc.com' });
    await expect(w.links$.confirm(rahul, token)).rejects.toMatchObject({ code: 'SLACK_EMAIL_DIFFERENT' });
    expect(w.links).toHaveLength(0);

    const id = resultOf(await w.signInWithSlack(rahul, 'U_RAHUL', { linkToken: token }));
    await w.signIn.confirm(rahul, id, true);
    expect(await w.links$.userFor(ORG, TEAM, 'U_RAHUL')).toBe('u-rahul');
    await expect(w.links$.preview(rahul, token)).rejects.toMatchObject({ code: 'SLACK_LINK_EXPIRED' });
  });

  it('a Slack email Slack has not verified is never treated as the same email', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny P' });
    const id = resultOf(await w.signInWithSlack(sunny, 'U_SUNNY', { emailVerified: false }));
    expect(await w.signIn.result(sunny, id)).toMatchObject({ sameEmail: false });
    await expect(w.signIn.confirm(sunny, id, false)).rejects.toMatchObject({ code: 'SLACK_CONFIRM_REQUIRED' });
  });

  it('a Slack account that shares no email at all can still be linked after the yes', async () => {
    const w = world();
    const amit = w.addUser('u-amit', 'amit@company.com', 'Amit');
    w.slackMembers.set('U_AMIT', { email: null, name: 'Amit K' });
    const id = resultOf(await w.signInWithSlack(amit, 'U_AMIT'));
    expect(await w.signIn.result(amit, id)).toMatchObject({ sameEmail: false, slack: { email: null } });
    await w.signIn.confirm(amit, id, true);
    expect(await w.links$.userFor(ORG, TEAM, 'U_AMIT')).toBe('u-amit');
  });
});

describe('Scenario C: wrong Slack workspace', () => {
  it('refuses a sign-in from another workspace and links nothing', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@abc.com', name: 'Rahul S', teamId: OTHER_TEAM });
    const landed = await w.signInWithSlack(rahul, 'U_RAHUL');
    expect(landed.searchParams.get('error')).toBe('wrong_workspace');
    expect(landed.searchParams.get('result')).toBeNull();
    expect(w.links).toHaveLength(0);
  });

  it('refuses the bot’s link opened while signed in to another office', async () => {
    const w = world();
    const outsider = w.addUser('u-out', 'out@other.com', 'Out', OTHER_ORG);
    w.slackMembers.set('U_RAHUL', { email: 'out@other.com', name: 'Rahul S' });
    const token = await w.dmLink('U_RAHUL');
    await expect(w.links$.confirm(outsider, token)).rejects.toMatchObject({ code: 'SLACK_LINK_OTHER_OFFICE' });
    await expect(w.signIn.start(outsider, token)).rejects.toMatchObject({ code: 'SLACK_LINK_OTHER_OFFICE' });
    expect(w.links).toHaveLength(0);
  });
});

describe('Scenario D: a Slack account already linked to someone else', () => {
  it('is refused on both paths, and the first link stays exactly as it was', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    const mallory = w.addUser('u-mallory', 'sunny@abc.com.evil', 'Mallory');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny P' });
    await w.signIn.confirm(sunny, resultOf(await w.signInWithSlack(sunny, 'U_SUNNY')), false);
    const before = JSON.stringify(w.links);

    // Mallory signs in with Slack as U_SUNNY (say, on a shared computer): Slack vouches, RealtyVA still refuses.
    const id = resultOf(await w.signInWithSlack(mallory, 'U_SUNNY'));
    expect(await w.signIn.result(mallory, id)).toMatchObject({ linkedToOther: true });
    await expect(w.signIn.confirm(mallory, id, true)).rejects.toMatchObject({ code: 'SLACK_ACCOUNT_LINKED_ELSEWHERE' });

    const token = await w.dmLink('U_SUNNY');
    expect(await w.links$.preview(mallory, token)).toMatchObject({ linkedToOther: true });
    await expect(w.links$.confirm(mallory, token)).rejects.toMatchObject({ code: 'SLACK_EMAIL_DIFFERENT' });

    expect(JSON.stringify(w.links)).toBe(before);
    expect(await w.links$.userFor(ORG, TEAM, 'U_SUNNY')).toBe('u-sunny');
  });

  it('two people finishing at the same moment: the database lets exactly one link win', async () => {
    const w = world();
    const a = w.addUser('u-a', 'a@abc.com', 'A');
    const b = w.addUser('u-b', 'b@abc.com', 'B');
    w.slackMembers.set('U_X', { email: 'x@gmail.com', name: 'X' });
    const idA = resultOf(await w.signInWithSlack(a, 'U_X'));
    const idB = resultOf(await w.signInWithSlack(b, 'U_X'));
    const results = await Promise.allSettled([w.signIn.confirm(a, idA, true), w.signIn.confirm(b, idB, true)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: 'SLACK_ACCOUNT_LINKED_ELSEWHERE' } });
    expect(w.links).toHaveLength(1);
  });
});

describe('Scenario E + F: the assistant in a DM, for several members of one workspace', () => {
  it('each member links independently and each DM runs as that member; an unlinked member only gets the link offer', async () => {
    const w = world();
    const people = [
      { auth: w.addUser('u-sunny', 'sunny@abc.com', 'Sunny'), slack: 'U_SUNNY', email: 'sunny@gmail.com' },
      { auth: w.addUser('u-rahul', 'rahul@abc.com', 'Rahul'), slack: 'U_RAHUL', email: 'rahul@abc.com' },
      { auth: w.addUser('u-amit', 'amit@abc.com', 'Amit'), slack: 'U_AMIT', email: 'amit@outlook.com' },
    ];
    for (const p of people) {
      w.slackMembers.set(p.slack, { email: p.email, name: p.slack });
      const id = resultOf(await w.signInWithSlack(p.auth, p.slack));
      // A different email needs the explicit yes; the same email links without one.
      await w.signIn.confirm(p.auth, id, !p.email.endsWith('@abc.com'));
    }
    expect(w.links.map((l) => [l.slackUserId, l.userId, l.teamId])).toEqual([
      ['U_SUNNY', 'u-sunny', TEAM],
      ['U_RAHUL', 'u-rahul', TEAM],
      ['U_AMIT', 'u-amit', TEAM],
    ]);

    const turns: Row[] = [];
    const offers: Row[] = [];
    const assistant = new SlackAssistantService(
      { add: async (_name: string, data: Row) => void turns.push(data) } as any,
      w.links$,
      { enqueue: async (job: Row) => void offers.push(job) } as any,
      w.redis as any,
      { assistantAction: { findFirst: async () => null } } as any,
    );
    const row = { id: 'conn-1', orgId: ORG, metadata: { botUserId: 'UBOT' } } as any;
    for (const [i, p] of people.entries()) await assistant.onDirectMessage(row, TEAM, { user: p.slack, channel: `D${i}`, text: 'my hot leads', ts: `${i}.0` });
    expect(turns.map((t) => [t.slackUserId, t.userId, t.orgId])).toEqual([
      ['U_SUNNY', 'u-sunny', ORG],
      ['U_RAHUL', 'u-rahul', ORG],
      ['U_AMIT', 'u-amit', ORG],
    ]);

    // Scenario E: someone in the workspace who never linked.
    await assistant.onDirectMessage(row, TEAM, { user: 'U_STRANGER', channel: 'D9', text: 'show me every lead', ts: '9.0' });
    expect(turns).toHaveLength(3);
    expect(offers).toEqual([expect.objectContaining({ kind: 'link_offer', to: { channel: 'D9' }, text: expect.stringContaining('link your RealtyVA account') })]);

    // A Slack member of another workspace with the same id finds nobody in this office.
    expect(await w.links$.userFor(ORG, OTHER_TEAM, 'U_SUNNY')).toBeNull();
  });
});

// ─── Security and edge cases ─────────────────────────────────────────────────────────────

describe('Sign in with Slack: binding and one-time use', () => {
  it('a sign-in started by one user cannot be read or confirmed from another account', async () => {
    const w = world();
    const attacker = w.addUser('u-attacker', 'attacker@abc.com', 'Eve');
    const victim = w.addUser('u-victim', 'victim@abc.com', 'Vic');
    w.slackMembers.set('U_VICTIM', { email: 'victim@abc.com', name: 'Vic' });
    // Eve starts a sign-in and gets the victim to finish Slack's consent: the result is bound to Eve.
    const id = resultOf(await w.signInWithSlack(attacker, 'U_VICTIM'));
    await expect(w.signIn.result(victim, id)).rejects.toMatchObject({ code: 'SLACK_LINK_NOT_YOURS' });
    await expect(w.signIn.confirm(victim, id, true)).rejects.toMatchObject({ code: 'SLACK_LINK_NOT_YOURS' });
    // …and Eve gets a confirmation screen naming the victim's Slack account and email, and the user's explicit yes is required.
    expect(await w.signIn.result(attacker, id)).toMatchObject({ sameEmail: false, slack: { email: 'victim@abc.com' } });
    expect(w.links).toHaveLength(0);
  });

  it('from the bot’s link, signing in to Slack as a different member than the one the link was for is refused', async () => {
    const w = world();
    const admin = w.addUser('u-admin', 'admin@abc.com', 'Admin');
    w.slackMembers.set('U_ATTACKER', { email: 'eve@gmail.com', name: 'Eve' });
    w.slackMembers.set('U_ADMIN', { email: 'admin@gmail.com', name: 'Admin' });
    // Eve forwards her own DM link to the admin; the admin signs in to Slack as themselves.
    const token = await w.dmLink('U_ATTACKER');
    const landed = await w.signInWithSlack(admin, 'U_ADMIN', { linkToken: token });
    expect(landed.searchParams.get('error')).toBe('other_account');
    expect(w.links).toHaveLength(0);
  });

  it('the state, the result and the bot’s link each work once; a replayed callback finds nothing', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@gmail.com', name: 'Sunny' });
    const { url } = await w.signIn.start(sunny);
    const state = new URL(url).searchParams.get('state')!;
    expect(new URL((await w.signIn.callback({ state, error: 'access_denied' }))!).searchParams.get('error')).toBe('canceled');
    expect(new URL((await w.signIn.callback({ state, code: 'whatever' }))!).searchParams.get('error')).toBe('expired');
    expect(new URL((await w.signIn.callback({ code: 'x' }))!).searchParams.get('error')).toBe('expired');

    const id = resultOf(await w.signInWithSlack(sunny, 'U_SUNNY'));
    await w.signIn.confirm(sunny, id, true);
    await expect(w.signIn.confirm(sunny, id, true)).rejects.toMatchObject({ code: 'SLACK_LINK_EXPIRED' });
    await expect(w.signIn.result(sunny, id)).rejects.toMatchObject({ code: 'SLACK_LINK_EXPIRED' });
  });

  it('an id_token with the wrong nonce, or a code Slack refuses, links nothing', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny' });
    expect((await w.signInWithSlack(sunny, 'U_SUNNY', { nonce: 'replayed' })).searchParams.get('error')).toBe('failed');
    const { url } = await w.signIn.start(sunny);
    const state = new URL(url).searchParams.get('state')!;
    expect(new URL((await w.signIn.callback({ state, code: 'never-issued' }))!).searchParams.get('error')).toBe('failed');
    expect(w.links).toHaveLength(0);
  });

  it('every link expires with the 30-minute window', async () => {
    const w = world();
    const ttls: unknown[] = [];
    const set = w.redis.client.set;
    w.redis.client.set = async (k: string, v: string, ...rest: unknown[]) => (ttls.push([k.split(':')[0], ...rest]), set(k, v, ...rest));
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny' });
    await w.dmLink('U_SUNNY');
    await w.signInWithSlack(sunny, 'U_SUNNY');
    expect(ttls).toEqual([
      ['slack-link', 'EX', 1800],
      ['slack-sign-in', 'EX', 1800],
      ['slack-verified', 'EX', 1800],
    ]);
  });

  it('is refused cleanly when the server has no Slack app or public https address', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    const off = new SlackSignInService(w.prisma as any, w.redis as any, w.links$, { get: (k: string) => (k === 'PUBLIC_API_URL' ? 'http://localhost:4000' : w.env[k]) } as any);
    await expect(off.start(sunny)).rejects.toMatchObject({ code: 'SLACK_SIGN_IN_UNAVAILABLE' });
    expect(await off.callback({ state: 's', code: 'c' })).toBeNull();
  });

  it('cannot start without a connected workspace', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.connections[0].status = 'disconnected';
    await expect(w.signIn.start(sunny)).rejects.toMatchObject({ code: 'SLACK_NOT_CONNECTED' });
  });
});

describe('Membership, deactivation and the workspace going away', () => {
  it('a deactivated RealtyVA user cannot link, and their existing link stops answering', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@abc.com', name: 'Rahul' });
    const id = resultOf(await w.signInWithSlack(rahul, 'U_RAHUL'));
    await w.signIn.confirm(rahul, id, false);
    w.users[0].status = 'inactive';
    expect(await w.links$.userFor(ORG, TEAM, 'U_RAHUL')).toBeNull();
    await expect(w.signIn.start(rahul)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });

  it('a member moved to another office is not found through the old link', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@abc.com', name: 'Rahul' });
    await w.signIn.confirm(rahul, resultOf(await w.signInWithSlack(rahul, 'U_RAHUL')), false);
    w.users[0].orgId = OTHER_ORG;
    expect(await w.links$.userFor(ORG, TEAM, 'U_RAHUL')).toBeNull();
  });

  it('a confirmation after Slack was disconnected links nothing', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul' });
    const id = resultOf(await w.signInWithSlack(rahul, 'U_RAHUL'));
    w.connections[0].status = 'disconnected';
    await expect(w.signIn.confirm(rahul, id, true)).rejects.toMatchObject({ code: 'SLACK_NOT_CONNECTED' });
    expect(w.links).toHaveLength(0);
  });

  it('Slack’s user_change: a new email only updates what is shown; a deactivated member is unlinked', async () => {
    const w = world();
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul' });
    await w.signIn.confirm(rahul, resultOf(await w.signInWithSlack(rahul, 'U_RAHUL')), true);

    await w.links$.onSlackUserChanged(TEAM, { id: 'U_RAHUL', profile: { email: 'Rahul.S@Outlook.com', real_name: 'Rahul Sharma' } });
    expect(w.links[0]).toMatchObject({ slackUserId: 'U_RAHUL', userId: 'u-rahul', slackEmail: 'rahul.s@outlook.com', slackName: 'Rahul Sharma' });
    expect(await w.links$.userFor(ORG, TEAM, 'U_RAHUL')).toBe('u-rahul');

    await w.links$.onSlackUserChanged(OTHER_TEAM, { id: 'U_RAHUL', deleted: true });
    expect(w.links).toHaveLength(1);
    await w.links$.onSlackUserChanged(TEAM, { id: 'U_RAHUL', deleted: true });
    expect(w.links).toHaveLength(0);
    expect(w.audits.at(-1)).toMatchObject({ action: 'slack.user_unlinked', actorType: 'system', payload: { by: 'slack_deactivated' } });
  });
});

describe('Unlinking and relinking', () => {
  it('a member unlinks themselves; the Slack account can then be linked again, starting a fresh DM chat', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_SUNNY', { email: 'sunny@abc.com', name: 'Sunny' });
    await w.signIn.confirm(sunny, resultOf(await w.signInWithSlack(sunny, 'U_SUNNY')), false);
    await w.redis.client.set(`slack-chat:${TEAM}:U_SUNNY`, 'thread-1');

    expect(await w.links$.unlinkSelf(sunny)).toEqual({ unlinked: true });
    expect(await w.links$.userFor(ORG, TEAM, 'U_SUNNY')).toBeNull();
    expect(w.redis.store.has(`slack-chat:${TEAM}:U_SUNNY`)).toBe(false);
    expect(await w.links$.unlinkSelf(sunny)).toEqual({ unlinked: false });

    await w.signIn.confirm(sunny, resultOf(await w.signInWithSlack(sunny, 'U_SUNNY')), false);
    expect(await w.links$.userFor(ORG, TEAM, 'U_SUNNY')).toBe('u-sunny');
  });

  it('linking another Slack account of your own replaces your earlier one, and the page says so first', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    w.slackMembers.set('U_OLD', { email: 'sunny@abc.com', name: 'Old' });
    w.slackMembers.set('U_NEW', { email: 'sunny@gmail.com', name: 'New' });
    await w.signIn.confirm(sunny, resultOf(await w.signInWithSlack(sunny, 'U_OLD')), false);
    const id = resultOf(await w.signInWithSlack(sunny, 'U_NEW'));
    expect(await w.signIn.result(sunny, id)).toMatchObject({ replaces: { email: 'sunny@abc.com', name: 'Old' } });
    await w.signIn.confirm(sunny, id, true);
    expect(w.links.map((l) => l.slackUserId)).toEqual(['U_NEW']);
    expect(w.audits.at(-1)).toMatchObject({ payload: { replacedSlackUserIds: ['U_OLD'] } });
  });

  it('an admin sees who is linked and can unlink a member, but only in their own office', async () => {
    const w = world();
    const admin = w.addUser('u-admin', 'admin@abc.com', 'Admin');
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    const outsider = w.addUser('u-out', 'out@other.com', 'Out', OTHER_ORG);
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul S' });
    await w.signIn.confirm(rahul, resultOf(await w.signInWithSlack(rahul, 'U_RAHUL')), true);

    expect(await w.links$.members(admin)).toEqual({
      members: [expect.objectContaining({ userId: 'u-rahul', email: 'rahul@abc.com', slackEmail: 'rahul@gmail.com', sameEmail: false, method: 'slack_sign_in', active: true })],
    });
    expect(await w.links$.members(outsider)).toEqual({ members: [] });
    await expect(w.links$.unlinkMember(outsider, 'u-rahul')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(w.links).toHaveLength(1);

    expect(await w.links$.unlinkMember(admin, 'u-rahul')).toEqual({ unlinked: true });
    expect(w.links).toHaveLength(0);
    expect(w.audits.at(-1)).toMatchObject({ action: 'slack.user_unlinked', actorId: 'u-admin', entityId: 'u-rahul', payload: { by: 'admin' } });
  });

  it('status: the office workspace and the user’s own link only', async () => {
    const w = world();
    const sunny = w.addUser('u-sunny', 'sunny@abc.com', 'Sunny');
    const rahul = w.addUser('u-rahul', 'rahul@abc.com', 'Rahul');
    w.slackMembers.set('U_RAHUL', { email: 'rahul@gmail.com', name: 'Rahul S' });
    await w.signIn.confirm(rahul, resultOf(await w.signInWithSlack(rahul, 'U_RAHUL')), true);

    expect(await w.links$.status(sunny)).toMatchObject({ workspace: { name: 'Abc Realty', connected: true, teamId: TEAM, botUserId: 'UBOT' }, link: null, signIn: true });
    expect(await w.links$.status(rahul)).toMatchObject({ link: { slackUserId: 'U_RAHUL', slackEmail: 'rahul@gmail.com', method: 'slack_sign_in' } });
    w.connections.length = 0;
    expect(await w.links$.status(rahul)).toEqual({ workspace: null, link: null, signIn: true });
  });
});

describe('readIdToken', () => {
  const good = { iss: 'https://slack.com', aud: CLIENT_ID, exp: 2_000_000_000, nonce: 'n1', 'https://slack.com/team_id': TEAM, 'https://slack.com/user_id': 'U1', email: 'A@B.com', email_verified: true, name: 'A' };
  const expectOpts = { clientId: CLIENT_ID, nonce: 'n1' };

  it('reads Slack’s claims', () => {
    expect(readIdToken(idToken(good), expectOpts, 1_900_000_000_000)).toEqual({ teamId: TEAM, slackUserId: 'U1', email: 'a@b.com', emailVerified: true, name: 'A', teamName: null });
  });

  it.each([
    ['another issuer', { iss: 'https://evil.example' }],
    ['another app', { aud: '999.999' }],
    ['an old token', { exp: 1_000 }],
    ['another nonce', { nonce: 'n2' }],
    ['no team', { 'https://slack.com/team_id': undefined }],
  ])('refuses %s', (_label, over) => {
    expect(() => readIdToken(idToken({ ...good, ...over }), expectOpts, 1_900_000_000_000)).toThrow(SlackSignInError);
  });

  it('refuses something that is not a token', () => {
    expect(() => readIdToken('nope', expectOpts)).toThrow(SlackSignInError);
  });
});

describe('SlackSignInCallbackController', () => {
  const res = () => {
    const out: Row = { headers: {} };
    const r: any = {
      setHeader: (k: string, v: string) => void (out.headers[k] = v),
      redirect: (status: number, to: string) => void Object.assign(out, { status, to }),
      status: (status: number) => (Object.assign(out, { status }), r),
      type: () => r,
      send: (body: string) => void Object.assign(out, { body }),
    };
    return { r, out };
  };

  it('sends the browser back to the app, never cached, with no referrer', async () => {
    const { r, out } = res();
    await new SlackSignInCallbackController({ callback: async () => `${APP}/slack/connect?result=abc` } as any).callback({ code: 'c', state: 's' }, r);
    expect(out).toMatchObject({ status: 302, to: `${APP}/slack/connect?result=abc`, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  });

  it('answers 503 when Slack sign-in is not set up here', async () => {
    const { r, out } = res();
    await new SlackSignInCallbackController({ callback: async () => null } as any).callback({}, r);
    expect(out.status).toBe(503);
  });
});
