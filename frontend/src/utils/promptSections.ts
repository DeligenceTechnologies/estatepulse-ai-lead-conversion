/**
 * Sections the server writes into the agent's prompt when a switch is turned on
 * and takes out when it is turned off (backend: calendar/booking/booking-prompt.ts
 * and telnyx/sms/sms-prompt.ts). Each sits between a start and an end marker.
 * Sections from before the rename say "EstatePulse" instead of "RealtyVA".
 */
export interface PromptSection {
  start: RegExp;
  end: RegExp;
}

export const BOOKING_SECTION: PromptSection = {
  start: /\[(?:RealtyVA|EstatePulse): appointment booking\b[^\]\n]*\]/,
  end: /\[End of (?:RealtyVA|EstatePulse) appointment booking\]/,
};

export const SMS_SECTION: PromptSection = {
  start: /\[(?:RealtyVA|EstatePulse): text conversations\b[^\]\n]*\]/,
  end: /\[End of (?:RealtyVA|EstatePulse) text conversations\]/,
};

/** Where the section is in `text`, end marker included; a section missing its end runs to the end of the text. */
function locate(text: string, section: PromptSection): { from: number; to: number } | null {
  const start = section.start.exec(text);
  if (!start) return null;
  const rest = text.slice(start.index);
  const end = section.end.exec(rest);
  return { from: start.index, to: end ? start.index + end.index + end[0].length : text.length };
}

/** The section's text as it stands in `text`, or null when it has none. */
export function sectionOf(text: string, section: PromptSection): string | null {
  const at = locate(text, section);
  return at ? text.slice(at.from, at.to) : null;
}

/** `text` without the section, joined the way the server joins it. */
export function withoutSection(text: string, section: PromptSection): string {
  const at = locate(text, section);
  if (!at) return text;
  const before = text.slice(0, at.from).replace(/\n{1,2}$/, '');
  const after = text.slice(at.to).replace(/^\n/, '');
  const rest = after ? `${before}\n${after}` : before;
  // Every copy, as the server does: an assistant can hold a section twice (backend: telnyx/prompt-markers.spec.ts).
  return locate(rest, section) ? withoutSection(rest, section) : rest;
}

/**
 * The owner's prompt with the section made the same as in `source` (the
 * agent's prompt as the server now holds it): replaced where it stands, added
 * at the end, or taken out when `source` has none. The rest of the owner's
 * prompt, saved or not, is left as it is.
 */
export function withSectionFrom(text: string, source: string, section: PromptSection): string {
  const fresh = sectionOf(source, section);
  if (fresh === null) return withoutSection(text, section);
  const at = locate(text, section);
  if (at) return `${text.slice(0, at.from)}${fresh}${withoutSection(text.slice(at.to), section)}`;
  const base = text.replace(/\s+$/, '');
  return base ? `${base}\n\n${fresh}` : fresh;
}

/** The path of the lead-details URL RealtyVA sets on the agent while it answers texts (backend: ASSISTANT_VARIABLES_PATH). */
const APP_VARIABLES_PATH = '/webhooks/telnyx/assistant-variables';

/** True for RealtyVA's own lead-details URL, which only belongs on the agent while it answers texts. */
export const isAppVariablesUrl = (url: string): boolean => url.trim().replace(/\/+$/, '').endsWith(APP_VARIABLES_PATH);

/**
 * The prompt to save, built from the switches as they are now rather than from
 * the copy that was loaded: a section whose switch is off is taken out, so a
 * save never puts back what turning it off removed. A switch that is on needs
 * nothing here (the server writes its section on every save), and one whose
 * state is unknown (null) leaves the prompt as it is.
 */
export function rebuildPrompt(prompt: string, switches: { booking: boolean | null; sms: boolean | null }): string {
  let out = prompt;
  if (switches.booking === false) out = withoutSection(out, BOOKING_SECTION);
  if (switches.sms === false) out = withoutSection(out, SMS_SECTION);
  return out;
}
