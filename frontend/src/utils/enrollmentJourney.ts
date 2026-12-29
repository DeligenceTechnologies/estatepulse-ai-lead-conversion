import { formatDate, formatDateTime } from '../lib/datetime';
import { relative } from './enrollmentList';
import { toFriendly } from './messageFields';
import { DAY } from './sequenceEditor';
import type { Enrollment, JourneyCloseOut, JourneyStep } from './sequencesApi';

/**
 * The words of a lead's step panel on the Follow-ups page (EnrollmentDrawer): each step's heading,
 * its condition, and what its side says (sent and when, why it was skipped, when it is due, or why
 * it waits). Kept out of the component so they can be tested on their own.
 */

/** "Day 2 · AI call": the builder's day, counted from the day the lead joined (Day 0). */
export const stepHeading = (s: Pick<JourneyStep, 'minute' | 'channel'>): string =>
  `Day ${Math.floor(s.minute / DAY)} · ${s.channel === 'voice' ? 'AI call' : 'Text'}`;

/** The builder's words for a step that only goes in one case. */
export const conditionLabel = (onlyIf: JourneyStep['onlyIf']): string | null =>
  onlyIf?.lastCallMissed ? 'Only if the call was missed' : onlyIf?.noReply ? 'Only if no reply yet' : null;

/** The text's wording with its fields as the builder shows them ({first name}), or what the call is about. */
export const stepPreview = (s: Pick<JourneyStep, 'channel' | 'text'>): string | null => {
  if (!s.text) return null;
  return s.channel === 'sms' ? toFriendly(s.text) : `About: ${s.text}`;
};

/** done/failed/skipped: it ran. current: the one it waits for. waiting: it waits for something to change. */
export type StepTone = 'done' | 'failed' | 'skipped' | 'current' | 'waiting' | 'upcoming' | 'muted';

export interface StepStatus {
  label: string;
  tone: StepTone;
  /** When it ran, or when it is due or expected. */
  when: string | null;
  /** Why: skipped, failed, or what it waits for. */
  detail: string | null;
}

const at = (iso: string | null): string | null => (iso ? formatDateTime(iso, { dateStyle: 'medium', timeStyle: 'short' }) : null);

/**
 * What a step's side says. The step the lead waits for says the same as the lead's status (blocked,
 * paused, the lead is texting, sending now), with the time it is due; a step still ahead, when it is
 * expected, which moves with quiet hours and days off, so it reads "About".
 */
export function stepStatus(
  s: JourneyStep,
  e: Pick<Enrollment, 'status' | 'phase' | 'blockedReason'>,
  now: number,
  /** Its sequence is switched off: nothing goes out, the lead waits where it is. */
  sequenceOff = false,
): StepStatus {
  switch (s.state) {
    case 'done':
      return { label: s.outcome ?? 'Done', tone: 'done', when: at(s.at), detail: s.detail };
    case 'failed':
      return { label: s.outcome ?? 'Failed', tone: 'failed', when: at(s.at), detail: s.detail };
    case 'skipped':
      return { label: s.outcome ?? 'Skipped', tone: 'skipped', when: at(s.at), detail: s.detail };
    case 'not_reached':
      return { label: s.outcome ?? 'Not sent', tone: 'muted', when: null, detail: s.detail ?? 'The sequence ended before this step.' };
    case 'upcoming': {
      // Behind a call still going: due at a known time, but it waits for the call to end.
      if (s.at && !s.estimated) return { label: 'Coming up', tone: 'upcoming', when: `Due ${at(s.at)} · ${relative(s.at, now)}`, detail: 'Sent once the call before it has ended.' };
      return { label: 'Coming up', tone: 'upcoming', when: s.at ? `About ${formatDate(s.at, { weekday: 'short', month: 'short', day: 'numeric' })}` : null, detail: null };
    }
    case 'current': {
      // A call that went out and is still going, or being tried again.
      if (s.outcome) return { label: s.outcome, tone: 'current', when: at(s.at), detail: s.detail };
      const due = s.at ? `Due ${at(s.at)} · ${relative(s.at, now)}` : null;
      if (e.status === 'paused') return { label: 'Paused', tone: 'waiting', when: due, detail: "Outreach is paused for this lead: this step goes once it's resumed." };
      if (sequenceOff) return { label: 'On hold', tone: 'waiting', when: due, detail: 'The sequence is switched off: this step goes once it is back on.' };
      if (e.phase === 'blocked') return { label: 'Blocked', tone: 'waiting', when: due, detail: e.blockedReason || "This step can't go out yet." };
      if (e.phase === 'executing') return { label: 'Sending now', tone: 'current', when: null, detail: null };
      if (e.phase === 'conversation_active') return { label: 'Waiting', tone: 'waiting', when: due, detail: 'The lead is texting: this step waits until the chat goes quiet.' };
      return { label: 'Next', tone: 'current', when: due, detail: null };
    }
  }
}

const waitText = (hours: number): string =>
  hours % 24 === 0 ? `${hours / 24} day${hours === 24 ? '' : 's'}` : `${hours} hour${hours === 1 ? '' : 's'}`;

/** The wait after the last step, and where it stands. */
export function closeOutStatus(c: JourneyCloseOut, now: number): { text: string; status: StepStatus } {
  const text = `After the last step it waits ${waitText(c.hours)} for an answer, then ${c.unresponsive ? 'marks them Unresponsive' : 'leaves them in Follow-up'}.`;
  switch (c.state) {
    case 'current':
      return { text, status: { label: 'Waiting for a reply', tone: 'current', when: c.at ? `Until ${at(c.at)} · ${relative(c.at, now)}` : null, detail: null } };
    case 'done':
      return { text, status: { label: 'Finished', tone: 'done', when: at(c.at), detail: null } };
    case 'not_reached':
      return { text, status: { label: 'Not reached', tone: 'muted', when: null, detail: null } };
    case 'upcoming':
      return { text, status: { label: 'Coming up', tone: 'upcoming', when: c.at ? `About ${formatDate(c.at, { weekday: 'short', month: 'short', day: 'numeric' })}` : null, detail: null } };
  }
}

/** How the lead got into the sequence, for the panel's "Joined" line. */
export const JOINED_BY: Record<string, string> = {
  auto: 'joined by itself',
  manual: 'added by hand',
  bulk: 'added with others',
};
