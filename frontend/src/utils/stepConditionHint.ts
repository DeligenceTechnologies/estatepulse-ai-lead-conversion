import type { StepChannel } from './journey';

/**
 * The line under a new-lead outreach step's "When" choice: what really happens to the step.
 * Each sentence is taken from the server (backend/src/telnyx/engine.service.ts, fireStep, and
 * backend/src/followup/journey.ts, unmetCondition):
 *
 * - The lead talked on the last call: every later step is skipped, whatever its choice.
 * - "Only if they didn't pick up the call": skipped when the call was answered, and also when the
 *   lead has texted since that call.
 * - "Only if they haven't texted back": skipped once the lead has texted.
 * - The lead has texted and the AI answers texts: a text step is skipped even on "Every time" (it
 *   would talk over the chat); a call step waits until the chat has been quiet for the step's own
 *   wait, 2 minutes at least (MIN_CHAT_QUIET_MS), and is then placed.
 * - The lead has texted and the AI does not answer texts: outreach to that lead pauses, so no
 *   later step runs (backend/src/telnyx/inbound-sms.service.ts, onHumanReply).
 */
export function stepConditionHint(o: {
  /** This step. */
  channel: StepChannel;
  /** The step right before it, which the choice is about. */
  previous: StepChannel;
  /** "Only if …" is chosen, not "Every time". */
  only: boolean;
  /** False when the office has "Let the AI answer texts from leads" off; null or true otherwise. */
  aiAnswersTexts?: boolean | null;
}): string {
  const text = o.channel === 'sms';
  const paused = 'If the lead texts back, outreach to them pauses.';
  if (o.previous === 'voice') {
    if (o.only) {
      const first = `${text ? 'Sent' : 'Placed'} only if they did not pick up the call before.`;
      return `${first} ${o.aiAnswersTexts === false ? paused : 'Skipped if they have texted you since that call.'}`;
    }
    const first = 'If they pick up, the AI talks to them and the later steps are skipped.';
    if (o.aiAnswersTexts === false) return `${first} ${paused}`;
    return `${first} ${text ? 'This text is also skipped once the lead has texted you.' : 'If the lead has texted, this call waits for the chat to go quiet.'}`;
  }
  if (o.aiAnswersTexts === false) return paused;
  if (o.only) return 'Skipped once the lead has texted you.';
  return text
    ? 'A text is skipped anyway once the lead has texted you, so it does not talk over the chat.'
    : 'If the lead has texted, this call waits until the chat has been quiet for this step’s wait (2 minutes at least), then goes ahead.';
}
