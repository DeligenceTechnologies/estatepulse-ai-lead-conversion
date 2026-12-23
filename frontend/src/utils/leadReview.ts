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
  const held = (Object.entries(r.held) as [keyof ReviewApprovals['held'], number][]).filter(([, n]) => n > 0);
  if (held.length) {
    const total = held.reduce((sum, [, n]) => sum + n, 0);
    parts.push(`${leads(total)} ${total === 1 ? 'stays' : 'stay'} paused (${held.map(([why, n]) => `${n} ${HELD_TEXT[why]}`).join(', ')}).`);
  }
  if (r.skipped > 0) parts.push(`${leads(r.skipped)} ${r.skipped === 1 ? 'was' : 'were'} already approved.`);
  return parts.join(' ');
}
