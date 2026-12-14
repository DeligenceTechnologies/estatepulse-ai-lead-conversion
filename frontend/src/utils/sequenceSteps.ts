import type { StepDraft } from './sequencesApi';

/**
 * The checks the server makes on a follow-up sequence's steps (SequenceStepDto and ReplaceStepsDto
 * in backend/src/followup/dto/sequence.dto.ts), made on the page first. Saving an edited sequence
 * is two calls, details then steps, so a step the server refuses would leave the details saved and
 * the steps not; checking here first means neither is sent. Keep the numbers in step with the DTO.
 */
export const STEP_RULES = {
  maxSteps: 20,
  minDelayMinutes: 1,
  maxDelayMinutes: 525_600,
  maxSmsChars: 1600,
  maxPromptChars: 2000,
  maxAttempts: 10,
} as const;

const chars = (n: number) => n.toLocaleString('en-US');

/** What is wrong with one step, in words for the person editing it; null when it is fine. */
export function stepProblem(step: StepDraft): string | null {
  const delay = step.delayMinutes;
  if (!Number.isInteger(delay)) return 'Set the wait before this step in whole minutes.';
  if (delay < STEP_RULES.minDelayMinutes) return 'Wait at least 1 minute before this step.';
  if (delay > STEP_RULES.maxDelayMinutes) return 'Wait at most 365 days (525,600 minutes) before this step.';

  if (step.actionType === 'sms') {
    const text = (step.messageTemplate ?? '').trim();
    if (!text) return 'Write the text this step sends.';
    if (text.length > STEP_RULES.maxSmsChars) {
      return `Shorten the text to ${chars(STEP_RULES.maxSmsChars)} characters or fewer (it has ${chars(text.length)}).`;
    }
  } else if (step.actionType === 'voice') {
    const prompt = (step.voicePrompt ?? '').trim();
    if (!prompt) return 'Say why the AI is calling on this step.';
    if (prompt.length > STEP_RULES.maxPromptChars) {
      return `Shorten the reason for the call to ${chars(STEP_RULES.maxPromptChars)} characters or fewer (it has ${chars(prompt.length)}).`;
    }
  } else {
    return 'Choose SMS or AI callback for this step.';
  }

  const attempts = step.maxAttempts;
  if (attempts !== undefined && !(Number.isInteger(attempts) && attempts >= 1 && attempts <= STEP_RULES.maxAttempts)) {
    return `Attempts must be a whole number from 1 to ${STEP_RULES.maxAttempts}.`;
  }
  return null;
}

/** The first thing to fix in a step list, with the step's position (0-based; -1 for the list itself); null when all is fine. */
export function firstStepProblem(steps: StepDraft[]): { index: number; message: string } | null {
  if (steps.length === 0) return { index: -1, message: 'Add at least one step.' };
  if (steps.length > STEP_RULES.maxSteps) return { index: -1, message: `A sequence can have at most ${STEP_RULES.maxSteps} steps.` };
  for (let i = 0; i < steps.length; i++) {
    const message = stepProblem(steps[i]);
    if (message) return { index: i, message };
  }
  return null;
}
