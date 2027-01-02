import { describe, expect, it } from 'vitest';
import type { ApproveResult } from './fileImportApi';
import { approveMessage, mergeApprovals } from './importMapping';

const result = (approved: number, more: Partial<ApproveResult> = {}): ApproveResult => ({ approved, released: 0, held: [], skipped: [], ...more });
const launch = (queued: number) => ({ batchId: `b${queued}`, mode: 'now' as const, startAt: '2026-12-31T10:00:00Z', timeZone: 'UTC', queued });

describe('mergeApprovals', () => {
  it('counts every queued lead when 600 are approved in two requests', () => {
    const merged = mergeApprovals([result(500, { outreach: launch(500) }), result(100, { outreach: launch(100) })]);
    expect(merged.outreach?.queued).toBe(600);
    expect(approveMessage(merged)).toBe('Approved 600 leads. 600 leads are queued to call now, paced by your call limits.');
  });

  it('keeps the launch when one request had only held leads', () => {
    const held = [{ rowId: 'r', leadId: 'l', reason: 'NO_DIALABLE_PHONE' }];
    expect(mergeApprovals([result(1, { held }), result(100, { outreach: launch(100) })])).toMatchObject({ approved: 101, held, outreach: { queued: 100 } });
  });

  it('adds up leads saved without calling', () => {
    expect(approveMessage(mergeApprovals([result(500, { saved: 500 }), result(100, { saved: 90 })]))).toContain('590 leads are in Leads → Saved only');
  });

  it('leaves out saved and outreach when no request had them', () => {
    expect(mergeApprovals([result(2, { released: 2 })])).toEqual(result(2, { released: 2 }));
  });
});
