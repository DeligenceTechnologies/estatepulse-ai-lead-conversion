import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { accessEmail } from './templates/access-email';
import { TrialJobsService } from './trial-jobs.service';

const DAY = 86_400_000;
const NOW = new Date('2027-01-10T12:10:00Z');
const at = (days: number) => new Date(NOW.getTime() + days * DAY);

const trial = (over: object = {}) => ({ id: 't1', orgId: 'o1', startedAt: at(-23), endsAt: at(7), grantedAt: null, reminder7dAt: null, reminder1dAt: null, endedEmailAt: null, ...over });

const setup = (row: any, o: { claimed?: number; sub?: object; send?: () => Promise<number> } = {}) => {
  const updateMany = vi.fn(async (_: any) => ({ count: o.claimed ?? 1 }));
  const findMany = vi.fn(async (_: any) => [row]);
  const send = vi.fn(o.send ?? (async () => 1));
  const prisma = { organizationTrial: { findMany, updateMany, findUnique: async () => row }, subscription: { findUnique: async () => o.sub ?? null } } as any;
  return { jobs: new TrialJobsService(prisma, {} as any, { enabled: true, send } as any), updateMany, findMany, send };
};

beforeEach(() => {
  process.env.TRIAL_MODE = 'enforce';
});
afterEach(() => {
  delete process.env.TRIAL_MODE;
});

describe('trial reminders', () => {
  it.each([
    [7, 'reminder7dAt', 'ending', 7],
    [3.2, 'reminder7dAt', 'ending', 4],
    [0.9, 'reminder1dAt', 'ending', 1],
    [-0.1, 'endedEmailAt', 'ended', 0],
  ])('with %s days left marks %s and sends "%s"', async (days, stamp, kind, daysLeft) => {
    const row = trial({ endsAt: at(days) });
    const { jobs, updateMany, send } = setup(row);
    await jobs.remind(NOW);
    expect(updateMany).toHaveBeenCalledWith({ where: { id: 't1', [stamp]: null, endsAt: row.endsAt }, data: { [stamp]: NOW } });
    expect(send).toHaveBeenCalledWith('o1', kind, { endsAt: row.endsAt, trial: true, daysLeft });
  });

  it('sends nothing when another server claimed it, or staff changed the date meanwhile', async () => {
    const { jobs, send } = setup(trial(), { claimed: 0 });
    await jobs.remind(NOW);
    expect(send).not.toHaveBeenCalled();
  });

  it('gives the claim back when the email could not be queued', async () => {
    const { jobs, updateMany } = setup(trial(), { send: async () => Promise.reject(new Error('queue down')) });
    vi.spyOn((jobs as any).logger, 'warn').mockImplementation(() => undefined);
    await jobs.remind(NOW);
    expect(updateMany).toHaveBeenLastCalledWith({ where: { id: 't1', reminder7dAt: NOW }, data: { reminder7dAt: null } });
  });

  it('does not warn about a short time staff just gave, nor write to a subscriber', async () => {
    const short = setup(trial({ grantedAt: at(-0.1), endsAt: at(5) }));
    await short.jobs.remind(NOW);
    expect(short.send).not.toHaveBeenCalled();
    const paid = setup(trial(), { sub: { plan: 'STARTER', status: 'active', pastDueSince: null } });
    await paid.jobs.remind(NOW);
    expect(paid.send).not.toHaveBeenCalled();
  });

  it('looks for ended trials only when the lock is on: the email says things are paused', async () => {
    const on = setup(trial());
    await on.jobs.remind(NOW);
    expect(JSON.stringify(on.findMany.mock.calls[0][0].where.OR)).toContain('endedEmailAt');
    process.env.TRIAL_MODE = 'observe';
    const off = setup(trial());
    await off.jobs.remind(NOW);
    expect(JSON.stringify(off.findMany.mock.calls[0][0].where.OR)).not.toContain('endedEmailAt');
  });
});

describe('the emails', () => {
  const base = { firstName: 'Ann <b>', organizationName: 'A & B Realty', trial: true, endsAt: new Date('2027-02-01T03:00:00Z'), timezone: 'America/New_York', demoUrl: 'https://calendly.com/x' };

  it('give the date in the office’s zone, escape names, and lead to the demo', () => {
    const e = accessEmail({ ...base, kind: 'ending', daysLeft: 7 });
    expect(e.subject).toBe('Your RealtyVA free trial ends in 7 days');
    expect(e.text).toContain('Sunday, January 31, 2027');
    expect(e.text).toContain('https://calendly.com/x');
    expect(e.html).toContain('Ann &lt;b&gt;');
    expect(e.html).not.toContain('Ann <b>');
  });

  it('survive an unknown zone and do not call given time a trial', () => {
    const e = accessEmail({ ...base, kind: 'ended', trial: false, timezone: 'Not/AZone' });
    expect(e.subject).toBe('Your RealtyVA access has ended');
  });
});
