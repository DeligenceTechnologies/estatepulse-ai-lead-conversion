import { describe, expect, it } from 'vitest';
import type { StepDraft } from './sequencesApi';
import { firstStepProblem, stepProblem } from './sequenceSteps';

const sms = (patch: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Hi {{firstName}}', ...patch });
const call = (patch: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'voice', delayMinutes: 60, voicePrompt: 'Second try', ...patch });

describe('stepProblem', () => {
  it('passes steps the server takes', () => {
    expect(stepProblem(sms())).toBeNull();
    expect(stepProblem(call({ maxAttempts: 3 }))).toBeNull();
    expect(stepProblem(sms({ delayMinutes: 1 }))).toBeNull();
    expect(stepProblem(sms({ delayMinutes: 525_600 }))).toBeNull();
  });

  it('refuses a delay of 0, a fraction or more than a year', () => {
    expect(stepProblem(sms({ delayMinutes: 0 }))).toBe('Wait at least 1 minute before this step.');
    expect(stepProblem(sms({ delayMinutes: 1.5 }))).toMatch(/whole minutes/);
    expect(stepProblem(sms({ delayMinutes: Number.NaN }))).toMatch(/whole minutes/);
    expect(stepProblem(sms({ delayMinutes: 525_601 }))).toMatch(/at most 365 days/);
  });

  it('wants a message on a text and a reason on a call, after trimming', () => {
    expect(stepProblem(sms({ messageTemplate: '   ' }))).toBe('Write the text this step sends.');
    expect(stepProblem(sms({ messageTemplate: null }))).toBe('Write the text this step sends.');
    expect(stepProblem(call({ voicePrompt: '' }))).toBe('Say why the AI is calling on this step.');
    // A text step's empty call reason does not matter, and the other way round.
    expect(stepProblem(sms({ voicePrompt: '' }))).toBeNull();
    expect(stepProblem(call({ messageTemplate: '' }))).toBeNull();
  });

  it('caps the length the way the server does', () => {
    expect(stepProblem(sms({ messageTemplate: 'a'.repeat(1600) }))).toBeNull();
    expect(stepProblem(sms({ messageTemplate: 'a'.repeat(1601) }))).toMatch(/1,600 characters or fewer \(it has 1,601\)/);
    expect(stepProblem(call({ voicePrompt: 'a'.repeat(2001) }))).toMatch(/2,000 characters/);
  });

  it('keeps attempts between 1 and 10', () => {
    expect(stepProblem(call({ maxAttempts: 0 }))).toMatch(/from 1 to 10/);
    expect(stepProblem(call({ maxAttempts: 11 }))).toMatch(/from 1 to 10/);
  });
});

describe('firstStepProblem', () => {
  it('names the first bad step', () => {
    expect(firstStepProblem([sms(), call({ voicePrompt: '' }), sms({ delayMinutes: 0 })])).toEqual({
      index: 1,
      message: 'Say why the AI is calling on this step.',
    });
    expect(firstStepProblem([sms(), call()])).toBeNull();
  });

  it('checks the list size', () => {
    expect(firstStepProblem([])?.index).toBe(-1);
    expect(firstStepProblem(Array.from({ length: 21 }, () => sms()))?.message).toMatch(/at most 20 steps/);
  });
});
