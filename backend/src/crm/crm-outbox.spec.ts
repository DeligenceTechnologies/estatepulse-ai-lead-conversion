import { describe, expect, it, vi } from 'vitest';
import { AirtableApiError } from '@/airtable/types';
import { CrmOutboxRunner, MAX_ATTEMPTS, verdictOf } from './crm-outbox.runner';
import { CrmApiError } from './types';

const T0 = new Date('2026-11-30T10:00:00Z');

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'ob-1',
    orgId: 'org-1',
    leadSourceId: 'src-1',
    externalId: 'recA',
    kind: 'set_fields',
    payload: { fields: { Name: 'Maria' } },
    idempotencyKey: 'act-1',
    attempts: 0,
    createdAt: T0,
    ...over,
  };
}

function setup(opts: { claimed?: number; newer?: Record<string, unknown> | null; source?: Record<string, unknown> | null; fail?: unknown; kind?: string } = {}) {
  const current = row(opts.kind ? { kind: opts.kind, payload: { body: 'Called back', occurredAt: T0.toISOString() } } : {});
  const updates: { id: string; data: Record<string, unknown> }[] = [];
  const tx = {
    crmOutbox: {
      findFirst: vi.fn(async () => opts.newer ?? null),
      update: vi.fn(async (a: { where: { id: string }; data: Record<string, unknown> }) => updates.push({ id: a.where.id, data: a.data })),
    },
  };
  const prisma = {
    crmOutbox: {
      updateMany: vi.fn(async () => ({ count: opts.claimed ?? 1 })),
      findUniqueOrThrow: vi.fn(async () => current),
      update: vi.fn(async (a: { where: { id: string }; data: Record<string, unknown> }) => updates.push({ id: a.where.id, data: a.data })),
    },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  };
  const api = {
    setFields: vi.fn(async () => {
      if (opts.fail) throw opts.fail;
      return {};
    }),
    addNote: vi.fn(async () => ({ id: 'note-9' })),
  };
  const source = opts.source === undefined ? { id: 'src-1', name: 'Airtable (Buyers)', scope: { container: 'app1:tbl1' }, writeRefusal: null } : opts.source;
  const contacts = {
    source: vi.fn(async () => source),
    mustApi: vi.fn(() => api),
    withToken: vi.fn(async (_o: string, _s: unknown, fn: (t: string) => unknown) => fn('tok')),
  };
  const runner = new CrmOutboxRunner(prisma as any, contacts as any);
  return { runner, prisma, api, updates, tx };
}

describe('CrmOutboxRunner', () => {
  it('sends a claimed change with the action id as idempotency key, and marks it delivered', async () => {
    const s = setup();
    await s.runner.deliverOne('ob-1');
    expect(s.api.setFields).toHaveBeenCalledWith('tok', { container: 'app1:tbl1' }, 'recA', { Name: 'Maria' }, { idempotencyKey: 'act-1' });
    expect(s.updates.at(-1)?.data).toMatchObject({ status: 'delivered' });
  });

  it('never sends a row another server already claimed', async () => {
    const s = setup({ claimed: 0 });
    await s.runner.deliverOne('ob-1');
    expect(s.api.setFields).not.toHaveBeenCalled();
    expect(s.prisma.crmOutbox.findUniqueOrThrow).not.toHaveBeenCalled();
  });

  it('collapses an older change into a newer one for the same contact; the newer value wins', async () => {
    const s = setup({ newer: row({ id: 'ob-2', payload: { fields: { Name: 'Mariah', Email: 'm@x.test' } }, createdAt: new Date(T0.getTime() + 1000) }) });
    await s.runner.deliverOne('ob-1');
    expect(s.api.setFields).not.toHaveBeenCalled();
    expect(s.updates).toEqual([
      { id: 'ob-2', data: { payload: { fields: { Name: 'Mariah', Email: 'm@x.test' } } } },
      { id: 'ob-1', data: expect.objectContaining({ status: 'superseded' }) },
    ]);
  });

  it('adds a note and keeps the id the CRM gave it', async () => {
    const s = setup({ kind: 'add_note' });
    await s.runner.deliverOne('ob-1');
    expect(s.api.addNote).toHaveBeenCalledWith('tok', expect.anything(), 'recA', { body: 'Called back', occurredAt: T0 }, { idempotencyKey: 'act-1' });
    expect(s.updates.at(-1)?.data).toMatchObject({ status: 'delivered', result: { id: 'note-9' } });
    expect(s.tx.crmOutbox.findFirst).not.toHaveBeenCalled();
  });

  it('fails without calling the CRM when it is no longer connected', async () => {
    const s = setup({ source: null });
    await s.runner.deliverOne('ob-1');
    expect(s.api.setFields).not.toHaveBeenCalled();
    expect(s.updates.at(-1)?.data).toMatchObject({ status: 'failed', errorCode: 'CRM_DISCONNECTED' });
  });

  it('puts a rate-limited change back with backoff, and gives up on a reconnect', async () => {
    const limited = setup({ fail: new CrmApiError('RATE_LIMITED', 'slow down', 429, 60_000) });
    await limited.runner.deliverOne('ob-1');
    expect(limited.updates.at(-1)?.data).toMatchObject({ status: 'pending', attempts: 1, errorCode: 'RETRYING' });

    const reauth = setup({ fail: new CrmApiError('REAUTH', 'revoked', 403) });
    await reauth.runner.deliverOne('ob-1');
    expect(reauth.updates.at(-1)?.data).toMatchObject({ status: 'failed', errorCode: 'CRM_REAUTH_REQUIRED' });
  });
});

describe('verdictOf', () => {
  it('retries passing failures with growing delays, honouring Retry-After, then gives up', () => {
    expect(verdictOf(new CrmApiError('UNAVAILABLE', 'x', 503), 1, 'HubSpot')).toEqual({ retry: true, afterMs: 30_000 });
    expect(verdictOf(new CrmApiError('UNAVAILABLE', 'x', 503), 3, 'HubSpot')).toEqual({ retry: true, afterMs: 120_000 });
    expect(verdictOf(new AirtableApiError('RATE_LIMITED', 'x', 429, 900_000), 1, 'Airtable')).toEqual({ retry: true, afterMs: 900_000 });
    expect(verdictOf(new CrmApiError('UNAVAILABLE', 'x', 503), MAX_ATTEMPTS, 'HubSpot')).toMatchObject({ retry: false, code: 'CRM_UNAVAILABLE' });
  });

  it('never retries a refusal', () => {
    expect(verdictOf(new CrmApiError('NOT_FOUND', 'x', 404), 1, 'HubSpot')).toMatchObject({ retry: false, code: 'CRM_NOT_FOUND' });
    expect(verdictOf(new AirtableApiError('SCOPE_MISSING', 'x', 403), 1, 'Airtable')).toMatchObject({ retry: false, code: 'CRM_REAUTH_REQUIRED' });
    expect(verdictOf(new CrmApiError('BAD_REQUEST', 'bad email', 400), 1, 'HubSpot')).toMatchObject({ retry: false, code: 'CRM_REFUSED' });
  });
});
