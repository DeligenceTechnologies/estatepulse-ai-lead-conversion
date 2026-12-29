import { describe, expect, it } from 'vitest';
import { closeOutStatus, conditionLabel, stepHeading, stepPreview, stepStatus } from './enrollmentJourney';
import type { JourneyStep } from './sequencesApi';

const NOW = Date.parse('2026-12-23T08:00:00Z');
const step = (o: Partial<JourneyStep> = {}): JourneyStep => ({
  index: 2,
  id: 's2',
  channel: 'voice',
  minute: 2 * 1440,
  onlyIf: null,
  text: 'Checking in about the listing',
  state: 'current',
  outcome: null,
  detail: null,
  at: '2026-12-25T07:00:00Z',
  estimated: false,
  ...o,
});
const running = { status: 'active', phase: 'scheduled' as const, blockedReason: null };

describe('a step in the panel', () => {
  it('reads as the builder does: its day, its channel, its condition, its wording with friendly fields', () => {
    expect(stepHeading(step())).toBe('Day 2 · AI call');
    expect(stepHeading(step({ channel: 'sms', minute: 2 * 1440 + 5 }))).toBe('Day 2 · Text');
    expect(conditionLabel({ lastCallMissed: true })).toBe('Only if the call was missed');
    expect(conditionLabel({ noReply: true })).toBe('Only if no reply yet');
    expect(conditionLabel(null)).toBeNull();
    expect(stepPreview(step({ channel: 'sms', text: 'Hi {{firstName}}, still looking?' }))).toBe('Hi {First name}, still looking?');
    expect(stepPreview(step())).toBe('About: Checking in about the listing');
  });

  it('a step that ran says how it went and why', () => {
    expect(stepStatus(step({ state: 'done', outcome: 'No answer' }), running, NOW)).toMatchObject({ label: 'No answer', tone: 'done' });
    expect(stepStatus(step({ state: 'skipped', outcome: 'Skipped', detail: 'The last call was answered' }), running, NOW)).toMatchObject({ tone: 'skipped', detail: 'The last call was answered' });
    expect(stepStatus(step({ state: 'failed', outcome: 'Call not placed', detail: 'opted out' }), running, NOW)).toMatchObject({ label: 'Call not placed', tone: 'failed' });
    expect(stepStatus(step({ state: 'not_reached' }), running, NOW)).toMatchObject({ label: 'Not sent', tone: 'muted', detail: 'The sequence ended before this step.' });
  });

  it('the step it waits for says when it is due, or why it waits, as the lead\'s status does', () => {
    const next = stepStatus(step(), running, NOW);
    expect(next).toMatchObject({ label: 'Next', tone: 'current' });
    expect(next.when).toMatch(/^Due .* · in 47h$/);
    expect(stepStatus(step(), { status: 'active', phase: 'blocked', blockedReason: 'Waiting for the AI assistant' }, NOW)).toMatchObject({
      label: 'Blocked',
      tone: 'waiting',
      detail: 'Waiting for the AI assistant',
    });
    expect(stepStatus(step(), { status: 'paused', phase: 'paused', blockedReason: null }, NOW)).toMatchObject({ label: 'Paused', tone: 'waiting' });
    expect(stepStatus(step(), running, NOW, true)).toMatchObject({ label: 'On hold', tone: 'waiting' });
    expect(stepStatus(step(), { status: 'active', phase: 'conversation_active', blockedReason: null }, NOW).detail).toMatch(/texting/);
    // A call already out: how it is going, not "due".
    expect(stepStatus(step({ outcome: 'Call queued' }), running, NOW)).toMatchObject({ label: 'Call queued', tone: 'current' });
  });

  it('a step still ahead is expected "About" a day, since quiet hours and days off can move it', () => {
    expect(stepStatus(step({ state: 'upcoming', estimated: true }), running, NOW).when).toMatch(/^About /);
    expect(stepStatus(step({ state: 'upcoming', at: null }), running, NOW).when).toBeNull();
    // Due already, but behind a call still going.
    expect(stepStatus(step({ state: 'upcoming', estimated: false }), running, NOW)).toMatchObject({ detail: 'Sent once the call before it has ended.' });
  });

  it('the wait after the last step says how long, and what then', () => {
    const c = closeOutStatus({ state: 'current', at: '2026-12-26T08:00:00Z', hours: 48, unresponsive: true }, NOW);
    expect(c.text).toBe('After the last step it waits 2 days for an answer, then marks them Unresponsive.');
    expect(c.status).toMatchObject({ label: 'Waiting for a reply', tone: 'current' });
    expect(closeOutStatus({ state: 'upcoming', at: null, hours: 30, unresponsive: false }, NOW).text).toBe(
      'After the last step it waits 30 hours for an answer, then leaves them in Follow-up.',
    );
    expect(closeOutStatus({ state: 'not_reached', at: null, hours: 24, unresponsive: true }, NOW).status.tone).toBe('muted');
  });
});
