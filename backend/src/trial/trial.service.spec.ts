import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrialService } from './trial.service';

const DAY = 86_400_000;
const ORG = 'org-trial';
const OWNER = { email: 'Olive@Acme.com ', phone: '+1 (202) 555-0111' };

const setup = (o: { row?: object; staff?: boolean; earlier?: Date; owner?: object } = {}) => {
  const createMany = vi.fn(async (_: any) => ({ count: 1 }));
  const findFirst = vi.fn(async (_: any) => (o.earlier ? { id: 'old', endsAt: o.earlier } : null));
  const prisma = {
    organizationTrial: { findUnique: vi.fn(async () => o.row ?? null), findFirst, createMany },
    organization: { findUnique: vi.fn(async () => ({ createdAt: new Date(), roles: o.staff ? [{ id: 'r' }] : [], users: [o.owner ?? OWNER] })) },
    subscription: { findUnique: async () => null },
  } as any;
  const service = new TrialService(prisma, { get: (k: string) => (k === 'JWT_REFRESH_SECRET' ? 'secret' : undefined) } as any);
  vi.spyOn((service as any).logger, 'log').mockImplementation(() => undefined);
  return { service, prisma, createMany, findFirst };
};
const created = (createMany: any) => createMany.mock.calls[0][0].data[0];

beforeEach(() => {
  process.env.TRIAL_MODE = 'enforce';
});
afterEach(() => {
  delete process.env.TRIAL_MODE;
});

describe('starting a trial', () => {
  it('gives 30 days and stores the owner only as hashes', async () => {
    const { service, createMany } = setup();
    await service.start(ORG);
    const row = created(createMany);
    expect(row.endsAt.getTime() - row.startedAt.getTime()).toBe(30 * DAY);
    expect(createMany.mock.calls[0][0].skipDuplicates).toBe(true);
    expect(row.ownerEmailHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row).toLowerCase()).not.toContain('acme');
    expect(JSON.stringify(row)).not.toContain('2025550111');
  });

  it('does nothing on later sign-ins, for RealtyVA staff, or when trials are off', async () => {
    for (const o of [{ row: { id: 't' } }, { staff: true }]) {
      const { service, createMany } = setup(o);
      await service.start(ORG);
      expect(createMany).not.toHaveBeenCalled();
    }
    process.env.TRIAL_MODE = 'off';
    const { service, prisma } = setup();
    await service.start(ORG);
    expect(prisma.organizationTrial.findUnique).not.toHaveBeenCalled();
  });

  it('the same owner carries on with the end they had, never with more than a month', async () => {
    const past = new Date(Date.now() - 5 * DAY);
    const again = setup({ earlier: past });
    await again.service.start(ORG);
    expect(created(again.createMany).endsAt).toEqual(past);
    const given = setup({ earlier: new Date(Date.now() + 300 * DAY) });
    await given.service.start(ORG);
    const row = created(given.createMany);
    expect(row.endsAt.getTime() - row.startedAt.getTime()).toBe(30 * DAY);
  });

  it('recognises the owner however the email and phone are written', async () => {
    const a = setup();
    const b = setup({ owner: { email: 'olive@acme.com', phone: '+12025550111' } });
    await a.service.start(ORG);
    await b.service.start(ORG);
    expect(created(a.createMany).ownerEmailHash).toBe(created(b.createMany).ownerEmailHash);
    expect(created(a.createMany).ownerPhoneHash).toBe(created(b.createMany).ownerPhoneHash);
  });

  it('never fails a sign-in', async () => {
    const { service, prisma } = setup();
    const warn = vi.spyOn((service as any).logger, 'warn').mockImplementation(() => undefined);
    prisma.organizationTrial.findUnique.mockRejectedValue(new Error('no such table'));
    await expect(service.start(ORG)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });
});

describe('what the app is told', () => {
  it('is locked only when the time is over and the lock is on', async () => {
    const over = { row: { endsAt: new Date(Date.now() - 1), grantedAt: null } };
    expect(await setup(over).service.summary(ORG)).toMatchObject({ state: 'ended', locked: true });
    process.env.TRIAL_MODE = 'observe';
    expect(await setup(over).service.summary(ORG)).toMatchObject({ state: 'ended', locked: false });
    process.env.TRIAL_MODE = 'off';
    expect(await setup(over).service.summary(ORG)).toMatchObject({ state: 'none', locked: false });
  });
});
