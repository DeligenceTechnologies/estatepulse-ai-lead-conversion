import { EnrollmentStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { ENROLLMENT_MOVES, STOP_REASON_TEXT, canMoveEnrollment, executionPhase, stopReasonText, type PhaseFacts, type PhaseInput } from './execution-state';

const NOW = new Date('2026-12-18T10:00:00Z');
const facts = (over: Partial<PhaseFacts> = {}): PhaseFacts => ({ stepCount: 4, lastInboundAt: null, chatQuietMinutes: 30, callbackAt: null, now: NOW, ...over });
const enrolment = (over: Partial<PhaseInput> = {}): PhaseInput => ({ status: EnrollmentStatus.active, currentStep: 2, lockedBy: null, stoppedReason: null, ...over });

describe('enrolment moves', () => {
  it('a live enrolment can pause, finish or stop; a paused one can go on or stop', () => {
    expect(canMoveEnrollment('active', 'paused')).toBe(true);
    expect(canMoveEnrollment('active', 'completed')).toBe(true);
    expect(canMoveEnrollment('active', 'stopped')).toBe(true);
    expect(canMoveEnrollment('paused', 'active')).toBe(true);
    expect(canMoveEnrollment('paused', 'stopped')).toBe(true);
  });

  it('refuses every other move: a paused one never completes, and an ended one never comes back to life', () => {
    expect(canMoveEnrollment('paused', 'completed')).toBe(false);
    for (const to of Object.values(EnrollmentStatus)) {
      expect(canMoveEnrollment('completed', to)).toBe(false);
      expect(canMoveEnrollment('stopped', to)).toBe(false);
    }
    expect(ENROLLMENT_MOVES.active).not.toContain('active');
  });
});

describe('execution phase', () => {
  it('running: scheduled, executing while a runner holds it, waiting after the last step', () => {
    expect(executionPhase(enrolment(), facts())).toBe('scheduled');
    expect(executionPhase(enrolment({ lockedBy: 'server-1' }), facts())).toBe('executing');
    expect(executionPhase(enrolment({ currentStep: 5 }), facts())).toBe('waiting_for_response');
  });

  it('a chat in progress: the lead texted within the quiet time', () => {
    expect(executionPhase(enrolment(), facts({ lastInboundAt: new Date(NOW.getTime() - 10 * 60_000) }))).toBe('conversation_active');
    expect(executionPhase(enrolment(), facts({ lastInboundAt: new Date(NOW.getTime() - 40 * 60_000) }))).toBe('scheduled');
    expect(executionPhase(enrolment(), facts({ lastInboundAt: new Date(NOW.getTime() - 60_000), chatQuietMinutes: 0 }))).toBe('scheduled');
  });

  it('stopped, by why', () => {
    const stopped = (stoppedReason: string) => enrolment({ status: EnrollmentStatus.stopped, stoppedReason });
    for (const r of ['opted_out', 'consent_revoked', 'number_not_allowed']) expect(executionPhase(stopped(r), facts())).toBe('suppressed');
    expect(executionPhase(stopped('failed'), facts())).toBe('failed');
    expect(executionPhase(stopped('lead_talked'), facts())).toBe('transferred');
    expect(executionPhase(stopped('moved_to_other_sequence'), facts())).toBe('transferred');
    expect(executionPhase(stopped('removed_by_user'), facts())).toBe('stopped');
  });

  it('a callback the lead asked for is pending until its time, then the stop reads as handed over', () => {
    const cb = enrolment({ status: EnrollmentStatus.stopped, stoppedReason: 'callback_requested' });
    expect(executionPhase(cb, facts({ callbackAt: new Date(NOW.getTime() + 3_600_000) }))).toBe('callback_pending');
    expect(executionPhase(cb, facts({ callbackAt: new Date(NOW.getTime() - 60_000) }))).toBe('transferred');
    expect(executionPhase(cb, facts())).toBe('transferred');
  });

  it('paused and completed read as they are', () => {
    expect(executionPhase(enrolment({ status: EnrollmentStatus.paused, lockedBy: 'x' }), facts())).toBe('paused');
    expect(executionPhase(enrolment({ status: EnrollmentStatus.completed }), facts())).toBe('completed');
  });

  it('a sequence that is gone has no step count: the phase does not guess the last step', () => {
    expect(executionPhase(enrolment({ currentStep: 9 }), facts({ stepCount: null }))).toBe('scheduled');
  });
});

describe('stop reasons in words', () => {
  it('every reason code the engine writes has a sentence', () => {
    const written = [
      'opted_out', 'consent_revoked', 'lead_merged', 'lead_talked', 'appointment_booked', 'number_not_allowed', 'not_reached',
      'callback_requested', 'moved_to_other_sequence', 'removed_by_user', 'sequence_archived', 'failed', 'exhausted', 'lead_responded',
      'outreach_paused', 'outreach_resumed', 'paused', 'no_time_zone', 'enrolled', 'resumed_where_it_left_off', 'added_by_hand', 'added_with_matching_leads',
    ];
    for (const code of written) expect(STOP_REASON_TEXT[code], code).toBeTruthy();
  });

  it('an unknown code still reads', () => {
    expect(stopReasonText('something_new')).toBe('something new');
  });
});
