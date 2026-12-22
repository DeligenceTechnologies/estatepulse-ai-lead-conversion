/** What approving many held leads at once did (POST /v1/leads/review/approve). */
export interface ReviewApprovals {
  approved: number;
  released: number;
  held: Partial<Record<'DO_NOT_CONTACT' | 'NO_DIALABLE_PHONE' | 'COUNTRY_NOT_CONTACTED' | 'NOT_RELEASABLE', number>>;
  skipped: number;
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
  if (r.released > 0) parts.push(`Outreach starts for ${r.released === r.approved ? (r.approved === 1 ? 'it' : 'them') : leads(r.released)}.`);
  const held = (Object.entries(r.held) as [keyof ReviewApprovals['held'], number][]).filter(([, n]) => n > 0);
  if (held.length) {
    const total = held.reduce((sum, [, n]) => sum + n, 0);
    parts.push(`${leads(total)} ${total === 1 ? 'stays' : 'stay'} paused (${held.map(([why, n]) => `${n} ${HELD_TEXT[why]}`).join(', ')}).`);
  }
  if (r.skipped > 0) parts.push(`${leads(r.skipped)} ${r.skipped === 1 ? 'was' : 'were'} already approved.`);
  return parts.join(' ');
}
