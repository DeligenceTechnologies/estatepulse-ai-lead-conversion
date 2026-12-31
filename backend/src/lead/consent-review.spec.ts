import { describe, expect, it, vi } from 'vitest';
import { AWAITING_CONSENT_REVIEW, CASL_CONSENT_REVIEW, CONSENT_POLICY_REVIEW, CONSENT_REVIEW_REASON } from './consent';
import { ConsentReviewService } from './consent-review.service';
import { OUTSIDE_CONSENT_REVIEW } from './lead-scope';
import { ManualLeadService } from './manual-lead.service';

const ORG = 'org-1';

/** A manual lead without consent is held in Import Review; the owner records the consent or rejects it. */
describe('manual lead consent review', () => {
  const create = async (input: { consent: boolean; startOutreach: boolean }, dncMatches = 0) => {
    const created: any[] = [];
    const tx = {
      lead: { create: vi.fn(async (args: any) => (created.push(args.data), { id: 'lead-1' })) },
      consentRecord: { create: vi.fn(async (_args?: any) => ({})) },
    };
    const prisma = {
      organizationSetting: { findUnique: vi.fn(async () => ({ defaultRegion: 'US' })) },
      lead: { count: vi.fn(async () => dncMatches) },
      $transaction: vi.fn(async (run: (t: unknown) => unknown) => run(tx)),
    };
    const audit = { record: vi.fn(async () => undefined) };
    const events = { publish: vi.fn(), emit: vi.fn() };
    // No existing lead has the phone: the intake runs the create.
    const intake = { intake: vi.fn(async (_s: unknown, make: (t: unknown, c: string[]) => Promise<string>) => ({ leadId: await make(tx, []), matchedBy: null, conflictWith: [] })) };
    await new ManualLeadService(prisma as any, audit as any, events as any, intake as any, { scanLeadQuietly: vi.fn() } as any).create(ORG, 'user-1', {
      firstName: 'Ana',
      phone: '+15125550188',
      ...input,
    } as any);
    return created[0];
  };

  it('without the consent box ticked: paused and held for review, whatever startOutreach says', async () => {
    const lead = await create({ consent: false, startOutreach: true });
    expect(lead).toMatchObject({ consentStatus: 'pending', automationPaused: true, needsReview: true, reviewReasons: [CONSENT_REVIEW_REASON] });
  });

  it('with the box ticked: an ordinary lead, not held', async () => {
    const lead = await create({ consent: true, startOutreach: true });
    expect(lead).toMatchObject({ consentStatus: 'granted', automationPaused: false, needsReview: false, reviewReasons: [] });
  });

  it('a do-not-contact lead is not sent to consent review: it is never contacted anyway', async () => {
    const lead = await create({ consent: false, startOutreach: true }, 1);
    expect(lead.reviewReasons).not.toContain(CONSENT_REVIEW_REASON);
    expect(lead.dncStatus).toBe(true);
  });

  it('held leads are left out of every lead list', () => {
    expect(OUTSIDE_CONSENT_REVIEW).toMatchObject({ NOT: AWAITING_CONSENT_REVIEW });
  });

  /** ids: what the manual-review update returns; policyIds: what the policy-review update returns. */
  const review = (ids: string[], policyIds: string[] = []) => {
    const tx = { $queryRaw: vi.fn(async () => ids.map((id) => ({ id }))), consentRecord: { create: vi.fn(async () => ({})) } };
    tx.$queryRaw.mockResolvedValueOnce(ids.map((id) => ({ id, normalized_phone: '+12895550100' }))).mockResolvedValueOnce(policyIds.map((id) => ({ id, normalized_phone: null })));
    const prisma = { $transaction: vi.fn(async (run: (t: unknown) => unknown) => run(tx)) };
    const audit = { recordMany: vi.fn(async () => undefined) };
    const state = { quietly: vi.fn() };
    return { service: new ConsentReviewService(prisma as any, audit as any, state as any), tx, audit, state };
  };
  /** The tagged-template SQL sent (the nth statement), with nested Prisma.sql fragments inlined. */
  const sqlOf = (tx: { $queryRaw: { mock: { calls: any[][] } } }, n = 0) => {
    const [strings, ...values] = tx.$queryRaw.mock.calls[n] as [string[], ...unknown[]];
    return strings.map((part, i) => part + ((values[i] as { sql?: string } | undefined)?.sql ?? '?')).join('');
  };

  it('recording consent grants it, takes the lead out of review, unpauses it and is audited', async () => {
    const { service, tx, audit, state } = review(['lead-1']);
    expect(await service.approve(ORG, 'user-1', ['lead-1'])).toEqual({ approved: 1 });
    const sql = sqlOf(tx);
    expect(sql).toContain('consent_status');
    expect(sql).toContain("consent_source = 'owner_attested'");
    expect(sql).toContain('automation_paused = dnc_status');
    expect(sql).toContain('array_remove(review_reasons');
    expect(audit.recordMany).toHaveBeenCalledWith([expect.objectContaining({ action: 'lead.consent_recorded', entityId: 'lead-1', actorId: 'user-1' })], tx);
    expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'consent_recorded', leadId: 'lead-1' }));
    // The evidence is kept: express consent, both channels, who recorded it and when.
    expect(tx.consentRecord.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ orgId: ORG, leadId: 'lead-1', phone: '+12895550100', channel: 'all', purpose: 'marketing', basis: 'express', source: 'consent_review', recordedBy: 'user-1', obtainedAt: expect.any(Date) }),
    });
  });

  it('a lead whose texts CASL skipped is listed and cleared by recording consent, like a policy hold', async () => {
    const { service, tx } = review([], ['lead-9']);
    expect(await service.approve(ORG, 'user-1', ['lead-9'])).toEqual({ approved: 1 });
    // The second update (policy and CASL holds) matches the CASL reason and takes it off the lead.
    expect(JSON.stringify(tx.$queryRaw.mock.calls[1])).toContain(CASL_CONSENT_REVIEW);
    expect(tx.consentRecord.create).toHaveBeenCalledWith({ data: expect.objectContaining({ leadId: 'lead-9', basis: 'express' }) });
  });

  it('rejecting closes the lead and keeps it paused', async () => {
    const { service, tx, audit } = review(['lead-2']);
    expect(await service.reject(ORG, 'user-1', ['lead-2'])).toEqual({ rejected: 1 });
    const sql = sqlOf(tx);
    expect(sql).toContain("status = 'closed'");
    expect(sql).toContain('automation_paused = true');
    expect(audit.recordMany).toHaveBeenCalledWith([expect.objectContaining({ action: 'lead.consent_rejected', entityId: 'lead-2' })], tx);
  });

  it('a lead held only by the consent policy: consent recorded and the flag cleared, but its pause is left alone', async () => {
    const { service, tx, audit, state } = review([], ['lead-3']);
    expect(await service.approve(ORG, 'user-1', ['lead-3'])).toEqual({ approved: 1 });
    const sql = sqlOf(tx, 1);
    expect(sql).toContain("consent_source = 'owner_attested'");
    expect(sql).not.toContain('automation_paused');
    // A lead who withdrew consent is never turned back into a contactable one at review.
    expect(sql).toContain('consent_status <>');
    expect(audit.recordMany).toHaveBeenCalledWith([expect.objectContaining({ action: 'lead.consent_recorded', entityId: 'lead-3' })], tx);
    expect(state.quietly).toHaveBeenCalledWith(expect.objectContaining({ type: 'consent_recorded', leadId: 'lead-3' }));
  });

  it('never counts or audits one lead twice', async () => {
    const { service, audit } = review(['lead-1'], ['lead-1']);
    expect(await service.approve(ORG, 'user-1', ['lead-1'])).toEqual({ approved: 1 });
    expect((audit.recordMany.mock.calls[0] as any)[0]).toHaveLength(1);
  });

  it('lists policy-held leads beside manual ones, and says which is which', async () => {
    const rows = [
      { id: 'a', firstName: 'Ana', lastName: null, phone: '+1', email: null, createdAt: new Date(), reviewReasons: [CONSENT_REVIEW_REASON] },
      { id: 'b', firstName: 'Ben', lastName: null, phone: '+2', email: null, createdAt: new Date(), reviewReasons: [CONSENT_POLICY_REVIEW] },
    ];
    const prisma = { lead: { findMany: vi.fn(async () => rows), count: vi.fn(async () => 2) } };
    const service = new ConsentReviewService(prisma as any, {} as any, {} as any);
    const { items, total } = await service.list(ORG);
    expect(total).toBe(2);
    expect(items.map((i) => i.kind)).toEqual(['manual', 'policy']);
  });
});

/** The same person added again by hand, the consent box ticked this time: the entry attaches to the lead already here. */
describe('manual lead matching an existing lead', () => {
  const attach = async (existing: Record<string, unknown> | null, input: { consent: boolean; startOutreach: boolean }) => {
    const updates: any[] = [];
    const tx = {
      lead: {
        findFirst: vi.fn(async () => existing),
        update: vi.fn(async (args: any) => (updates.push(args.data), {})),
      },
      consentRecord: { create: vi.fn(async (_args?: any) => ({})) },
    };
    const prisma = {
      lead: { count: vi.fn(async () => 0) },
      $transaction: vi.fn(async (run: (t: unknown) => unknown) => run(tx)),
    };
    const audit = { record: vi.fn(async () => undefined) };
    const events = { publish: vi.fn() };
    const intake = { intake: vi.fn(async () => ({ leadId: 'lead-1', matchedBy: 'phone', conflictWith: [] })) };
    const result = await new ManualLeadService(prisma as any, audit as any, events as any, intake as any, { scanLeadQuietly: vi.fn() } as any).create(ORG, 'user-1', {
      firstName: 'Ana',
      phone: '+15125550188',
      ...input,
    } as any);
    return { result, update: updates[0], records: tx.consentRecord.create.mock.calls.length };
  };
  const held = { consentStatus: 'pending', dncStatus: false, automationPaused: true, reviewReasons: [CONSENT_REVIEW_REASON], normalizedPhone: '+15125550188' };

  it('records the consent and lets a lead held for it out of consent review', async () => {
    const { result, update, records } = await attach(held, { consent: true, startOutreach: true });
    expect(result).toMatchObject({ id: 'lead-1', matchedBy: 'phone', consent: 'recorded' });
    expect(update).toMatchObject({ consentStatus: 'granted', consentSource: 'manual_entry', reviewReasons: [], needsReview: false, automationPaused: false });
    expect(records).toBe(1);
  });

  it('keeps it paused when the form said not to start outreach, or another hold remains', async () => {
    expect((await attach(held, { consent: true, startOutreach: false })).update.automationPaused).toBe(true);
    expect((await attach({ ...held, reviewReasons: [CONSENT_REVIEW_REASON, 'Possible duplicate: x'] }, { consent: true, startOutreach: true })).update).toMatchObject({
      reviewReasons: ['Possible duplicate: x'],
      automationPaused: true,
    });
  });

  it('never overrides a withdrawal, and says so', async () => {
    const { result, update, records } = await attach({ ...held, consentStatus: 'revoked', reviewReasons: [] }, { consent: true, startOutreach: true });
    expect(result.consent).toBe('withdrawn');
    expect(update).toBeUndefined();
    expect(records).toBe(0);
  });

  it('leaves consent alone when the box is not ticked or the lead already has it', async () => {
    expect((await attach(held, { consent: false, startOutreach: false })).result.consent).toBeUndefined();
    const already = await attach({ ...held, consentStatus: 'granted', reviewReasons: [] }, { consent: true, startOutreach: true });
    expect(already.result.consent).toBeUndefined();
    expect(already.update).toBeUndefined();
  });
});
