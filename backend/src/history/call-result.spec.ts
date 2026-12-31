import { describe, expect, it } from 'vitest';
import { CALL_RESULT_SQL, callResult } from './call-result';

const call = (status: string, disposition: string | null = null, handoffRequested = false) => ({ status, disposition, handoffRequested }) as any;

describe('how a call ended', () => {
  it('does not count voicemail as a talk, though the phone network calls it completed', () => {
    expect(callResult(call('completed', 'voicemail'))).toBe('voicemail');
    expect(callResult(call('completed', 'connected'))).toBe('talked');
    // An old call with no disposition: completed is all we know.
    expect(callResult(call('completed'))).toBe('talked');
  });

  it('reads the rest from the status and the disposition', () => {
    expect(callResult(call('in_progress'))).toBe('running');
    expect(callResult(call('queued'))).toBe('running');
    expect(callResult(call('failed'))).toBe('failed');
    expect(callResult(call('completed', 'invalid_number'))).toBe('failed');
    expect(callResult(call('no_answer'))).toBe('no_answer');
    expect(callResult(call('completed', 'busy'))).toBe('no_answer');
    expect(callResult(call('completed', 'rejected'))).toBe('no_answer');
    expect(callResult(call('completed', 'short'))).toBe('no_answer');
    expect(callResult(call('completed', 'connected', true))).toBe('handoff');
    // Voicemail wins over a handoff flag: nobody was there to ask for a person.
    expect(callResult(call('completed', 'voicemail', true))).toBe('voicemail');
  });

  it('has the same rules, in the same order, in its SQL form', () => {
    const sql = CALL_RESULT_SQL.sql.replace(/\s+/g, ' ');
    const order = ['running', 'failed', 'voicemail', 'no_answer', 'handoff', 'talked'].map((r) => sql.indexOf(`'${r}'`));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
