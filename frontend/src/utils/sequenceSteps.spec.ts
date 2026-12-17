import { describe, expect, it } from 'vitest';
import type { StepDraft } from './sequencesApi';
import { firstStepProblem, stepProblem } from './sequenceSteps';

const sms = (patch: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'sms', delayMinutes: 1440, messageTemplate: 'Hi {{firstName}}', ...patch });
const call = (patch: Partial<StepDraft> = {}): StepDraft => ({ actionType: 'voice', delayMinutes: 60, voicePrompt: 'Second try', ...patch });

describe('stepProblem', () => {
  it('refuses a text with a detail we cannot fill in, as the server does', () => {
    expect(stepProblem(sms({ messageTemplate: 'Hi {{ firstName }}, {{brokerage}} here about {{location}}' }))).toBeNull();
    expect(stepProblem(sms({ messageTemplate: 'Hi {{first_name}}' }))).toBe('{{first_name}} isn’t a detail we can fill in. Use the buttons under the message to add one.');
    expect(stepProblem(sms({ messageTemplate: 'Hi {{name}} from {{agent}}' }))).toMatch(/^\{\{name\}\}, \{\{agent\}\} aren’t details/);
  });

  it('passes steps the server takes', () => {
    expect(stepProblem(sms())).toBeNull();
    expect(stepProblem(call({ maxAttempts: 3 }))).toBeNull();
    expect(stepProblem(sms({ delayMinutes: 1 }))).toBeNull();
    expect(stepProblem(sms({ delayMinutes: 525_600 }))).toBeNull();
    // 0 is "right away".
    expect(stepProblem(sms({ delayMinutes: 0 }))).toBeNull();
  });

  it('refuses a negative wait, a fraction or more than a year', () => {
    expect(stepProblem(sms({ delayMinutes: -1 }))).toMatch(/whole number/);
    expect(stepProblem(sms({ delayMinutes: 1.5 }))).toMatch(/whole number/);
    expect(stepProblem(sms({ delayMinutes: Number.NaN }))).toMatch(/whole number/);
    expect(stepProblem(sms({ delayMinutes: 525_601 }))).toMatch(/at most 365 days/);
  });

  it('wants a message on a text, after trimming; a call needs no reason', () => {
    expect(stepProblem(sms({ messageTemplate: '   ' }))).toBe('Write the text this step sends.');
    expect(stepProblem(sms({ messageTemplate: null }))).toBe('Write the text this step sends.');
    expect(stepProblem(call({ voicePrompt: '' }))).toBeNull();
    expect(stepProblem(call({ voicePrompt: null }))).toBeNull();
    // A text step's empty call reason does not matter, and the other way round.
    expect(stepProblem(sms({ voicePrompt: '' }))).toBeNull();
    expect(stepProblem(call({ messageTemplate: '' }))).toBeNull();
  });

  it('caps the length the way the server does', () => {
    expect(stepProblem(sms({ messageTemplate: 'a'.repeat(1600) }))).toBeNull();
    expect(stepProblem(sms({ messageTemplate: 'a'.repeat(1601) }))).toMatch(/1,600 characters or fewer \(it has 1,601\)/);
    // The AI is only ever given the first 500 characters of a call's reason.
    expect(stepProblem(call({ voicePrompt: 'a'.repeat(500) }))).toBeNull();
    expect(stepProblem(call({ voicePrompt: 'a'.repeat(501) }))).toMatch(/at most 500 characters.*\(it has 501\)/);
  });

  it('keeps attempts between 1 and 10', () => {
    expect(stepProblem(call({ maxAttempts: 0 }))).toMatch(/from 1 to 10/);
    expect(stepProblem(call({ maxAttempts: 11 }))).toMatch(/from 1 to 10/);
  });
});

describe('firstStepProblem', () => {
  it('names the first bad step', () => {
    expect(firstStepProblem([sms(), call({ voicePrompt: '' }), sms({ messageTemplate: '' })])).toEqual({
      index: 2,
      message: 'Write the text this step sends.',
    });
    expect(firstStepProblem([sms(), call()])).toBeNull();
  });

  it('checks the list size', () => {
    expect(firstStepProblem([])?.index).toBe(-1);
    expect(firstStepProblem(Array.from({ length: 21 }, () => sms()))?.message).toMatch(/at most 20 steps/);
  });
});
