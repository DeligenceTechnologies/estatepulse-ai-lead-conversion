import { startLabel, type OutreachSummary } from './outreachApi';

/** What approving many held leads at once did (POST /v1/leads/review/approve). */
export interface ReviewApprovals {
  approved: number;
  /** Released at once, or (with `outreach`) queued on its batch. */
  released: number;
  /** Save without calling: approved and kept paused on purpose, now in Leads → Saved only. */
  saved?: number;
  held: Partial<Record<'DO_NOT_CONTACT' | 'NO_DIALABLE_PHONE' | 'COUNTRY_NOT_CONTACTED' | 'NOT_RELEASABLE', number>>;
  skipped: number;
  /** Scheduling on: the batch the leads were queued on, called now or at the chosen time. */
  outreach?: OutreachSummary;
  /** Put back into the live follow-up sequence for their situation (their sequence had been taken away). */
  rejoined?: number;
  /** Of those, joined paused (their outreach is paused). */
  rejoinedPaused?: number;
  /** Would have gone back into a sequence, but none is live for their situation. */
  noSequence?: number;
}

/**
 * Review flags whose Approve puts the lead back into the live sequence for its situation: its sequence
 * was taken away (deleted, a country, failing steps, none for what it said). The same texts as the
 * server's REJOIN_ON_APPROVE (backend/src/followup/followup.service.ts); keep them in step.
 */
const REJOIN_PREFIXES = [
  'Its follow-up sequence was deleted while it ran',
  'Talked, but no live follow-up sequence is for what they said',
  "Its follow-up stopped: the AI doesn't contact this number's country",
  'Follow-up stopped: a sequence step kept failing',
];

/** Said before Approve when some picked leads go back into a sequence rather than being called. */
export function rejoinLine(rejoining: number, picked: number): string {
  const who = rejoining === picked ? (picked === 1 ? 'This lead was' : 'These leads were') : `${rejoining} of them ${rejoining === 1 ? 'was' : 'were'}`;
  return `${who} in a follow-up sequence that ended without a decision: approving puts ${rejoining === 1 ? 'it' : 'them'} back in the live sequence for their situation, on its own days, instead of calling now. With no sequence for it, ${rejoining === 1 ? 'it is' : 'they are'} listed under Follow-ups → Not in a sequence.`;
}

/** Approving this lead puts it back into a follow-up sequence (when one is live for it). */
export const rejoinsOnApprove = (reasons: readonly string[] | null | undefined): boolean =>
  (reasons ?? []).some((r) => REJOIN_PREFIXES.some((p) => r.startsWith(p)));

const rejoinParts = (rejoined: number, paused: number, none: number): string[] => {
  const parts: string[] = [];
  if (rejoined > 0) {
    parts.push(`${leads(rejoined)} went back into the follow-up sequence for their situation.`);
    if (paused > 0) parts.push(`${leads(paused)} ${paused === 1 ? 'is' : 'are'} paused there until outreach is resumed.`);
  }
  if (none > 0) parts.push(`${leads(none)} ${none === 1 ? 'has' : 'have'} no live sequence for their situation: see Follow-ups → Not in a sequence.`);
  return parts;
};

/** The toast after approving one lead on its page. */
export function reviewApprovalMessage(r: { released: boolean; held: keyof ReviewApprovals['held'] | null; rejoined?: string; rejoinedPaused?: boolean; noSequence?: true }): {
  tone: 'success' | 'info';
  text: string;
} {
  if (r.rejoined) {
    return {
      tone: 'success',
      text: r.rejoinedPaused
        ? `Approved. Back in ${r.rejoined}, paused: nothing goes until outreach is resumed.`
        : `Approved. Back in ${r.rejoined}: its next step goes on its day.`,
    };
  }
  if (r.noSequence) return { tone: 'info', text: 'Approved, but no live sequence is for their situation. Add them to one from this page, or reach out yourself.' };
  if (r.released) return { tone: 'success', text: 'Approved. Outreach starts within a minute.' };
  if (r.held) return { tone: 'info', text: `Approved, but not contacted: ${HELD_TEXT[r.held]}.` };
  return { tone: 'success', text: 'Approved.' };
}

const HELD_TEXT: Record<keyof ReviewApprovals['held'], string> = {
  DO_NOT_CONTACT: 'asked not to be contacted',
  NO_DIALABLE_PHONE: 'no phone number that can be called',
  COUNTRY_NOT_CONTACTED: 'in a country your office does not contact',
  NOT_RELEASABLE: 'already contacted, closed, or texting with an agent',
};

const leads = (n: number) => `${n} ${n === 1 ? 'lead' : 'leads'}`;

/** The toast after "Approve" on All Leads → Needs review, in plain words. */
export function reviewApprovalsMessage(r: ReviewApprovals): string {
  if (r.approved === 0) return 'Nothing approved: those leads were already approved.';
  const parts = [`Approved ${leads(r.approved)}.`];
  if (r.saved !== undefined) {
    if (r.saved > 0) parts.push(`${leads(r.saved)} ${r.saved === 1 ? 'is' : 'are'} in Leads → Saved only. Nobody is called or texted until you start them.`);
    if (r.skipped > 0) parts.push(`${leads(r.skipped)} ${r.skipped === 1 ? 'was' : 'were'} already approved.`);
    return parts.join(' ');
  }
  const who = r.released === r.approved ? (r.approved === 1 ? 'it' : 'them') : leads(r.released);
  if (r.released > 0 && r.outreach?.mode === 'scheduled') parts.push(`Calls to ${who} start ${startLabel(r.outreach.startAt, r.outreach.timeZone)}.`);
  else if (r.released > 0 && r.outreach) parts.push(`Calls to ${who} start now, a few at a time.`);
  else if (r.released > 0) parts.push(`Outreach starts for ${who}.`);
  parts.push(...rejoinParts(r.rejoined ?? 0, r.rejoinedPaused ?? 0, r.noSequence ?? 0));
  const held = (Object.entries(r.held) as [keyof ReviewApprovals['held'], number][]).filter(([, n]) => n > 0);
  if (held.length) {
    const total = held.reduce((sum, [, n]) => sum + n, 0);
    parts.push(`${leads(total)} ${total === 1 ? 'stays' : 'stay'} paused (${held.map(([why, n]) => `${n} ${HELD_TEXT[why]}`).join(', ')}).`);
  }
  if (r.skipped > 0) parts.push(`${leads(r.skipped)} ${r.skipped === 1 ? 'was' : 'were'} already approved.`);
  return parts.join(' ');
}
