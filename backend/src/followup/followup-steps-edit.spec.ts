import { describe, expect, it, vi } from 'vitest';
import { AppError } from '@/common/errors/app-error';
import { FollowupService, remapStep, type SequenceStep } from './followup.service';
import { unknownMessageVariables } from './journey';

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
  function setup(stored: SequenceStep[], places: number[]) {
    const tx = {
      $queryRaw: vi.fn(async () => []),
      $executeRaw: vi.fn(async () => 1),
      sequence: { findFirst: vi.fn(async () => ({ id: 'seq-1', orgId: 'org-1', steps: stored, closeOutHours: 48 })), update: vi.fn(async () => ({})) },
      sequenceEnrollment: { groupBy: vi.fn(async () => places.map((currentStep) => ({ currentStep }))) },
    };
    const prisma = { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) };
    const svc = new FollowupService(prisma as any, {} as any, {} as any);
    vi.spyOn(svc, 'getSequence').mockResolvedValue({} as any);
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
