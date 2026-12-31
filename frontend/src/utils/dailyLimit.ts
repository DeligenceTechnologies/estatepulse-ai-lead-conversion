/**
 * A daily limit in Contact rules (AI calls a day, texts a day), as the form holds it.
 *
 * The server stores one number per limit, and 0 means "no limit" (backend/src/followup/journey.ts:
 * limitSlot only holds a step when the limit is above 0). Typing 0 to stop calls therefore gave
 * unlimited calls. The form now takes 1 to 20 in the box and has a separate "No daily limit" box.
 * What is saved is unchanged: a ticked box is stored as 0, so the server and offices that already
 * have 0 saved are not affected.
 */
export interface DailyLimitField {
  /** "No daily limit" is ticked. */
  noLimit: boolean;
  /** The number in the box, used while the box is not ticked. */
  value: number;
}

export const DAILY_LIMIT_MIN = 1;
export const DAILY_LIMIT_MAX = 20;

/** The field for a stored limit: 0 shows the box ticked, with `fallback` waiting in the number box for when it is unticked. */
export const dailyLimitField = (stored: number, fallback: number): DailyLimitField =>
  stored === 0 ? { noLimit: true, value: fallback } : { noLimit: false, value: stored };

/** What is saved: 0 for "no daily limit", the number otherwise. */
export const dailyLimitStored = (field: DailyLimitField): number => (field.noLimit ? 0 : field.value);

/** The number counts only while the box is not ticked, and then 0 is not allowed. */
export const dailyLimitOk = (field: DailyLimitField): boolean =>
  field.noLimit || (Number.isInteger(field.value) && field.value >= DAILY_LIMIT_MIN && field.value <= DAILY_LIMIT_MAX);
