import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@/common/errors/app-error';
import { FollowupService, SEQUENCE_DELETED_REVIEW, remapStep, type SequenceStep } from './followup.service';
import { badPlaceholderMessage, badPlaceholders, unknownMessageVariables } from './journey';

const step = (id: string | undefined, text = id ?? 'text'): SequenceStep => ({
  ...(id ? { id } : {}),
  actionType: 'sms',
  delayMinutes: 60,
  messageTemplate: text,
  voicePrompt: null,
  maxAttempts: 1,
});
const seq = (...ids: string[]) => ids.map((id) => step(id));

/** A lead in a sequence keeps its place when the owner edits the steps while it runs. */
describe('remapStep', () => {
  it('a step added in front does not move a lead already past it, nor send them a step they had', () => {
    // On B (A done); X put first: still on B, now the 3rd step.
    expect(remapStep(seq('A', 'B', 'C'), seq('X', 'A', 'B', 'C'), 2)).toBe(3);
  });

  it('a step added ahead of the lead is one it gets', () => {
    expect(remapStep(seq('A', 'B', 'C'), seq('A', 'X', 'B', 'C'), 2)).toBe(2);
  });

  it('the step a lead was waiting for was removed: it goes on with the next one it had not had', () => {
    expect(remapStep(seq('A', 'B', 'C'), seq('A', 'C'), 2)).toBe(2);
  });

  it('every step still to come was removed: it waits out the close-out', () => {
    expect(remapStep(seq('A', 'B', 'C'), seq('A'), 2)).toBe(2);
  });

  it('in the close-out wait: still in it when the list got shorter, on to a step added at the end', () => {
    expect(remapStep(seq('A', 'B'), seq('A'), 3)).toBe(2);
    expect(remapStep(seq('A', 'B'), seq('A', 'B', 'X'), 3)).toBe(3);
  });

  it('moved steps: the lead still gets the one it was waiting for (those it had are skipped when reached)', () => {
    expect(remapStep(seq('A', 'B', 'C'), seq('C', 'A', 'B'), 3)).toBe(1);
    // The first two swapped, the lead had A: B is next, then A is passed over as already had.
    expect(remapStep(seq('A', 'B', 'C'), seq('B', 'A', 'C'), 2)).toBe(1);
    expect(remapStep(seq('A', 'B', 'C'), seq('A', 'C', 'B'), 3)).toBe(2);
  });

  it('a lead that has had nothing yet gets a step added in front', () => {
    expect(remapStep(seq('A', 'B'), seq('X', 'A', 'B'), 1)).toBe(1);
  });

  it('steps saved before ids existed fall back to positions, as before', () => {
    const old = [step(undefined, 'a'), step(undefined, 'b'), step(undefined, 'c')];
    expect(remapStep(old, seq('n1', 'n2'), 3)).toBe(2);
    expect(remapStep(old, seq('n1', 'n2'), 4)).toBe(3);
    expect(remapStep(old, seq('n1', 'n2', 'n3', 'n4'), 4)).toBe(4);
    expect(remapStep(old, seq('n1', 'n2', 'n3'), 2)).toBe(2);
  });
});

describe('unknownMessageVariables', () => {
  it('names a typo or anything we do not fill in, and nothing else', () => {
    expect(unknownMessageVariables('Hi {{firstName}}, {{ brokerage }} here')).toEqual([]);
    expect(unknownMessageVariables('Hi {{first_name}}, {{agent}} and {{first_name}} again')).toEqual(['first_name', 'agent']);
    expect(unknownMessageVariables('Hi {{first name}}')).toEqual(['first name']);
  });
});

describe('replaceSteps', () => {
  function setup(stored: SequenceStep[], places: number[], waiting: { id: string; currentStep: number; nextActionAt: Date }[] = []) {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', orgId: 'org-1', steps: stored, closeOutHours: 48 })), update: vi.fn(async () => ({})) },
      sequenceEnrollment: {
        groupBy: vi.fn(async () => places.map((currentStep) => ({ currentStep }))),
        findMany: vi.fn(async () => waiting),
      },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'getSequence').mockResolvedValue({} as any);
    // No quiet hours or days off: a moved time is exactly the step's new day.
    vi.spyOn(svc, 'guardrailsFor').mockResolvedValue({ timeZone: 'UTC', skipDays: [] } as any);
    const saved = () => (tx.sequence.update.mock.calls[0] as any[])[0].data.steps as SequenceStep[];
    return { svc, tx, saved };
  }
  const draft = (text: string, id?: string) => ({ ...(id ? { id } : {}), actionType: 'sms' as const, delayMinutes: 60, messageTemplate: text });

  it('refuses a text with a detail we cannot fill in, saying which step and which name', async () => {
    const s = setup(seq('A'), []);
    const error = await s.svc.replaceSteps('org-1', 'seq-1', { steps: [draft('Hi {{firstName}}'), draft('Hi {{first_name}}')] }).catch((e) => e);
    expect(error).toBeInstanceOf(AppError);
    expect(error.message).toContain('Step 2: {{first_name}} is not a detail');
    expect(s.tx.sequence.update).not.toHaveBeenCalled();
  });

  it('keeps the ids it was given, gives new steps one, and a copied id a new one', async () => {
    const s = setup(seq('11111111-1111-4111-8111-111111111111'), []);
    await s.svc.replaceSteps('org-1', 'seq-1', {
      steps: [draft('one', '11111111-1111-4111-8111-111111111111'), draft('copy', '11111111-1111-4111-8111-111111111111'), draft('new')],
    });
    const ids = s.saved().map((x) => x.id);
    expect(ids[0]).toBe('11111111-1111-4111-8111-111111111111');
    expect(new Set(ids).size).toBe(3);
    expect(ids.every(Boolean)).toBe(true);
  });

  it('moves running and paused leads in one statement, under the organization lock', async () => {
    const s = setup(seq('A', 'B'), [2, 3]);
    // X put in front of A: a lead on B (2) is now on 3, and one in the close-out wait (3) on 4.
    await s.svc.replaceSteps('org-1', 'seq-1', { steps: [draft('x'), draft('a', 'A'), draft('b', 'B')] });
    expect(s.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(s.tx.$executeRaw).toHaveBeenCalledOnce();
    const [strings, ...values] = s.tx.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(strings.join('?')).toContain("status IN ('active', 'paused')");
    expect(JSON.stringify(values)).toContain('"values":[2,3,3,4]');
  });

  it('touches no lead when nobody moves', async () => {
    const s = setup(seq('A', 'B'), [1, 2]);
    await s.svc.replaceSteps('org-1', 'seq-1', { steps: [draft('a', 'A'), draft('b', 'B'), draft('c')] });
    expect(s.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

/** Bug 2026-12-23: a step's day changed in a live sequence, and the leads already in it kept the old day. */
describe('replaceSteps: leads already in the sequence follow the new days', () => {
  const DAY = 1440;
  const dayMs = DAY * 60_000;
  const at = (ms: number) => new Date(Date.now() + ms);
  const onDays = (...days: [string, number][]) => {
    let before = 0;
    return days.map(([id, d]) => {
      const s = { ...step(id), delayMinutes: (d - before) * DAY };
      before = d;
      return s;
    });
  };
  const asDrafts = (steps: SequenceStep[]) => steps.map((s) => ({ ...(s.id ? { id: s.id } : {}), actionType: s.actionType, delayMinutes: s.delayMinutes, messageTemplate: 'hi' }));
  function setup(stored: SequenceStep[], waiting: { id: string; currentStep: number; nextActionAt: Date }[]) {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', orgId: 'org-1', steps: stored, closeOutHours: 48 })), update: vi.fn(async () => ({})) },
      sequenceEnrollment: {
        groupBy: vi.fn(async () => waiting.map((w) => ({ currentStep: w.currentStep }))),
        findMany: vi.fn(async () => waiting.map((w) => ({ leadId: `lead-${w.id}`, ...w }))),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: waiting.length })) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'getSequence').mockResolvedValue({ id: 'seq-1' } as any);
    vi.spyOn(svc, 'guardrailsFor').mockResolvedValue({ timeZone: 'UTC', skipDays: [] } as any);
    /** The due times written, by enrolment id. */
    const written = () => {
      const out = new Map<string, Date>();
      for (const call of s.tx.$executeRaw.mock.calls as unknown as [TemplateStringsArray, ...unknown[]][]) {
        if (!call[0].join('?').includes('FROM (VALUES')) continue;
        const flat = JSON.stringify(call.slice(1));
        for (const m of flat.matchAll(/"values":\["([0-9a-z-]+)","([0-9T:.\-Z]+)"\]/g)) out.set(m[1], new Date(m[2]));
      }
      return out;
    };
    const s = { svc, tx, written };
    return s;
  }

  it('a call moved from Day 7 to Day 9 is two days later for a lead waiting for it', async () => {
    const due = at(5 * dayMs);
    const s = setup(onDays(['A', 2], ['B', 7]), [{ id: 'e1', currentStep: 2, nextActionAt: due }]);
    const out = await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 2], ['B', 9])) }, 'user-1');
    expect(out.rescheduled).toEqual({ moved: 1, now: 0 });
    expect(s.written().get('e1')?.getTime()).toBe(due.getTime() + 2 * dayMs);
    // The lead's history says the step moved, to when, and who saved it.
    const [{ data }] = s.tx.leadEvent.createMany.mock.calls[0] as unknown as [{ data: Record<string, unknown>[] }];
    expect(data).toEqual([
      expect.objectContaining({
        leadId: 'lead-e1',
        type: 'sequence_rescheduled',
        actorType: 'user',
        actorId: 'user-1',
        payload: { sequenceId: 'seq-1', enrollmentId: 'e1', step: 2, at: new Date(due.getTime() + 2 * dayMs).toISOString() },
      }),
    ]);
    // Leads mid-step (a call being placed, a retry) are not read at all.
    expect((s.tx.sequenceEnrollment.findMany.mock.calls[0] as any[])[0].where).toMatchObject({ lockedBy: null, attempts: 0 });
  });

  it('moving a step the lead already had leaves its next step on its day', async () => {
    // Step 1 from Day 2 to Day 3, step 2 still on Day 7: the lead that had step 1 keeps Day 7.
    const s = setup(onDays(['A', 2], ['B', 7]), [{ id: 'e1', currentStep: 2, nextActionAt: at(5 * dayMs) }]);
    const out = await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 3], ['B', 7])) });
    expect(out.rescheduled).toEqual({ moved: 0, now: 0 });
    expect(s.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('a step put in front of the one a lead waits for is due on its own day', async () => {
    // Waiting for the Day 7 call (due in 5 days, so today is Day 2); a Day 3 text added before it.
    const due = at(5 * dayMs);
    const s = setup(onDays(['A', 2], ['B', 7]), [{ id: 'e1', currentStep: 2, nextActionAt: due }]);
    const out = await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 2], ['X', 3], ['B', 7])).map((d, i) => (i === 1 ? { ...d, id: undefined } : d)) });
    expect(out.rescheduled).toEqual({ moved: 1, now: 0 });
    expect(s.written().get('e1')?.getTime()).toBe(due.getTime() - 4 * dayMs);
  });

  it('a removed step: the lead goes on with the next one, on that step\'s day', async () => {
    const due = at(5 * dayMs);
    const s = setup(onDays(['A', 2], ['B', 7], ['C', 9]), [{ id: 'e1', currentStep: 2, nextActionAt: due }]);
    await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 2], ['C', 9])) });
    expect(s.written().get('e1')?.getTime()).toBe(due.getTime() + 2 * dayMs);
  });

  it('a day that has already passed goes at the next allowed time, never in the past', async () => {
    // Today is Day 6 for this lead (the Day 7 step is due in an hour); the step is moved to Day 3.
    const s = setup(onDays(['A', 2], ['B', 7]), [{ id: 'e1', currentStep: 2, nextActionAt: at(3_600_000) }]);
    const before = Date.now();
    const out = await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 2], ['B', 3])) });
    expect(out.rescheduled).toEqual({ moved: 1, now: 1 });
    const t = s.written().get('e1')!.getTime();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThan(Date.now() + 1000);
  });

  it('every step still to come removed: the close-out wait decides, not a shift', async () => {
    const s = setup(onDays(['A', 2], ['B', 7]), [{ id: 'e1', currentStep: 2, nextActionAt: at(5 * dayMs) }]);
    const out = await s.svc.replaceSteps('org-1', 'seq-1', { steps: asDrafts(onDays(['A', 2])) });
    expect(out.rescheduled).toEqual({ moved: 0, now: 0 });
    expect(s.written().size).toBe(0);
  });
});

/** Bug 2026-12-23: deleting a running sequence left its leads in Follow-up with nothing running and no one told. */
describe('archiveSequence: the leads it stops go to Needs review', () => {
  function setup(live: { id: string; leadId: string; status: 'active' | 'paused' }[]) {
    const tx = {
      $executeRaw: vi.fn(async () => live.length),
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', orgId: 'org-1' })), update: vi.fn(async () => ({})) },
      sequenceEnrollment: {
        findMany: vi.fn(async () => live.map(({ id, status }) => ({ id, status }))),
        updateManyAndReturn: vi.fn(async () => live.map((e) => ({ id: e.id, orgId: 'org-1', leadId: e.leadId, sequenceId: 'seq-1', currentStep: 1 }))),
      },
      leadEvent: { createMany: vi.fn(async () => ({ count: live.length })) },
    };
    const prisma = { ...tx, $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
    return { svc: new FollowupService(prisma as any, {} as any, {} as any), tx };
  }

  it('flags each stopped lead once, with the reason, in the same transaction', async () => {
    const s = setup([
      { id: 'e1', leadId: 'l1', status: 'active' },
      { id: 'e2', leadId: 'l2', status: 'paused' },
    ]);
    expect(await s.svc.archiveSequence('org-1', 'seq-1')).toEqual({ archived: true, stoppedEnrollments: 2 });
    expect(s.tx.sequence.update).toHaveBeenCalledWith({ where: { id: 'seq-1' }, data: { status: 'archived' } });
    expect(s.tx.$executeRaw).toHaveBeenCalledOnce();
    const [sql, ...values] = s.tx.$executeRaw.mock.calls[0] as unknown as [TemplateStringsArray, ...unknown[]];
    expect(sql.join('?')).toContain('needs_review = true');
    expect(values).toContain(SEQUENCE_DELETED_REVIEW);
    expect(JSON.stringify(values)).toContain('l1');
    expect(JSON.stringify(values)).toContain('l2');
  });

  it('a sequence nobody is in is deleted without touching any lead', async () => {
    const s = setup([]);
    expect(await s.svc.archiveSequence('org-1', 'seq-1')).toEqual({ archived: true, stoppedEnrollments: 0 });
    expect(s.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('badPlaceholders (QA M-8)', () => {
  it('lets the details we fill in through, however they are spaced', () => {
    expect(badPlaceholders('Hi {{firstName}}, {{ brokerage }} here. Still looking in {{location}}?')).toEqual([]);
    expect(badPlaceholders('No placeholders at all.')).toEqual([]);
  });

  it('names an unknown {{name}} as it was typed, each once', () => {
    expect(badPlaceholders('Hi {{nope}} and {{nope}}, {{first_name}}')).toEqual(['{{nope}}', '{{first_name}}']);
  });

  it('names a single-brace {Name}, which would reach the lead as typed', () => {
    expect(badPlaceholders('Hi {Foo}, it is {{brokerage}}')).toEqual(['{Foo}']);
    expect(badPlaceholders('{First name} hello')).toEqual(['{First name}']);
  });

  it('the refusal names the step, the bad placeholder and what can be used', () => {
    const said = badPlaceholderMessage(2, ['{{nope}}']);
    expect(said).toContain('Step 2: {{nope}} is not a detail we can fill in');
    expect(said).toContain('{{firstName}}');
  });
});
