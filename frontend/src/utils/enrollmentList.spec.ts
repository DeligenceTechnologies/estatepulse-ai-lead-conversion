import { describe, expect, it } from 'vitest';
import {
  countByFilter,
  defaultFilter,
  inFilter,
  matchesSearch,
  phoneDisplay,
  progressOf,
  progressText,
  relative,
  sequenceOf,
  statusLine,
} from './enrollmentList';
import type { Enrollment } from './sequencesApi';

const row = (over: Partial<Enrollment> = {}): Enrollment => ({
  id: 'e1',
  leadId: 'l1',
  leadName: 'Maya Patel',
  leadPhone: '+12899174129',
  temperature: null,
  sequenceCode: 'cold',
  sequenceName: 'Cold leads',
  currentStep: 1,
  awaitingReply: false,
  status: 'active',
  nextActionAt: null,
  enrolledAt: '2026-12-01T00:00:00Z',
  stoppedReason: null,
  lastError: null,
  enrolledBy: 'auto',
  ...over,
});

const NOW = Date.parse('2026-12-15T10:00:00Z');

describe('progress', () => {
  it('a finished lead whose step pointer is one past the end reads as done, not "Step 2 of 1"', () => {
    const p = progressOf(row({ status: 'completed', currentStep: 2 }), 1);
    expect(p).toEqual({ done: 1, total: 1 });
    expect(progressText(p)).toBe('1 of 1 done');
  });

  it('a stopped lead counts only the steps behind it, and never more than the sequence has', () => {
    expect(progressOf(row({ status: 'stopped', currentStep: 2 }), 3)).toEqual({ done: 1, total: 3 });
    // The sequence was edited shorter after the lead stopped.
    expect(progressOf(row({ status: 'stopped', currentStep: 5 }), 2)).toEqual({ done: 2, total: 2 });
  });

  it('waiting out the close-out is past every step', () => {
    expect(progressText(progressOf(row({ currentStep: 4, awaitingReply: true }), 3))).toBe('All 3 done');
  });

  it('a running lead on its first step has nothing done yet', () => {
    expect(progressText(progressOf(row({ currentStep: 1 }), 4))).toBe('0 of 4 done');
  });

  it('without its sequence it still says how many steps are behind the lead', () => {
    expect(progressText(progressOf(row({ currentStep: 3 }), null))).toBe('2 steps done');
  });
});

describe('status line', () => {
  it('running: which step comes next, and when', () => {
    const l = statusLine(row({ currentStep: 2, nextActionAt: '2026-12-15T13:00:00Z' }), NOW);
    expect(l).toMatchObject({ label: 'Running', tone: 'active', detail: 'Step 2 in 3h' });
  });

  it('every step sent: waiting for a reply until the close-out', () => {
    const l = statusLine(row({ currentStep: 4, awaitingReply: true, nextActionAt: '2026-12-17T10:00:00Z' }), NOW);
    expect(l).toMatchObject({ label: 'Waiting for reply', tone: 'waiting', detail: 'All sent · closes in 2 days' });
  });

  it('stopped: the reason in words, opted out marked, the last error on hover', () => {
    expect(statusLine(row({ status: 'stopped', stoppedReason: 'lead_talked' }), NOW).detail).toBe('Talked to the AI');
    const out = statusLine(row({ status: 'stopped', stoppedReason: 'opted_out', lastError: 'STOP' }), NOW);
    expect(out).toMatchObject({ detail: 'Opted out', optedOut: true, title: 'STOP' });
  });

  it('finished and paused have their own words', () => {
    expect(statusLine(row({ status: 'completed' }), NOW)).toMatchObject({ label: 'Finished', detail: 'Every step done' });
    expect(statusLine(row({ status: 'paused' }), NOW)).toMatchObject({ label: 'Paused', detail: 'Outreach is paused for this lead' });
  });

  it('the server phase: texting, sending now, waiting for a reply', () => {
    const next = '2026-12-15T13:00:00Z';
    expect(statusLine(row({ phase: 'conversation_active', nextActionAt: next }), NOW)).toMatchObject({
      label: 'Lead is texting',
      tone: 'paused',
      detail: 'Next step waits until the chat goes quiet',
    });
    expect(statusLine(row({ phase: 'executing' }), NOW)).toMatchObject({ label: 'Running', tone: 'active', detail: 'Sending now' });
    expect(statusLine(row({ phase: 'waiting_for_response', nextActionAt: next }), NOW)).toMatchObject({ label: 'Waiting for reply', detail: 'All sent · closes in 3h' });
    // A sequence switched off still reads On hold, whatever the phase.
    expect(statusLine(row({ phase: 'conversation_active' }), NOW, true).label).toBe('On hold');
  });

  it('a stopped lead with a callback still ahead reads Callback booked, with when', () => {
    expect(statusLine(row({ status: 'stopped', stoppedReason: 'callback_requested', phase: 'callback_pending', callbackAt: '2026-12-15T10:05:00Z' }), NOW)).toMatchObject({
      label: 'Callback booked',
      tone: 'waiting',
      detail: 'Calls in 5 min',
    });
    expect(statusLine(row({ status: 'stopped', phase: 'callback_pending', callbackAt: '2026-12-15T09:59:00Z' }), NOW).detail).toBe('Calling now');
    expect(statusLine(row({ status: 'stopped', phase: 'callback_pending', callbackAt: null }), NOW).detail).toBe('A callback is set');
  });

  it('moved, opted out and failed stops', () => {
    expect(statusLine(row({ status: 'stopped', stoppedReason: 'moved_to_other_sequence', phase: 'transferred' }), NOW)).toMatchObject({
      tone: 'stopped',
      detail: 'Moved to another sequence',
    });
    expect(statusLine(row({ status: 'stopped', stoppedReason: 'opted_out', phase: 'suppressed' }), NOW)).toMatchObject({ detail: 'Opted out', optedOut: true });
    expect(statusLine(row({ status: 'stopped', stoppedReason: 'failed', phase: 'failed', lastError: 'boom' }), NOW)).toMatchObject({
      tone: 'stopped',
      detail: 'Stopped after repeated errors — needs a person',
      title: 'boom',
    });
  });

  it('without a phase (an older server) nothing changes', () => {
    expect(statusLine(row({ currentStep: 2, nextActionAt: '2026-12-15T13:00:00Z', phase: undefined }), NOW).detail).toBe('Step 2 in 3h');
  });

  it('the countdown keeps its old rounding', () => {
    expect(relative('2026-12-15T10:00:30Z', NOW)).toBe('in 1 min');
    expect(relative('2026-12-15T09:59:00Z', NOW)).toBe('due now');
    expect(relative(null, NOW)).toBe('—');
  });
});

describe('tabs and search', () => {
  const rows = [row({ status: 'active' }), row({ status: 'paused' }), row({ status: 'completed' }), row({ status: 'stopped' }), row({ status: 'stopped' })];

  it('counts each tab; in progress is running and paused together', () => {
    expect(countByFilter(rows)).toEqual({ open: 2, finished: 1, stopped: 2, all: 5 });
    expect(rows.filter((r) => inFilter(r, 'open')).map((r) => r.status)).toEqual(['active', 'paused']);
  });

  it('opens on in progress when there is any, otherwise on everything', () => {
    expect(defaultFilter(countByFilter(rows))).toBe('open');
    expect(defaultFilter(countByFilter([row({ status: 'stopped' })]))).toBe('all');
    expect(defaultFilter(countByFilter([]))).toBe('all');
  });

  it('finds by name, sequence or phone digits however they are typed', () => {
    const r = row();
    expect(matchesSearch(r, '')).toBe(true);
    expect(matchesSearch(r, 'maya')).toBe(true);
    expect(matchesSearch(r, 'cold')).toBe(true);
    expect(matchesSearch(r, '289 917')).toBe(true);
    expect(matchesSearch(r, '+1 (289) 917-4129')).toBe(true);
    expect(matchesSearch(r, 'jordan')).toBe(false);
    // Two digits are too few to mean a phone number.
    expect(matchesSearch(r, '12')).toBe(false);
  });
});

describe('phone and sequence', () => {
  it('formats a number it can read and leaves the rest as they came', () => {
    expect(phoneDisplay('+12899174129')).toBe('+1 289 917 4129');
    expect(phoneDisplay('12345')).toBe('12345');
    expect(phoneDisplay(null)).toBe('');
  });

  it('marks a row whose sequence was deleted, or is switched off', () => {
    const byCode = new Map([
      ['cold', { status: 'active' as const, steps: [{}, {}] as never[] }],
      ['old', { status: 'archived' as const, steps: [{}] as never[] }],
      ['held', { status: 'inactive' as const, steps: [{}] as never[] }],
    ]);
    expect(sequenceOf(row({ sequenceCode: 'cold' }), byCode)).toEqual({ total: 2, deleted: false, off: false });
    expect(sequenceOf(row({ sequenceCode: 'old' }), byCode)).toEqual({ total: 1, deleted: true, off: false });
    expect(sequenceOf(row({ sequenceCode: 'held' }), byCode)).toEqual({ total: 1, deleted: false, off: true });
    expect(sequenceOf(row({ sequenceCode: null }), byCode)).toEqual({ total: null, deleted: true, off: false });
  });

  it('a running row of a sequence that is switched off reads On hold, not due', () => {
    const line = statusLine({ status: 'active', currentStep: 2, awaitingReply: false, nextActionAt: '2026-01-01T00:00:00Z', stoppedReason: null, lastError: null }, Date.parse('2026-01-02T00:00:00Z'), true);
    expect(line).toEqual({ label: 'On hold', tone: 'paused', detail: 'The sequence is switched off' });
  });
});
