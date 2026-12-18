/**
 * The lead details a follow-up text can carry. The server fills each {{key}} in per lead
 * (MESSAGE_VARIABLES in backend/src/followup/journey.ts); on screen a person reads and types
 * them as {First name}, so the message box shows the friendly form and saves the {{key}} form.
 */
export const MESSAGE_FIELDS = [
  { key: 'firstName', label: 'First name' },
  { key: 'lastName', label: 'Last name' },
  { key: 'fullName', label: 'Full name' },
  { key: 'brokerage', label: 'Brokerage' },
  { key: 'location', label: 'Area' },
  { key: 'budget', label: 'Budget' },
  { key: 'bedrooms', label: 'Bedrooms' },
  { key: 'timeline', label: 'Timeline' },
  { key: 'financingStatus', label: 'Financing' },
] as const;

/**
 * Offered as buttons under the message. A first name falls back to "there" and the brokerage is the
 * office's name, so those two are always filled; the area is left out when the lead has none.
 */
export const INSERT_FIELDS: ReadonlyArray<(typeof MESSAGE_FIELDS)[number]['key']> = ['firstName', 'brokerage', 'location'];

const norm = (label: string) => label.trim().replace(/\s+/g, ' ').toLowerCase();
const LABEL_OF = new Map<string, string>(MESSAGE_FIELDS.map((f) => [f.key, f.label]));
const KEY_OF = new Map<string, string>(MESSAGE_FIELDS.map((f) => [norm(f.label), f.key]));

export const fieldLabel = (key: string): string => LABEL_OF.get(key) ?? key;

/** A {Label} written with single braces, not part of a {{key}}. */
const FRIENDLY = /(^|[^{])\{([^{}\n]+)\}(?!\})/g;

/** "Hi {{firstName}}" → "Hi {First name}". A {{key}} we don't fill in stays as written, for the checks to name. */
export const toFriendly = (template: string): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/g, (whole, key: string) => (LABEL_OF.has(key) ? `{${LABEL_OF.get(key)}}` : whole));

/** "Hi {first name}" → "Hi {{firstName}}"; any other {words} stay as typed, for unknownFields to catch. */
export const fromFriendly = (text: string): string =>
  text.replace(FRIENDLY, (whole, before: string, label: string) => {
    const key = KEY_OF.get(norm(label));
    return key ? `${before}{{${key}}}` : whole;
  });

/** The {words} in a message that are not a detail we fill in, each once: they would go out as typed. */
export function unknownFields(template: string): string[] {
  const found = [...template.matchAll(FRIENDLY)].map((m) => m[2]).filter((label) => !KEY_OF.has(norm(label)));
  return [...new Set(found)];
}

/** The text with `token` put where the cursor was (or over the selection), and where the cursor goes next. */
export function insertAt(text: string, token: string, start: number, end: number): { text: string; caret: number } {
  const s = Math.max(0, Math.min(start, text.length));
  const e = Math.max(s, Math.min(end, text.length));
  // A space before the field when it would otherwise run into the word before.
  const pad = s > 0 && !/\s/.test(text[s - 1]) ? ' ' : '';
  const next = `${text.slice(0, s)}${pad}${token}${text.slice(e)}`;
  return { text: next, caret: s + pad.length + token.length };
}
