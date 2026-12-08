import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import type { AuthContext } from '@/auth/auth.types';
import { AppError } from '@/common/errors/app-error';
import { NangoError } from '../nango/nango.service';
import { PrimarySyncService } from './primary-sync.service';
import type { AdapterPrimary, PrimaryRow } from './primary.types';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER_ORG = '22222222-2222-4222-8222-222222222222';
const AUTH = { organizationId: ORG, userId: 'user-1' } as AuthContext;
const NOW = new Date('2026-12-08T10:00:00Z');

interface Conn {
  id: string;
  orgId: string;
  provider: string;
  status: string;
  primarySync: boolean;
  primarySince: Date | null;
  primaryTarget: unknown;
  primaryError: string | null;
  writeBackEnabled: boolean;
  accountName: string | null;
  settings: unknown;
  providerConfigKey: string;
  nangoConnectionId: string;
}

const conn = (over: Partial<Conn> = {}): Conn => ({
  id: 'conn-hub',
  orgId: ORG,
  provider: 'hubspot',
  status: 'connected',
  primarySync: false,
  primarySince: null,
  primaryTarget: null,
  primaryError: null,
  writeBackEnabled: false,
  accountName: 'HubSpot portal 1',
  settings: {},
  providerConfigKey: 'hubspot',
  nangoConnectionId: 'n-1',
  ...over,
});

const lead = (id: string) => ({
  id,
  orgId: ORG,
  firstName: 'Asha',
  lastName: id,
  email: `${id}@x.com`,
  phone: null,
  normalizedEmail: `${id}@x.com`,
  normalizedPhone: null,
  location: null,
  timeline: null,
  motivation: null,
  minBudget: null,
  maxBudget: null,
  bedrooms: null,
  customFields: {},
  dncStatus: false,
  needsReview: false,
  mergedIntoId: null,
  updatedAt: NOW,
  status: 'new',
  temperature: 'cold',
  score: new Prisma.Decimal(0),
  aiSummary: null,
  buyingIntent: null,
  financingStatus: null,
  lostReason: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  lastContactAt: null,
  callbackAt: null,
  createdAt: NOW,
  leadSource: null,
  assignedTo: null,
});

/** An app stand-in: remembers what it holds, like HubSpot would, so a second run can find it. */
function fakeApp() {
  const held = new Map<string, string>(); // lead id -> record id
  let next = 1;
  const primary: AdapterPrimary = {
    scopes: [],
    needs: null,
    requirement: 'x',
    sameRecordBy: 'email',
    batchSize: 100,
    readsByTime: false,
    options: vi.fn(async () => []),
    prepare: vi.fn(async () => ({ app: { list: 'L' }, summary: 'RealtyVA properties' })),
    objectType: () => 'hubspot-primary:contact',
    match: vi.fn(async (_ctx, _app, rows: PrimaryRow[]) => new Map(rows.filter((r) => held.has(r.leadId)).map((r) => [r.leadId, held.get(r.leadId)!]))),
    create: vi.fn(async (_ctx, _app, rows: PrimaryRow[]) =>
      rows.map((r) => {
        const id = String(next++);
        held.set(r.leadId, id);
        return { externalId: id, existing: false };
      }),
    ),
    update: vi.fn(async () => undefined),
    read: vi.fn(async () => []),
    release: vi.fn(async () => undefined),
  };
  return { primary, held };
}

/** A Prisma stand-in holding connections, leads and links in memory. Raw SQL is answered by what it asks for. */
function harness(opts: { conns: Conn[]; leads?: ReturnType<typeof lead>[]; eligible?: string[] }) {
  const conns = opts.conns;
  const leads = opts.leads ?? [];
  const records: { id: string; connectionId: string; objectType: string; externalId: string; leadId: string | null }[] = [];
  const sql: string[] = [];
  let failLink = false;

  const match = (row: Conn, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      if (k === 'status' && v && typeof v === 'object') return row.status !== (v as { not: string }).not;
      return (row as unknown as Record<string, unknown>)[k] === v;
    });

  const prisma: Record<string, unknown> = {
    integrationConnection: {
      findFirst: vi.fn(async ({ where }) => conns.find((c) => match(c, where)) ?? null),
      findUnique: vi.fn(async ({ where }) => conns.find((c) => c.id === where.id) ?? null),
      findMany: vi.fn(async ({ where }) => conns.filter((c) => match(c, where))),
      update: vi.fn(async ({ where, data }) => Object.assign(conns.find((c) => c.id === where.id)!, data)),
      updateMany: vi.fn(async ({ where, data }) => {
        const hit = conns.filter((c) => match(c, where));
        hit.forEach((c) => Object.assign(c, data));
        return { count: hit.length };
      }),
    },
    integrationRecord: {
      findMany: vi.fn(async ({ where }) => records.filter((r) => r.connectionId === where.connectionId && (where.externalId?.in ?? [r.externalId]).includes(r.externalId))),
      findFirst: vi.fn(async () => null),
      updateMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      update: vi.fn(async () => ({})),
      upsert: vi.fn(async ({ where, create }) => {
        if (failLink) throw new Error('database went away');
        const key = where.connectionId_objectType_externalId;
        if (!records.some((r) => r.connectionId === key.connectionId && r.externalId === key.externalId)) {
          records.push({ id: `rec-${records.length + 1}`, connectionId: key.connectionId, objectType: key.objectType, externalId: key.externalId, leadId: create.leadId });
        }
        return {};
      }),
    },
    lead: {
      findMany: vi.fn(async ({ where }) => leads.filter((l) => where.id.in.includes(l.id))),
      count: vi.fn(async () => leads.length),
    },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const text = strings.join('?');
      sql.push(text);
      // createStep: approved leads with no link yet.
      if (text.includes('FROM leads l') && text.includes('NOT EXISTS')) {
        return (opts.eligible ?? leads.map((l) => l.id)).filter((id) => !records.some((r) => r.leadId === id)).map((id) => ({ id }));
      }
      return [];
    }),
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (arg: unknown) => (typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]))),
  };
  // Redis sets for the ids a webhook asks to read (multi/exec, as ioredis answers it).
  const sets = new Map<string, Set<string>>();
  const redis = {
    client: {
      multi() {
        const ops: (() => unknown)[] = [];
        const chain = {
          sadd: (k: string, ...v: string[]) => {
            ops.push(() => {
              const set = sets.get(k) ?? new Set<string>();
              v.forEach((x) => set.add(x));
              sets.set(k, set);
              return v.length;
            });
            return chain;
          },
          expire: () => {
            ops.push(() => 1);
            return chain;
          },
          smembers: (k: string) => {
            ops.push(() => [...(sets.get(k) ?? [])]);
            return chain;
          },
          del: (k: string) => {
            ops.push(() => (sets.delete(k) ? 1 : 0));
            return chain;
          },
          exec: async () => ops.map((op) => [null, op()]),
        };
        return chain;
      },
    },
  };
  return { prisma, records, sql, conns, sets, redis, setFailLink: (v: boolean) => (failLink = v) };
}

function service(h: ReturnType<typeof harness>, primary: AdapterPrimary) {
  const adapters = { get: (p: string) => (p === 'hubspot' || p === 'airtable' ? { provider: p, displayName: p === 'hubspot' ? 'HubSpot' : 'Airtable', primary } : undefined) };
  const audit = { record: vi.fn(async () => undefined), quietly: vi.fn() };
  const queue = { add: vi.fn(async () => undefined) };
  const config = { get: (k: string) => (k === 'APP_URL' ? 'https://app.realtyva.ai' : true) };
  const svc = new PrimarySyncService(
    h.prisma as never,
    adapters as never,
    { configured: true, toHttp: (e: Error) => e } as never,
    { displayOf: async () => ({ name: 'HubSpot' }) } as never,
    audit as never,
    { all: () => ({ subscribe: () => ({ unsubscribe() {} }) }) } as never,
    { record: vi.fn() } as never,
    config as never,
    queue as never,
    h.redis as never,
  );
  vi.spyOn(svc, 'view').mockResolvedValue({} as never);
  return { svc, audit, queue };
}

const TARGET = { v: 1, keys: ['status'], summary: 'RealtyVA properties', app: { list: 'L' }, readAt: new Date().toISOString() };

describe('PrimarySyncService.choose', () => {
  it('refuses without the owner\'s explicit confirmation, before anything is made in the app', async () => {
    const h = harness({ conns: [conn()] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    await expect(svc.choose(AUTH, { connectionId: 'conn-hub' })).rejects.toBeInstanceOf(AppError);
    await expect(svc.choose(AUTH, { connectionId: 'conn-hub', confirm: 'yes' })).rejects.toBeInstanceOf(AppError);
    expect(primary.prepare).not.toHaveBeenCalled();
  });

  it('another organization\'s account is "not found", like a missing one', async () => {
    const h = harness({ conns: [conn({ orgId: OTHER_ORG })] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    await expect(svc.choose(AUTH, { connectionId: 'conn-hub', confirm: true })).rejects.toBeInstanceOf(NotFoundException);
    expect(primary.prepare).not.toHaveBeenCalled();
  });

  it('switching unsets the old primary in the same transaction, clears per-source two-way and audits from/to', async () => {
    const old = conn({ id: 'conn-air', provider: 'airtable', primarySync: true, writeBackEnabled: true, accountName: 'me@acme.com' });
    const h = harness({ conns: [old, conn()] });
    const { primary } = fakeApp();
    const { svc, audit, queue } = service(h, primary);
    await svc.choose(AUTH, { connectionId: 'conn-hub', confirm: true, keys: ['status'] });

    expect(h.conns.find((c) => c.id === 'conn-air')!.primarySync).toBe(false);
    expect(h.conns.find((c) => c.id === 'conn-hub')!.primarySync).toBe(true);
    expect(h.conns.every((c) => !c.writeBackEnabled)).toBe(true);
    const entry = (audit.record.mock.calls[0] as unknown[])[0] as { action: string; payload: { from?: { connectionId: string } } };
    expect(entry.action).toBe('primary_sync.switched');
    expect(entry.payload.from?.connectionId).toBe('conn-air');
    expect(queue.add).toHaveBeenCalledWith('primary', { connectionId: 'conn-hub' }, expect.objectContaining({ jobId: 'integration-primary-conn-hub' }));
  });

  it('two owners racing: the database\'s one-primary index wins, the loser gets a clear conflict', async () => {
    const h = harness({ conns: [conn()] });
    (h.prisma.$transaction as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' }),
    );
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    await expect(svc.choose(AUTH, { connectionId: 'conn-hub', confirm: true })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('PrimarySyncService.run', () => {
  it('only approved, unmerged leads are ever selected for a copy', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    await svc.run('conn-hub');
    const select = h.sql.find((q) => q.includes('FROM leads l') && q.includes('NOT EXISTS'))!;
    expect(select).toContain('l.needs_review = false');
    expect(select).toContain('l.merged_into_id IS NULL');
    expect(select).toContain('l.organization_id = ');
  });

  it('copies new leads and links each one', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a'), lead('b')] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    const totals = await svc.run('conn-hub');
    expect(totals.created).toBe(2);
    expect(primary.create).toHaveBeenCalledTimes(1);
    expect(h.records.map((r) => r.leadId).sort()).toEqual(['a', 'b']);
  });

  it('a crash between create and link does not make a second copy: the next run finds it', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a')] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    h.setFailLink(true);
    await expect(svc.run('conn-hub')).rejects.toThrow('database went away'); // retried by the queue, not paused
    expect(h.conns[0].primaryError).toBeNull();
    h.setFailLink(false);
    await svc.run('conn-hub');
    expect(primary.create).toHaveBeenCalledTimes(1);
    expect(primary.update).toHaveBeenCalledTimes(1); // attached to the copy made the first time
    expect(h.records).toHaveLength(1);
  });

  it('two leads with one email never share one record: the second is held with a reason', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a'), lead('b')] });
    const { primary } = fakeApp();
    (primary.match as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Map([['a', '900'], ['b', '900']]));
    const { svc } = service(h, primary);
    const totals = await svc.run('conn-hub');
    expect(totals.created).toBe(1);
    expect(totals.failed).toBe(1);
    const linked = h.records.filter((r) => r.externalId === '900');
    expect(linked).toHaveLength(1);
    expect(linked[0].leadId).toBe('a');
  });

  it('after a switch, a job already queued for the old app writes nothing', async () => {
    const h = harness({ conns: [conn({ primarySync: false, primaryTarget: TARGET })], leads: [lead('a')] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    await svc.run('conn-hub');
    expect(primary.match).not.toHaveBeenCalled();
    expect(primary.create).not.toHaveBeenCalled();
    expect(primary.update).not.toHaveBeenCalled();
  });

  it('switched away mid-run: the next step does not write', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a')] });
    const { primary } = fakeApp();
    const { svc } = service(h, primary);
    const findUnique = h.prisma.integrationConnection as { findUnique: ReturnType<typeof vi.fn> };
    // The job loads the row, then the owner switches before the first step.
    findUnique.findUnique.mockResolvedValueOnce(h.conns[0]).mockResolvedValueOnce({ ...h.conns[0], primarySync: false });
    await svc.run('conn-hub');
    expect(primary.create).not.toHaveBeenCalled();
  });

  it('no write access pauses copying with the reason on the card', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a')] });
    const { primary } = fakeApp();
    (primary.create as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new NangoError('REJECTED', 'forbidden', 403));
    const { svc, audit } = service(h, primary);
    await svc.run('conn-hub');
    expect(h.conns[0].primaryError).toMatch(/did not allow RealtyVA to save/);
    expect(audit.quietly).toHaveBeenCalledWith(expect.objectContaining({ action: 'primary_sync.paused' }));
  });

  it('a webhook\'s ids are read on the next run, whatever the timer says, and only records RealtyVA copied', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [] });
    h.records.push({ id: 'rec-1', connectionId: 'conn-hub', objectType: 'hubspot-primary:contact', externalId: '101', leadId: 'lead-a' });
    const { primary } = fakeApp();
    const { svc, queue } = service(h, primary);
    await svc.readSoon('conn-hub', ['101', '999', '101', '']);
    expect(queue.add).toHaveBeenCalledWith(expect.anything(), { connectionId: 'conn-hub' }, expect.objectContaining({ jobId: 'integration-primary-conn-hub', delay: 5_000 }));
    expect([...h.sets.values()][0]).toEqual(new Set(['101', '999']));

    await svc.run('conn-hub');
    // TARGET was read just now, so only the webhook's record is read: by id, unfiltered by time.
    expect(primary.read).toHaveBeenCalledTimes(1);
    expect(primary.read).toHaveBeenCalledWith(expect.anything(), TARGET.app, { since: null, externalIds: ['101'] });
    expect(h.sets.size).toBe(0);
  });

  it('a failed webhook read puts the ids back for the next run', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [] });
    h.records.push({ id: 'rec-1', connectionId: 'conn-hub', objectType: 'hubspot-primary:contact', externalId: '101', leadId: 'lead-a' });
    const { primary } = fakeApp();
    (primary.read as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new NangoError('UNAVAILABLE', 'down', 503));
    const { svc } = service(h, primary);
    await svc.readSoon('conn-hub', ['101']);
    await expect(svc.run('conn-hub')).rejects.toMatchObject({ kind: 'UNAVAILABLE' });
    expect([...h.sets.values()][0]).toEqual(new Set(['101']));
  });

  it('a rate limit goes back to the queue (delayed), never pauses', async () => {
    const h = harness({ conns: [conn({ primarySync: true, primaryTarget: TARGET })], leads: [lead('a')] });
    const { primary } = fakeApp();
    (primary.create as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new NangoError('RATE_LIMITED', 'slow down', 429, 10));
    const { svc } = service(h, primary);
    await expect(svc.run('conn-hub')).rejects.toMatchObject({ kind: 'RATE_LIMITED' });
    expect(h.conns[0].primaryError).toBeNull();
  });
});
