import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * The questions the Call Assistant page asks before a click that changes the live setup.
 * Kept as plain functions so each sentence can be checked against what the server does.
 */

/** A number as a person reads it: "+1 (742) 724-5092". Anything that cannot be parsed is shown as it is. */
export function prettyNumber(raw: string | null | undefined): string {
  const text = (raw ?? '').trim();
  const parsed = text ? parsePhoneNumberFromString(text) : undefined;
  if (!parsed) return text;
  return parsed.countryCallingCode === '1' ? `+1 ${parsed.formatNational()}` : parsed.formatInternational();
}

/** What a switch to another AI does not carry over. The same three things whichever screen asks. */
const NOT_MOVED = (current: string) =>
  `Not moved: texts (if the AI answers texts, ${current} keeps answering them until you turn "Let the AI answer texts" off and on again), ` +
  'in-call booking (turn it off and on again) and documents or websites added under Knowledge (add them again).';

const named = (name: string | null | undefined, fallback: string) => (name?.trim() ? `"${name.trim()}"` : fallback);

/**
 * Asked before another AI is put in use (POST /telnyx/assistant/attach). Calls move at once; the
 * messaging profile, the booking tools and the knowledge base stay on the AI that was in use.
 */
export function switchAiQuestion(o: { to: string | null | undefined; from: string | null | undefined; unsaved?: boolean }): string {
  return [
    `Use ${named(o.to, 'this AI')} for your calls from the next call?`,
    'It brings its own greeting, voice, instructions and tools.',
    NOT_MOVED(named(o.from, 'the AI in use now')),
    ...(o.unsaved ? ['Your unsaved changes on this page will be lost.'] : []),
  ].join('\n\n');
}

/** Asked before a new AI is created while one is already in use: creating makes the new one live at once. */
export function createAiQuestion(o: { name: string; from: string | null | undefined }): string {
  return [
    `Create ${named(o.name, 'a new AI')} and use it for your calls from the next call?`,
    `It starts with the standard greeting and instructions. ${named(o.from, 'The AI in use now')} is kept and you can switch back.`,
    NOT_MOVED(named(o.from, 'the AI in use now')),
  ].join('\n\n');
}

/**
 * Asked before a saved Telnyx account is made the one in use. An account carries its own number
 * and its own AI, so both change with it.
 */
export function accountSwitchQuestion(o: { name: string | null | undefined; number: string | null | undefined; hasAi: boolean; currentNumber: string | null | undefined }): string {
  const number = prettyNumber(o.number);
  const current = prettyNumber(o.currentNumber);
  return [
    `Switch to the Telnyx account ${named(o.name, 'without a name')}?`,
    number
      ? `From now on every call and text comes from ${number}${current && current !== number ? `, not from ${current}` : ''}.`
      : 'This account has no number yet, so calls and texts wait until you choose one.',
    o.hasAi ? 'The AI saved on that account takes your calls.' : 'It has no AI yet, so AI calls wait until you choose one.',
    'Not moved: answering texts and in-call booking. Turn each off and on again after you switch. Your current account is kept and you can switch back.',
  ].join('\n\n');
}
