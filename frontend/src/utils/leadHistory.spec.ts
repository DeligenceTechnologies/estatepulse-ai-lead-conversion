import { describe, expect, it } from 'vitest';
import { conditionSentence, historyItem, humanize, leadHistory, type HistoryItem, type LeadEventRow } from './leadHistory';

const ev = (over: Partial<LeadEventRow> = {}): LeadEventRow => ({
  id: 'ev1',
  type: 'step_sent',
  fromStatus: null,
  toStatus: null,
  reason: null,
  channel: 'sms',
  source: 'followup',
  actorType: 'system',
  actorId: null,
  callId: null,
  payload: { sequenceId: 's1', step: 2, stepId: 'st2', idempotencyKey: 'followup:e1:st2:try0', providerRef: 'msg-123' },
  createdAt: '2026-12-18T10:00:00Z',
  sequenceName: 'No-answer follow-up',
  ...over,
});

/** A fixed formatter, so the tests do not depend on the machine's time zone. */
const when = (iso: string) => `AT ${iso}`;
const row = (over: Partial<LeadEventRow> = {}) => historyItem(ev(over), when) as HistoryItem;

describe('step rows', () => {
  it('a sent text names its step and sequence, and is Done', () => {
    expect(row()).toMatchObject({ title: 'Text sent — step 2 of No-answer follow-up', outcome: 'done', channel: 'sms' });
  });

  it('a queued call reads as placed, without the "Call queued" note', () => {
    expect(row({ channel: 'voice', reason: 'Call queued', payload: { step: 1 }, sequenceName: null })).toMatchObject({
      title: 'AI call placed — step 1',
      detail: null,
      outcome: 'done',
    });
  });

  it('a strategy step is about the new-lead outreach, which has no step numbers', () => {
    expect(row({ source: 'strategy', payload: { stepId: 'a1' }, sequenceName: null }).title).toBe('Text sent — new-lead outreach');
    expect(row({ type: 'step_skipped', source: 'strategy', payload: { stepId: 'a1' }, sequenceName: null }).title).toBe('Outreach step skipped');
  });

  it('a skipped step says which, and why in words when the condition is known', () => {
    const r = row({
      type: 'step_skipped',
      payload: { step: 3, condition: { kind: 'lastCallMissed', met: false, lastCall: 'connected' } },
      reason: 'Only if the last call was not answered, and it was (connected)',
    });
    expect(r).toMatchObject({ title: 'Step 3 skipped — No-answer follow-up', outcome: 'skipped', detail: 'Skipped because the last call was answered.' });
  });

  it('a skipped step without a condition keeps the server reason', () => {
    expect(row({ type: 'step_skipped', payload: { step: 2 }, reason: 'The lead already got this step (the steps were reordered)' }).detail).toBe(
      'The lead already got this step (the steps were reordered)',
    );
  });

  it('held, failed and retried steps get their own badges', () => {
    expect(row({ type: 'step_held', reason: 'Daily limit of 3 texts reached' })).toMatchObject({ title: 'Text waiting — step 2 of No-answer follow-up', outcome: 'waiting', detail: 'Daily limit of 3 texts reached' });
    expect(row({ type: 'step_failed', channel: 'voice', reason: 'Telnyx unreachable' })).toMatchObject({ title: 'AI call failed — step 2 of No-answer follow-up', outcome: 'failed' });
    expect(row({ type: 'step_retry', channel: 'voice' })).toMatchObject({ title: 'AI call will be tried again — step 2 of No-answer follow-up', outcome: 'scheduled' });
  });

  it('the step claim is bookkeeping and never shown', () => {
    expect(historyItem(ev({ type: 'step_started' }), when)).toBeNull();
    expect(leadHistory([ev({ id: 'a', type: 'step_started' }), ev({ id: 'b' })], when).map((i) => i.id)).toEqual(['b']);
  });

  it('never shows the idempotency key or provider id', () => {
    const r = row();
    expect(JSON.stringify(r)).not.toContain('followup:e1');
    expect(JSON.stringify(r)).not.toContain('msg-123');
  });

  it('a queued call that was not placed is Cancelled', () => {
    expect(row({ type: 'call_dropped', channel: 'voice', reason: 'The lead left the sequence that queued it' })).toMatchObject({
      title: 'Queued AI call not placed',
      outcome: 'cancelled',
      detail: 'The lead left the sequence that queued it',
    });
  });
});

describe('condition wording', () => {
  it('says why a missed-call text went out, with how the call ended', () => {
    expect(conditionSentence({ kind: 'lastCallMissed', met: true, lastCall: 'voicemail' })).toBe('Sent because the last call was not answered (voicemail).');
  });

  it('a call that did not go through is not a missed call', () => {
    expect(conditionSentence({ kind: 'lastCallMissed', met: false, lastCall: 'failed' })).toBe(
      'Skipped because the last call did not go through, so there was no missed call to follow up.',
    );
  });

  it('no call ended yet, and the reply condition both ways', () => {
    expect(conditionSentence({ kind: 'lastCallMissed', met: false, lastCall: null })).toBe('Skipped because no call had ended yet.');
    expect(conditionSentence({ kind: 'noReply', met: true })).toBe('Sent because the lead had not replied.');
    expect(conditionSentence({ kind: 'noReply', met: false })).toBe('Skipped because the lead replied.');
  });

  it('nothing to say without a verdict', () => {
    expect(conditionSentence(undefined)).toBeNull();
    expect(conditionSentence({ kind: 'noReply' })).toBeNull();
  });

  it('a sent step shows its condition in place of the reason', () => {
    expect(row({ payload: { step: 2, condition: { kind: 'lastCallMissed', met: true, lastCall: 'no_answer' } } }).detail).toBe(
      'Sent because the last call was not answered (no answer).',
    );
  });
});

describe('sequence rows', () => {
  const life = (type: string, payload: object, over: Partial<LeadEventRow> = {}) => row({ type, channel: null, payload, ...over });

  it('starting, pausing, resuming and finishing', () => {
    expect(life('sequence_enrolled', { step: 1 })).toMatchObject({ title: 'Started No-answer follow-up', outcome: 'scheduled' });
    expect(life('sequence_enrolled', { step: 3, resumed: true }).title).toBe('Started No-answer follow-up, picking up at step 3');
    expect(life('sequence_paused', {})).toMatchObject({ title: 'No-answer follow-up paused', outcome: 'waiting' });
    expect(life('sequence_resumed', {})).toMatchObject({ title: 'No-answer follow-up resumed', outcome: 'scheduled' });
    expect(life('sequence_completed', { reasonCode: 'exhausted' })).toMatchObject({ title: 'No-answer follow-up finished', outcome: 'done', detail: 'Every step ran' });
  });

  it('a stop is Cancelled, Blocked for an opt-out, Failed after errors; a move reads as a move', () => {
    expect(life('sequence_stopped', { reasonCode: 'appointment_booked' })).toMatchObject({ outcome: 'cancelled', detail: 'Booked a meeting' });
    expect(life('sequence_stopped', { reasonCode: 'opted_out' })).toMatchObject({ outcome: 'blocked', detail: 'Opted out' });
    expect(life('sequence_stopped', { reasonCode: 'consent_revoked' }).outcome).toBe('blocked');
    expect(life('sequence_stopped', { reasonCode: 'failed' }).outcome).toBe('failed');
    expect(life('sequence_stopped', { reasonCode: 'moved_to_other_sequence' })).toMatchObject({ title: 'Moved to another sequence', outcome: 'info' });
  });

  it('a row from before reason codes keeps its reason, and an unnamed sequence still reads', () => {
    expect(life('sequence_stopped', { sequenceId: 's1' }, { reason: 'The lead talked on a call', sequenceName: null })).toMatchObject({
      title: 'Follow-up sequence stopped',
      outcome: 'cancelled',
      detail: 'The lead talked on a call',
    });
  });
});

describe('calls, callbacks and the rest', () => {
  it('how a call ended', () => {
    expect(row({ type: 'call_ended', channel: 'voice', payload: { disposition: 'voicemail' } })).toMatchObject({ title: 'Call not answered (voicemail)', outcome: 'info' });
    expect(row({ type: 'call_ended', channel: 'voice', payload: { disposition: 'connected', durationSeconds: 150 } })).toMatchObject({ title: 'AI call answered (3 min)', outcome: 'done' });
    expect(row({ type: 'call_ended', channel: 'voice', payload: { disposition: 'failed' } })).toMatchObject({ title: 'Call did not go through', outcome: 'failed' });
    expect(row({ type: 'call_ended', channel: 'voice', payload: { disposition: 'invalid_number' } }).outcome).toBe('failed');
  });

  it('a booked callback shows its time; missed and done callbacks', () => {
    expect(row({ type: 'callback_scheduled', channel: 'sms', payload: { at: '2026-12-22T22:00:00Z', spoken: 'Tuesday at 5 PM' } })).toMatchObject({
      title: 'Callback booked for AT 2026-12-22T22:00:00Z',
      outcome: 'scheduled',
    });
    expect(row({ type: 'callback_scheduled', payload: { spoken: 'Tuesday at 5 PM' } }).title).toBe('Callback booked for Tuesday at 5 PM');
    expect(row({ type: 'callback_missed', channel: 'voice', payload: { attempt: 2 } }).title).toBe('Callback not answered (try 2)');
    expect(row({ type: 'callback_done', channel: 'voice', payload: null }).outcome).toBe('done');
  });

  it('opt-outs are Blocked; status changes are Info', () => {
    expect(row({ type: 'opted_out', payload: null })).toMatchObject({ title: 'Opted out by text', outcome: 'blocked' });
    expect(row({ type: 'status_changed', channel: null, fromStatus: 'follow_up', toStatus: 'interested', payload: null })).toMatchObject({
      title: 'Status changed to Interested',
      outcome: 'info',
    });
  });

  it('an event the app has no words for still shows, from its type and reason', () => {
    expect(row({ type: 'brand_new_thing', channel: null, reason: 'Something happened', payload: null })).toMatchObject({
      title: 'Brand new thing',
      detail: 'Something happened',
      outcome: 'info',
    });
    expect(humanize('')).toBe('Event');
  });

  it('a very long reason is cut, and a junk payload is ignored', () => {
    const r = row({ type: 'step_failed', reason: 'x'.repeat(500), payload: 'not an object' });
    expect(r.detail?.length).toBeLessThanOrEqual(240);
    expect(r.title).toBe('Text failed — No-answer follow-up');
  });
});
