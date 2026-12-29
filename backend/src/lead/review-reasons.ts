/** Written on a lead whose phone could not be parsed. */
export const PHONE_UNPARSED_REASON = 'Phone number could not be parsed — this lead must not be auto-dialled';
/** Written on a lead that came with an email but no phone: the AI calls and texts, so nothing can start until someone adds one. */
export const NO_PHONE_REASON = 'No phone number — add one with its country code (e.g. +1) to start outreach';
/** Starts the reason written on an imported lead that came without a name. */
const NO_NAME_REASON_PREFIX = 'No name in ';

/** The lead as it is now, which is what a stored reason is checked against. */
export interface ReviewFacts {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  phoneValid: boolean;
  reviewReasons: string[];
}

/**
 * One undialable number collects a reason from every check it fails — the column validator, the
 * row builder, the importer — so a lead can carry three sentences saying the same thing. They
 * collapse into one of these, said once and said short.
 */
export const PHONE_NO_CODE_REASON = 'Phone has no country code (e.g. +1) — it cannot be dialed';
export const PHONE_UNREADABLE_REASON = 'Phone number cannot be read — it cannot be dialed';
/** Too few digits to be anyone's number ("12345"): a country code would not help, so it is not asked for (QA L-13). */
export const PHONE_TOO_SHORT_REASON = 'Phone number is too short to be a real number — correct it before it can be dialed';
/** The shortest national number that can be dialed with a country code put in front. */
const MIN_PHONE_DIGITS = 7;

/**
 * Left on a lead held for review when an agent corrects its phone and that was the only reason
 * it was held: the hold stays until a person approves it, so outreach never starts from an edit.
 */
export const PHONE_CORRECTED_REASON = 'Phone number was corrected by hand — approve to start outreach';

/** Every wording the pipeline uses for "this number is no good": the validator's, and the importer's. */
export const isPhoneReason = (r: string): boolean => r === PHONE_UNPARSED_REASON || r.startsWith('Phone: ');

/**
 * A review reason is written once, when a lead arrives, and never looked at again — so a reason
 * about the lead's own data goes stale the moment that data is corrected at the source. These
 * are the ones that can be checked against the lead as it is now.
 *
 * Not here on purpose: a do-not-contact note (dncStatus never goes back to false by itself, and
 * warning too much about contacting someone errs the safe way) and a possible-duplicate note
 * (confirming it needs a query, which a read of a list cannot afford).
 */
const CONTRADICTED: { matches: (reason: string) => boolean; stale: (lead: ReviewFacts) => boolean }[] = [
  // Corrected at the source and synced, or the number was taken out altogether.
  { matches: isPhoneReason, stale: (l) => l.phoneValid || !l.phone },
  // A phone that can be dialed was added since. One without its country code is still a reason, said as one (below).
  { matches: (r) => r === NO_PHONE_REASON, stale: (l) => l.phoneValid },
  // A later sync filled the name in. Matches the sheet approval's own rule (sheet-review.service).
  { matches: (r) => r.startsWith(NO_NAME_REASON_PREFIX), stale: (l) => Boolean(l.firstName ?? l.lastName) },
];

/** The stored reasons minus the ones the lead's current values disprove, each said once. */
export const liveReviewReasons = (lead: ReviewFacts): string[] => {
  const live = lead.reviewReasons.filter((r) => !CONTRADICTED.some((c) => c.matches(r) && c.stale(lead)));
  // "No phone" on a lead that has one now (not dialable): the number's own problem is the reason.
  const hasPhone = Boolean(lead.phone?.trim());
  const aboutPhone = (r: string) => isPhoneReason(r) || (hasPhone && r === NO_PHONE_REASON);
  const phone = live.filter(aboutPhone);
  if (phone.length === 0) return live;
  // Which of the two it is: what the validator said, or failing that the number itself — no
  // leading "+" is the missing-code case, the same test the import makes (transforms.ts).
  const noCode = phone.some((r) => r.includes('no country code')) || !lead.phone?.trim().startsWith('+');
  const digits = (lead.phone ?? '').replace(/\D/g, '').length;
  const tooShort = digits > 0 && digits < MIN_PHONE_DIGITS;
  const one = tooShort ? PHONE_TOO_SHORT_REASON : noCode ? PHONE_NO_CODE_REASON : PHONE_UNREADABLE_REASON;
  return live.flatMap((r) => (!aboutPhone(r) ? [r] : r === phone[0] ? [one] : []));
};
