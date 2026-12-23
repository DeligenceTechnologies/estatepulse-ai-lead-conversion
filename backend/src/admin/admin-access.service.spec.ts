import { describe, expect, it, vi } from 'vitest';
import { AdminAccessService } from './admin-access.service';

const DAY = 86_400_000;
const ORG = '01900000-0000-7000-8000-000000000001';
const STAFF = '01900000-0000-7000-8000-0000000000ff';
const ADMIN = { userId: 'admin-1' } as any;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

const setup = (o: { exists?: boolean; mail?: object } = {}) => {
  let row: any = { startedAt: new Date(), endsAt: new Date(Date.now() - DAY), grantedAt: null, demoClickedAt: null };
  const audit = vi.fn(async (_: any) => ({}));
  const upsert = vi.fn(async ({ update }: any) => (row = { ...row, ...update }));
  const organizationTrial = { findUnique: async () => row, upsert };
  const tx = { $queryRaw: async () => (o.exists === false ? [] : [{ id: ORG }]), organizationTrial, auditLog: { create: audit } };
  const prisma = { $transaction: (f: any) => f(tx), organizationTrial, subscription: { findUnique: async () => null } } as any;
  const mail = { enabled: true, send: vi.fn(async (..._: any[]) => 1), ...o.mail };
  const service = new AdminAccessService(prisma, { staffOrgIds: async () => [STAFF] } as any, mail as any);
  for (const level of ['log', 'error'] as const) vi.spyOn((service as any).logger, level).mockImplementation(() => undefined);
  return { service, upsert, audit, mail };
};

describe('staff changing an organization’s access', () => {
  it('gives time, starts the reminders over, records it and emails the owner', async () => {
    const { service, upsert, audit, mail } = setup();
    const endsAt = inDays(30);
    const r = await service.set(ORG, { endsAt }, ADMIN);
    expect(r).toMatchObject({ emailed: 1, emailProblem: null, access: { state: 'granted', daysLeft: 30, endsAt } });
    expect(upsert.mock.calls[0][0].update).toMatchObject({ reminder7dAt: null, reminder1dAt: null, endedEmailAt: null });
    expect(audit.mock.calls[0][0].data).toMatchObject({ orgId: ORG, actorId: 'admin-1', action: 'organization.access_given', payload: { to: endsAt } });
    expect(mail.send).toHaveBeenCalledWith(ORG, 'granted', { endsAt: new Date(endsAt), trial: false });
  });

  it('a past date ends it now, and quietly when asked', async () => {
    const { service, upsert, audit, mail } = setup();
    const r = await service.set(ORG, { endsAt: inDays(-400), notify: false }, ADMIN);
    expect(r.access.state).toBe('ended');
    const saved = upsert.mock.calls[0][0].update;
    expect(Date.now() - saved.endsAt.getTime()).toBeLessThan(5_000);
    expect(saved.endedEmailAt).toBeInstanceOf(Date);
    expect(audit.mock.calls[0][0].data.action).toBe('organization.access_ended');
    expect(mail.send).not.toHaveBeenCalled();
  });

  it('refuses more than five years, the staff organization, bad ids and unknown organizations', async () => {
    const { service, upsert } = setup();
    await expect(service.set(ORG, { endsAt: inDays(3650) }, ADMIN)).rejects.toMatchObject({ status: 400 });
    await expect(service.set(STAFF, { endsAt: inDays(30) }, ADMIN)).rejects.toMatchObject({ status: 404 });
    await expect(service.set('nope', { endsAt: inDays(30) }, ADMIN)).rejects.toMatchObject({ status: 404 });
    expect(upsert).not.toHaveBeenCalled();
    await expect(setup({ exists: false }).service.set(ORG, { endsAt: inDays(30) }, ADMIN)).rejects.toMatchObject({ status: 404 });
  });

  it('still gives the time when the email cannot go out, and says so', async () => {
    const failing = setup({ mail: { send: async () => Promise.reject(new Error('queue down')) } });
    expect(await failing.service.set(ORG, { endsAt: inDays(30) }, ADMIN)).toMatchObject({ emailed: 0, emailProblem: 'The email could not be sent.', access: { state: 'granted' } });
    expect((await setup({ mail: { enabled: false } }).service.set(ORG, { endsAt: inDays(30) }, ADMIN)).emailProblem).toContain('not set up');
  });
});
