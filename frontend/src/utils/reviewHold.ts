/**
 * Needs review lists two kinds of lead. One waits for a person's decision: nothing texts or calls
 * it, and no sequence takes it in, until it is approved. The other is listed only so a person sees
 * it (a note): the AI can still contact it and it can still join a sequence.
 *
 * The same texts as the server's REVIEW_NOTES (backend/src/lead/review-hold.ts); keep them in step.
 * Any reason not listed here holds.
 */
const NOTE_PREFIXES = [
  'Talked, but no live follow-up sequence is for what they said',
  'Follow-up never reached them',
  'Its follow-up sequence was deleted while it ran',
  'No consent to text in force (Canada, CASL)',
];

const isNote = (reason: string): boolean => NOTE_PREFIXES.some((p) => reason.startsWith(p));

/** The lead waits for a person's decision: not texted or called until approved. */
export function reviewHolds(lead: { needsReview?: boolean | null; reviewReasons?: readonly string[] | null }): boolean {
  if (!lead.needsReview) return false;
  const reasons = lead.reviewReasons ?? [];
  return reasons.length === 0 || reasons.some((r) => !isNote(r));
}

/** The line over the reasons on the lead's page. */
export const reviewHeadline = (lead: { needsReview?: boolean | null; reviewReasons?: readonly string[] | null }): string =>
  reviewHolds(lead)
    ? 'Waiting for review — not called or texted until approved'
    : 'Listed for a look — the AI can still contact this lead. Approve to clear this note';
