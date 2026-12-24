import { describe, expect, test, vi } from 'vitest';
import { DUPLICATE_REASON } from '@/lead/duplicates/duplicate-reasons';
import { NO_PHONE_REASON, PHONE_UNPARSED_REASON } from '@/lead/review-reasons';
import { heldRecordKey } from '../call-plan';
import { IMPORT_NOTE_FIELD, LeadImporterService, importReviewReason, type ImportTarget, type KnownRecord } from './lead-importer.service';

const TARGET: ImportTarget = {
  orgId: 'org-1',
  connectionId: 'conn-1',
  leadSourceId: 'src-1',
  sourceName: 'Tally · Open house',
  providerName: 'Tally',
  channel: 'import',
  policy: 'call',
};

/** The importer with just enough Prisma and intake to see the lead it would create. */
const setup = (opts: { dnc?: boolean; conflict?: boolean } = {}) => {
  const create = vi.fn().mockResolvedValue({ id: 'lead-1' });
  const prisma = {
    // findFirst: the record's own earlier lead, when its number could not be dialled (none here).
    lead: { count: vi.fn().mockResolvedValue(opts.dnc ? 1 : 0), findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
    integrationRecord: { upsert: vi.fn().mockResolvedValue({ id: 'r1' }), findMany: vi.fn().mockResolvedValue([]) },
  };
  const intake = {
    intake: vi.fn(async (_s: unknown, make: (tx: unknown, conflictWith: string[]) => Promise<string>) => {
      const leadId = await make({ lead: { create } }, opts.conflict ? ['other-lead'] : []);
      return { leadId, matchedBy: null, conflictWith: [] };
    }),
  };
  const importer = new LeadImporterService(prisma as never, intake as never);
  const run = (
    record: Record<string, unknown>,
    policy: ImportTarget['policy'] = 'call',
    extra: { held?: ReadonlySet<string>; known?: Map<string, KnownRecord> } = {},
  ) =>
    importer.importRecord(
      { ...TARGET, policy, held: extra.held },
      { objectType: 'tally:form', externalId: 'sub-1', firstName: 'Ava', ...record },
      extra.known ?? new Map(),
    );
  const created = () =>
    create.mock.calls[0][0].data as { automationPaused: boolean; needsReview: boolean; reviewReasons: string[]; customFields: Record<string, string> };
  /** What the importer told intake about this arrival. */
  const submission = () => intake.intake.mock.calls[0][0] as { releaseHeld?: boolean };
  return { run, created, submission };
};

describe('a lead from a connected app', () => {
  test('policy call, nothing to check: released straight to outreach, not in Needs review', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141', email: 'ava@example.com' });
    expect(s.created()).toMatchObject({ automationPaused: false, needsReview: false, reviewReasons: [] });
  });

  test('policy hold (first import): waits for the owner with the import reason only', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' }, 'hold');
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [importReviewReason('Tally')] });
  });

  test('a phone without its country code waits in Needs review even when the policy is call', async () => {
    const s = setup();
    await s.run({ phone: '512 555 0141' });
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [PHONE_UNPARSED_REASON] });
  });

  test('email only: nothing could be started, so it waits with a reason that says so', async () => {
    const s = setup();
    await s.run({ email: 'ava@example.com' });
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [NO_PHONE_REASON] });
  });

  test('a possible duplicate waits for a person', async () => {
    const s = setup({ conflict: true });
    await s.run({ phone: '+15125550141' });
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [DUPLICATE_REASON] });
  });

  test('on the do-not-contact list: held', async () => {
    const s = setup({ dnc: true });
    await s.run({ phone: '+15125550141' });
    expect(s.created().automationPaused).toBe(true);
    expect(s.created().needsReview).toBe(true);
  });

  test('a value the adapter warns about is noted on the lead, not held: it is not needed to call', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141', warnings: ['Budget: "£500,000" is not in dollars (£); saved as the same number without converting'] });
    expect(s.created()).toMatchObject({ automationPaused: false, needsReview: false, reviewReasons: [] });
    expect(s.created().customFields[IMPORT_NOTE_FIELD]).toContain('£500,000');
  });

  test('a record the first import could not read is held even when the policy is call', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' }, 'call', { held: new Set([heldRecordKey('tally:form', 'sub-1')]) });
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [importReviewReason('Tally')] });
    expect(s.submission().releaseHeld).toBe(false);
  });
});

describe('a list app set to save new contacts without calling', () => {
  test('nothing to check: in Leads (not Needs review), paused on purpose, never released', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' }, 'save');
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: false, reviewReasons: [] });
    expect(s.submission().releaseHeld).toBe(false);
  });

  test('something to check still waits in Needs review, without the import hold', async () => {
    const s = setup();
    await s.run({ email: 'ava@example.com' }, 'save');
    expect(s.created()).toMatchObject({ automationPaused: true, needsReview: true, reviewReasons: [NO_PHONE_REASON] });
  });

  test('a record the first import could not read waits for the owner, as before', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' }, 'save', { held: new Set([heldRecordKey('tally:form', 'sub-1')]) });
    expect(s.created()).toMatchObject({ needsReview: true, reviewReasons: [importReviewReason('Tally')] });
  });
});

describe('a held lead the same person matches', () => {
  test('a new record under policy call may release it', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' });
    expect(s.submission().releaseHeld).toBe(true);
  });

  test('an edit to a record already imported releases nothing', async () => {
    const s = setup();
    const known = new Map([['tally:form\u0000sub-1', { hash: 'older', leadId: 'lead-1' }]]);
    await s.run({ phone: '+15125550141' }, 'call', { known });
    expect(s.submission().releaseHeld).toBe(false);
  });

  test('policy hold releases nothing', async () => {
    const s = setup();
    await s.run({ phone: '+15125550141' }, 'hold');
    expect(s.submission().releaseHeld).toBe(false);
  });
});
