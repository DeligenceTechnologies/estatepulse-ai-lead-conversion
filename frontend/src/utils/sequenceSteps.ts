import type { StepDraft } from './sequencesApi';

/**
 * The checks the server makes on a follow-up sequence's steps (SequenceStepDto and ReplaceStepsDto
 * in backend/src/followup/dto/sequence.dto.ts), made on the page first. Saving an edited sequence
 * is two calls, details then steps, so a step the server refuses would leave the details saved and
 * the steps not; checking here first means neither is sent. Keep the numbers in step with the DTO.
 */
export const STEP_RULES = {
  maxSteps: 20,
  minDelayMinutes: 0,
  maxDelayMinutes: 525_600,
  maxSmsChars: 1600,
  /** The AI is given at most this much of a call's reason (CALL_CONTEXT_MAX_CHARS on the server). */
  maxPromptChars: 500,
  maxAttempts: 10,
} as const;

const chars = (n: number) => n.toLocaleString('en-US');

/** The lead details a text can use as {{name}}: MESSAGE_VARIABLES in backend/src/followup/journey.ts. */
export const MESSAGE_VARIABLES = ['firstName', 'lastName', 'fullName', 'brokerage', 'location', 'budget', 'bedrooms', 'timeline', 'financingStatus'] as const;

/** The {{names}} in a text that are not lead details we fill in (a typo like {{first_name}}), each once. */
export function unknownVariables(text: string): string[] {
  const known = new Set<string>(MESSAGE_VARIABLES);
  return [...new Set([...text.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]))].filter((name) => !known.has(name));
}

/**
 * Every placeholder in a text that would not be filled in, as typed, each once: an unknown {{name}}
 * (dropped from the text) and a single-brace {Name} (sent as typed). badPlaceholders in backend/src/followup/journey.ts.
 */
export function badPlaceholders(text: string): string[] {
  const double = unknownVariables(text).map((name) => `{{${name}}}`);
  const single = [...text.matchAll(/(^|[^{])(\{[^{}\n]*\})(?!\})/g)].map((m) => m[2]);
  return [...new Set([...double, ...single])];
}

/** What is wrong with one step, in words for the person editing it; null when it is fine. */
export function stepProblem(step: StepDraft): string | null {
  const delay = step.delayMinutes;
  if (!Number.isInteger(delay) || delay < STEP_RULES.minDelayMinutes) return 'Set how long to wait before this step, as a whole number.';
  if (delay > STEP_RULES.maxDelayMinutes) return 'A step can wait at most 365 days.';

  if (step.actionType === 'sms') {
    const text = (step.messageTemplate ?? '').trim();
    if (!text) return 'Write the text this step sends.';
    if (text.length > STEP_RULES.maxSmsChars) {
      return `Shorten the text to ${chars(STEP_RULES.maxSmsChars)} characters or fewer (it has ${chars(text.length)}).`;
    }
    const unknown = unknownVariables(text);
    if (unknown.length) {
      const names = unknown.map((v) => `{{${v}}}`).join(', ');
      return `${names} ${unknown.length === 1 ? 'isn’t a detail' : 'aren’t details'} we can fill in. Use the buttons under the message to add one.`;
    }
  } else if (step.actionType === 'voice') {
    const prompt = (step.voicePrompt ?? '').trim();
    if (prompt.length > STEP_RULES.maxPromptChars) {
      return `The AI reads at most ${chars(STEP_RULES.maxPromptChars)} characters of the reason for a call. Shorten it (it has ${chars(prompt.length)}).`;
    }
  } else {
    return 'Choose a text message or an AI call for this step.';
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
