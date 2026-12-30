import { describe, expect, it, vi } from 'vitest';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SequenceStatus, SequenceTrigger } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { EnrollLeadsDto, MatchingLeadsQueryDto, ReplaceStepsDto, UpdateSequenceDto } from './dto/sequence.dto';
import { FollowupService, LIVE_NEEDS_A_STEP, matchingWhere, situationWhere, type SequenceStep } from './followup.service';

const errorsOf = <T extends object>(cls: new () => T, body: object) => validateSync(plainToInstance(cls, body) as object);

const text: SequenceStep = { id: 'a', actionType: 'sms', delayMinutes: 0, messageTemplate: 'Hi', voicePrompt: null, maxAttempts: 1 };

/** The builder saves a draft as it goes (autosave), so a draft may have no steps yet; a live sequence may not. */
describe('drafts and launching', () => {
  function setup(stored: { status: SequenceStatus; steps: SequenceStep[]; triggers?: SequenceTrigger[] }, holders: Array<{ id: string; name: string; triggers: SequenceTrigger[] }> = []) {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
      sequence: {
        findFirst: vi.fn(async (args: { where: { id?: string; triggers?: { hasSome: SequenceTrigger[] } } }) => {
          // owned(): by id. assertTriggersFree(): a live holder of any of the categories, after the release.
          if (args.where.id) return { id: 'seq-1', orgId: 'org-1', closeOutHours: 48, triggers: [], ...stored };
          const wanted = args.where.triggers?.hasSome ?? [];
          return holders.find((h) => h.triggers.some((t) => wanted.includes(t))) ?? null;
        }),
        findMany: vi.fn(async () => holders),
        update: vi.fn(async (args: { where: { id: string }; data: { triggers?: SequenceTrigger[] } }) => {
          const h = holders.find((x) => x.id === args.where.id);
          if (h && args.data.triggers) h.triggers = args.data.triggers;
          return {};
        }),
        create: vi.fn(async () => ({ id: 'new' })),
      },
      sequenceEnrollment: { groupBy: vi.fn(async () => []), findMany: vi.fn(async () => []) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'getSequence').mockResolvedValue({} as any);
    vi.spyOn(svc, 'guardrailsFor').mockResolvedValue({ timeZone: 'UTC', skipDays: [] } as any);
    return { svc, tx };
  }

  it('the steps list may be empty on the wire (a draft); the server decides by status', () => {
    expect(errorsOf(ReplaceStepsDto, { steps: [] })).toHaveLength(0);
  });

  it('creates a draft with no steps, but refuses a live one with none', async () => {
    const s = setup({ status: SequenceStatus.inactive, steps: [] });
    await s.svc.createSequence('org-1', { name: 'Untitled sequence', status: SequenceStatus.inactive, steps: [] });
    expect(s.tx.sequence.create).toHaveBeenCalledOnce();
    const error = await s.svc.createSequence('org-1', { name: 'Live', status: SequenceStatus.active, steps: [] }).catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toBe(LIVE_NEEDS_A_STEP);
  });

  it('records the first launch only: turned off later it stays launched (paused, not a draft)', async () => {
    const draft = setup({ status: SequenceStatus.inactive, steps: [text] });
    await draft.svc.updateSequence('org-1', 'seq-1', { status: SequenceStatus.active });
    expect((draft.tx.sequence.update.mock.calls[0] as any)[0].data.launchedAt).toBeInstanceOf(Date);

    const before = new Date('2026-12-01T10:00:00Z');
    const relaunch = setup({ status: SequenceStatus.inactive, steps: [text], launchedAt: before } as any);
    await relaunch.svc.updateSequence('org-1', 'seq-1', { status: SequenceStatus.active });
    expect((relaunch.tx.sequence.update.mock.calls[0] as any)[0].data).not.toHaveProperty('launchedAt');

    const off = setup({ status: SequenceStatus.active, steps: [text], launchedAt: before } as any);
    await off.svc.updateSequence('org-1', 'seq-1', { status: SequenceStatus.inactive });
    expect((off.tx.sequence.update.mock.calls[0] as any)[0].data).not.toHaveProperty('launchedAt');

    const created = setup({ status: SequenceStatus.inactive, steps: [] });
    await created.svc.createSequence('org-1', { name: 'Live now', status: SequenceStatus.active, steps: [text] });
    expect((created.tx.sequence.create.mock.calls[0] as any)[0].data.launchedAt).toBeInstanceOf(Date);
    await created.svc.createSequence('org-1', { name: 'A draft', status: SequenceStatus.inactive, steps: [] });
    expect((created.tx.sequence.create.mock.calls[1] as any)[0].data).not.toHaveProperty('launchedAt');
  });

  it('a draft with no steps cannot be launched', async () => {
    const s = setup({ status: SequenceStatus.inactive, steps: [] });
    const error = await s.svc.updateSequence('org-1', 'seq-1', { status: SequenceStatus.active }).catch((e) => e);
    expect(error.message).toBe(LIVE_NEEDS_A_STEP);
    expect(s.tx.sequence.update).not.toHaveBeenCalled();
  });

  it('a draft saved with an unknown placeholder before saving refused them cannot be launched, and the step is named (QA M-8)', async () => {
    const old = { id: 'st-1', stepOrder: 1, delayMinutes: 0, actionType: 'sms', messageTemplate: 'Hi {Foo}, still looking?' } as unknown as SequenceStep;
    const s = setup({ status: SequenceStatus.inactive, steps: [old] });
    const error = await s.svc.updateSequence('org-1', 'seq-1', { status: SequenceStatus.active }).catch((e) => e);
    expect(error.message).toContain('Step 1');
    expect(error.message).toContain('{Foo}');
    expect(s.tx.sequence.update).not.toHaveBeenCalled();
    // It can still be renamed while it is off, so the owner is not locked out of it.
    await s.svc.updateSequence('org-1', 'seq-1', { description: 'x' });
    expect(s.tx.sequence.update).toHaveBeenCalledOnce();
  });

  it('a draft may lose its last step; a live sequence may not', async () => {
    const draft = setup({ status: SequenceStatus.inactive, steps: [text] });
    await draft.svc.replaceSteps('org-1', 'seq-1', { steps: [] });
    expect(draft.tx.sequence.update).toHaveBeenCalledOnce();
    const live = setup({ status: SequenceStatus.active, steps: [text] });
    const error = await live.svc.replaceSteps('org-1', 'seq-1', { steps: [] }).catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(live.tx.sequence.update).not.toHaveBeenCalled();
  });

  it('launching with a category another live sequence holds is refused, as before', async () => {
    const s = setup({ status: SequenceStatus.inactive, steps: [text] }, [{ id: 'other', name: 'Warm nurture', triggers: [SequenceTrigger.qualified_warm] }]);
    const error = await s.svc
      .updateSequence('org-1', 'seq-1', { status: SequenceStatus.active, enrollTriggers: [SequenceTrigger.qualified_warm] })
      .catch((e) => e);
    expect(error.code ?? error.message).toBeTruthy();
    expect(error.message).toContain('Warm nurture');
  });

  it('"Move it here" takes the category off the other live sequence, keeps its others, then launches', async () => {
    const other = { id: 'other', name: 'Warm nurture', triggers: [SequenceTrigger.qualified_warm, SequenceTrigger.qualified_cold] };
    const s = setup({ status: SequenceStatus.inactive, steps: [text] }, [other]);
    await s.svc.updateSequence('org-1', 'seq-1', {
      status: SequenceStatus.active,
      enrollTriggers: [SequenceTrigger.qualified_warm],
      takeTriggers: [SequenceTrigger.qualified_warm],
    });
    expect(other.triggers).toEqual([SequenceTrigger.qualified_cold]);
    const own = s.tx.sequence.update.mock.calls.find((c) => (c[0] as { where: { id: string } }).where.id === 'seq-1');
    expect(own?.[0]).toMatchObject({ data: { status: SequenceStatus.active, triggers: [SequenceTrigger.qualified_warm] } });
  });

  it('only categories this sequence ends up with are moved', async () => {
    const other = { id: 'other', name: 'Warm nurture', triggers: [SequenceTrigger.qualified_warm] };
    const s = setup({ status: SequenceStatus.inactive, steps: [text] }, [other]);
    await s.svc.updateSequence('org-1', 'seq-1', {
      status: SequenceStatus.active,
      enrollTriggers: [SequenceTrigger.follow_up_no_answer],
      takeTriggers: [SequenceTrigger.qualified_warm],
    });
    expect(other.triggers).toEqual([SequenceTrigger.qualified_warm]);
  });

  it('takeTriggers is checked like enrollTriggers', () => {
    expect(errorsOf(UpdateSequenceDto, { takeTriggers: ['qualified_warm'] })).toHaveLength(0);
    expect(errorsOf(UpdateSequenceDto, { takeTriggers: ['new_lead'] }).length).toBeGreaterThan(0);
  });
});

describe('leads that match now', () => {
  it('each offered category is one situation, and hot matches nobody', () => {
    expect(situationWhere(SequenceTrigger.follow_up_no_answer)).toEqual({ followUpReason: 'no_answer' });
    expect(situationWhere(SequenceTrigger.follow_up_callback_requested)).toEqual({ followUpReason: 'callback_requested' });
    expect(situationWhere(SequenceTrigger.follow_up_appointment_canceled)).toEqual({ followUpReason: 'appointment_canceled' });
    // A scored lead is parked "not ready" with its temperature; one that asked for a callback is in that category instead.
    expect(situationWhere(SequenceTrigger.qualified_warm)).toEqual({ followUpReason: 'not_ready', temperature: 'warm' });
    expect(situationWhere(SequenceTrigger.qualified_cold)).toEqual({ followUpReason: 'not_ready', temperature: 'cold' });
    expect(situationWhere(SequenceTrigger.qualified_hot)).toBeNull();
  });

  it('only leads in Follow-up that may be contacted, with no callback ahead and no live sequence', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    const where = matchingWhere('org-1', [SequenceTrigger.qualified_warm, SequenceTrigger.follow_up_no_answer], undefined, now)!;
    expect(where).toMatchObject({ orgId: 'org-1', status: 'follow_up', dncStatus: false, consentStatus: { not: 'revoked' } });
    expect(where.AND).toEqual([
      { OR: [{ callbackAt: null }, { callbackAt: { lte: now } }] },
      { OR: [{ followUpReason: 'not_ready', temperature: 'warm' }, { followUpReason: 'no_answer' }] },
      { enrollments: { none: { status: { in: ['active', 'paused'] } } } },
    ]);
  });

  it('for one sequence, leads that already had it are left out, so nobody gets its first steps twice', () => {
    const where = matchingWhere('org-1', [SequenceTrigger.qualified_cold], 'seq-1')!;
    expect((where.AND as object[])[2]).toEqual({ enrollments: { none: { OR: [{ status: { in: ['active', 'paused'] } }, { sequenceId: 'seq-1' }] } } });
  });

  it('no category (or only hot) matches nobody', () => {
    expect(matchingWhere('org-1', [])).toBeNull();
    expect(matchingWhere('org-1', [SequenceTrigger.qualified_hot])).toBeNull();
  });

  it('counts each category, and the asked ones together once each', async () => {
    const count = vi.fn(async () => 3);
    const svc = new FollowupService({ lead: { count } } as any, {} as any, {} as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    const result = await svc.matchingLeads('org-1', { triggers: [SequenceTrigger.qualified_warm, SequenceTrigger.qualified_cold] });
    expect(result.byTrigger.qualified_warm).toBe(3);
    expect(result.byTrigger.qualified_hot).toBe(0);
    expect(result.total).toBe(3);
    expect(result.cap).toBe(500);
  });

  it('the query takes the categories comma separated, and refuses unknown ones', () => {
    const dto = plainToInstance(MatchingLeadsQueryDto, { triggers: 'qualified_warm, follow_up_no_answer,qualified_warm' });
    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.triggers).toEqual(['qualified_warm', 'follow_up_no_answer']);
    expect(errorsOf(MatchingLeadsQueryDto, { triggers: 'new_lead' }).length).toBeGreaterThan(0);
  });

  it('starting the matching leads needs no ids or filter; nothing at all is still refused', () => {
    expect(errorsOf(EnrollLeadsDto, { matching: true })).toHaveLength(0);
    expect(errorsOf(EnrollLeadsDto, {}).length).toBeGreaterThan(0);
  });

  it('starts only leads that match the sequence categories now, as a bulk start', async () => {
    const created: object[] = [];
    const prisma = {
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'WARM', status: 'active', triggers: [SequenceTrigger.qualified_warm], steps: [text] })) },
      lead: {
        findMany: vi.fn(async () => [{ id: 'l1', firstName: 'Sam', lastName: null, dncStatus: false, status: 'follow_up', firstContactAt: new Date(), automationPaused: false, consentStatus: 'granted', phone: '+13125550100' }]),
        count: vi.fn(async () => 1),
      },
      organizationSetting: { findUnique: vi.fn(async () => null) },
      sequenceEnrollment: {
        createManyAndReturn: vi.fn(async (args: { data: object[] }) => {
          created.push(...args.data);
          return [{ id: 'enr-1', orgId: 'org-1', leadId: 'l1', sequenceId: 'seq-1', currentStep: 1, status: 'active' }];
        }),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma)),
    };
    const state = { moveMany: vi.fn(async () => undefined) };
    const svc = new FollowupService(prisma as any, {} as any, state as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date());
    const result = await svc.enrollLeads('org-1', 'seq-1', { matching: true }, 'user-1');
    expect(result.enrolled).toBe(1);
    // { AND: [what was picked, the caller's scope] }; the pick is matchingWhere's { AND: [...] }.
    const where = (prisma.lead.findMany.mock.calls[0] as unknown as [{ where: { AND: [{ AND: object[] }, object] } }])[0].where.AND[0];
    expect(where.AND[1]).toEqual({ OR: [{ followUpReason: 'not_ready', temperature: 'warm' }] });
    expect(created[0]).toMatchObject({ leadId: 'l1', enrolledBy: 'bulk', currentStep: 1 });
    expect((prisma.leadEvent.createMany.mock.calls[0] as any)[0].data[0]).toMatchObject({
      type: 'sequence_enrolled',
      actorType: 'user',
      actorId: 'user-1',
      payload: { enrollmentId: 'enr-1', reasonCode: 'added_with_matching_leads' },
    });
  });

  it('names the leads behind the total when the launch dialog asks, in the order they would start (QA M-10)', async () => {
    const findMany = vi.fn(async () => [
      { id: 'l1', firstName: 'Sam', lastName: 'Lee', phone: '+13125550100' },
      { id: 'l2', firstName: null, lastName: null, phone: null },
    ]);
    const svc = new FollowupService({ lead: { count: vi.fn(async () => 2), findMany } } as any, {} as any, {} as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    const plain = await svc.matchingLeads('org-1', { triggers: [SequenceTrigger.qualified_warm] });
    expect(plain).not.toHaveProperty('leads');
    expect(findMany).not.toHaveBeenCalled();
    const named = await svc.matchingLeads('org-1', { triggers: [SequenceTrigger.qualified_warm], withLeads: true }, { assignedToUserId: 'me' } as never);
    expect(named.leads).toEqual([
      { id: 'l1', name: 'Sam Lee', phone: '+13125550100' },
      { id: 'l2', name: 'Unknown lead', phone: null },
    ]);
    const args = (findMany.mock.calls[0] as unknown as [{ where: { AND: object[] }; orderBy: object; take: number }])[0];
    // Only what the caller may see, newest first, at most the cap: the same pick as enrollLeads.
    expect(args.where.AND[1]).toEqual({ assignedToUserId: 'me' });
    expect(args.orderBy).toEqual({ createdAt: 'desc' });
    expect(args.take).toBe(500);
  });

  it('with the dialog\'s list, only the leads left ticked start, and only if they still match (QA M-10)', async () => {
    const prisma = {
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'WARM', status: 'active', triggers: [SequenceTrigger.qualified_warm], steps: [text] })) },
      lead: { findMany: vi.fn(async () => []), count: vi.fn(async () => 0) },
    };
    const svc = new FollowupService(prisma as any, {} as any, { moveMany: vi.fn() } as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    await svc.enrollLeads('org-1', 'seq-1', { matching: true, onlyLeadIds: ['l1'], dryRun: true }, 'user-1');
    const picked = (prisma.lead.findMany.mock.calls[0] as unknown as [{ where: { AND: [{ AND: [{ AND: object[] }, object] }, object] } }])[0].where.AND[0];
    expect(picked.AND[0].AND[1]).toEqual({ OR: [{ followUpReason: 'not_ready', temperature: 'warm' }] });
    expect(picked.AND[1]).toEqual({ id: { in: ['l1'] } });
    expect(errorsOf(EnrollLeadsDto, { matching: true, onlyLeadIds: ['3f0c1c1e-8a53-4d0e-9d0a-0d2b1a8c7e11'] })).toHaveLength(0);
    expect(errorsOf(EnrollLeadsDto, { matching: true, onlyLeadIds: ['not-an-id'] }).length).toBeGreaterThan(0);
    const q = plainToInstance(MatchingLeadsQueryDto, { triggers: 'qualified_warm', withLeads: 'true' });
    expect(validateSync(q)).toHaveLength(0);
    expect(q.withLeads).toBe(true);
  });

  it('does not add a lead that already reached a result (booked, hot, not interested...), and says so', async () => {
    const prisma = {
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'WARM', status: 'active', triggers: [SequenceTrigger.qualified_warm], steps: [text] })) },
      lead: {
        findMany: vi.fn(async () => [{ id: 'l1', firstName: 'Sam', lastName: null, dncStatus: false, status: 'not_interested', firstContactAt: new Date(), automationPaused: false, consentStatus: 'granted' }]),
        count: vi.fn(async () => 1),
      },
      sequenceEnrollment: { createManyAndReturn: vi.fn() },
    };
    const svc = new FollowupService(prisma as any, {} as any, { moveMany: vi.fn() } as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date());
    const result = await svc.enrollLeads('org-1', 'seq-1', { leadIds: ['l1'] }, 'user-1');
    expect(result.enrolled).toBe(0);
    expect(result.skipped).toEqual([{ leadId: 'l1', leadName: 'Sam', reason: 'outcome_status' }]);
    expect(prisma.sequenceEnrollment.createManyAndReturn).not.toHaveBeenCalled();
  });
  it('adds a lead whose outreach is paused as paused, so the list says so from today, keeping its first step time', async () => {
    const created: Array<{ status: string; nextActionAt: Date }> = [];
    const due = new Date('2026-12-25T12:00:00Z');
    const prisma = {
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'WARM', status: 'active', triggers: [], steps: [text] })) },
      lead: {
        findMany: vi.fn(async () => [{ id: 'l1', firstName: 'Priya', lastName: null, dncStatus: false, status: 'follow_up', firstContactAt: new Date(), automationPaused: true, consentStatus: 'granted', phone: '+13125550101' }]),
        count: vi.fn(async () => 1),
      },
      organizationSetting: { findUnique: vi.fn(async () => null) },
      sequenceEnrollment: {
        // No earlier time in this sequence: it starts at step 1.
        findMany: vi.fn(async () => []),
        createManyAndReturn: vi.fn(async (args: { data: Array<{ status: string; nextActionAt: Date }> }) => {
          created.push(...args.data);
          return [{ id: 'enr-1', orgId: 'org-1', leadId: 'l1', sequenceId: 'seq-1', currentStep: 1, status: args.data[0].status }];
        }),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: 1 })) },
      $transaction: vi.fn(async (fn: (t: unknown) => unknown) => fn(prisma)),
    };
    const svc = new FollowupService(prisma as any, {} as any, { moveMany: vi.fn() } as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    vi.spyOn(svc, 'dueAt').mockResolvedValue(due);
    const result = await svc.enrollLeads('org-1', 'seq-1', { leadIds: ['l1'] }, 'user-1');
    expect(result).toMatchObject({ enrolled: 1, paused: 1 });
    expect(created[0]).toMatchObject({ status: 'paused', nextActionAt: due });
    expect((prisma.leadEvent.createMany.mock.calls[0] as any)[0].data[0]).toMatchObject({ type: 'sequence_enrolled', payload: { to: 'paused', reasonCode: 'joined_paused' } });
  });

  it('does not add a lead whose number is in a country the office does not contact, and says so', async () => {
    const prisma = {
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', code: 'WARM', status: 'active', triggers: [], steps: [text] })) },
      lead: {
        findMany: vi.fn(async () => [{ id: 'l1', firstName: 'Isha', lastName: null, dncStatus: false, status: 'follow_up', firstContactAt: new Date(), automationPaused: false, consentStatus: 'granted', phone: '+919876543210' }]),
        count: vi.fn(async () => 1),
      },
      organizationSetting: { findUnique: vi.fn(async () => ({ contactCountries: ['US', 'CA'] })) },
      sequenceEnrollment: { createManyAndReturn: vi.fn() },
    };
    const svc = new FollowupService(prisma as any, {} as any, { moveMany: vi.fn() } as any);
    (svc as any).noteOnlyLeadIds = async () => [];
    vi.spyOn(svc, 'dueAt').mockResolvedValue(new Date());
    const result = await svc.enrollLeads('org-1', 'seq-1', { leadIds: ['l1'] }, 'user-1');
    expect(result.enrolled).toBe(0);
    expect(result.skipped).toEqual([{ leadId: 'l1', leadName: 'Isha', reason: 'number_not_allowed' }]);
    expect(prisma.sequenceEnrollment.createManyAndReturn).not.toHaveBeenCalled();
  });
});
