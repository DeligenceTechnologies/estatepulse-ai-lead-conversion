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

/**
 * What a switch to another AI carries over and what it does not. The same lines whichever screen
 * asks. Texts move inside the switch (the server links the new AI); booking and Knowledge do not.
 */
const NOT_MOVED =
  'If the AI answers texts, the new AI answers them too.\n\n' +
  'Not moved: in-call booking (its card then shows a button to move it) and documents or websites added under Knowledge (add them again).';

/** Shown right after a switch whose text move did not finish. The Call Assistant page keeps the same warning, with the retry, until it is fixed. */
export const TEXTS_LEFT_BEHIND =
  'The AI was switched, but moving its texts did not finish. Texts from leads may be answered by the AI you used before, or by no AI. Use "Try again" at the top of the Call Assistant page.';

/** The warning the Call Assistant page keeps (also after a refresh) while the texts are not fully on the AI in use. */
export const TEXTS_HEALTH = {
  leftBehind: {
    title: 'Texts did not move to the AI in use',
    body: 'The AI in use was changed, but moving its texts did not finish. Until it does, texts from leads may be answered by the AI you used before, or by no AI. If "Try again" keeps failing, turn "Let the AI answer texts from leads" off and on.',
    done: 'Texts from leads are now answered by the AI in use.',
  },
  notCleaned: {
    title: 'The AI you used before still has its texting setup',
    body: 'Texts from leads go to the AI in use. Taking the texting setup off the AI you used before did not finish. If "Try again" keeps failing, turn "Let the AI answer texts from leads" off and on.',
    done: 'The AI you used before no longer has a texting setup.',
  },
} as const;

/**
 * Asked before "Let the AI answer texts from leads" is turned on for an AI that has the office's own
 * lead-details web address: texting replaces it, and turning texting off does not bring it back.
 */
export const TEXTS_REPLACE_OWN_URL =
  'Let the AI answer texts from leads?\n\n' +
  'This replaces the web address you set under "For developers: get lead details from your own web address". Turning texts off later does not bring it back. Copy it now if you still need it:';

const named = (name: string | null | undefined, fallback: string) => (name?.trim() ? `"${name.trim()}"` : fallback);

/**
 * Asked before another AI is put in use (POST /telnyx/assistant/attach). Calls and texts move at
 * once; the booking tools and the knowledge base stay on the AI that was in use.
 *
 * `ownUrl`: the AI answers texts and the AI being switched to has its own lead-details web address,
 * which the move replaces (the caller shows the address under the question). 'unknown': it could
 * not be checked.
 */
export function switchAiQuestion(o: { to: string | null | undefined; from: string | null | undefined; unsaved?: boolean; ownUrl?: 'has' | 'unknown' }): string {
  return [
    `Use ${named(o.to, 'this AI')} for your calls from the next call?`,
    'It brings its own greeting, voice, instructions and tools.',
    NOT_MOVED,
    ...(o.unsaved ? ['Your unsaved changes on this page will be lost.'] : []),
    ...(o.ownUrl === 'unknown'
      ? [`Could not check whether ${named(o.to, 'this AI')} has its own web address for lead details. If it has one and the AI answers texts, the switch replaces it and it is not brought back.`]
      : []),
    ...(o.ownUrl === 'has'
      ? [`The AI answers texts, so the switch also replaces the web address for lead details saved on ${named(o.to, 'this AI')}. It is not brought back later. Copy it now if you still need it:`]
      : []),
  ].join('\n\n');
}

/** Asked before a new AI is created while one is already in use: creating makes the new one live at once. */
export function createAiQuestion(o: { name: string; from: string | null | undefined }): string {
  return [
    `Create ${named(o.name, 'a new AI')} and use it for your calls from the next call?`,
    `It starts with the standard greeting and instructions. ${named(o.from, 'The AI in use now')} is kept and you can switch back.`,
    NOT_MOVED,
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

/** What Telnyx asks for a number: a one-time amount and a monthly one, as it sends them ("1.0000000"). */
export interface NumberCost {
  upfront_cost?: string;
  monthly_cost?: string;
  currency?: string;
}

/** An amount with two decimals ("$1.00"); a fraction of a cent is kept ("$0.005"), never rounded away. */
function money(amount: string | undefined, currency: string | undefined): string | null {
  if (amount == null || amount === '') return null;
  const value = Number(amount);
  if (!Number.isFinite(value)) return null;
  const [whole, fraction = ''] = value.toFixed(7).replace(/0+$/, '').split('.');
  const text = `${whole}.${fraction.padEnd(2, '0')}`;
  // Telnyx bills in the account's currency; most are USD.
  return currency && currency !== 'USD' ? `${text} ${currency}` : `$${text}`;
}

/** The price on a search result: "$1.00 to buy + $1.00 a month". "—" when Telnyx gave none. */
export function numberPrice(n: NumberCost): string {
  const once = money(n.upfront_cost, n.currency);
  const monthly = money(n.monthly_cost, n.currency);
  return [once ? `${once} to buy` : '', monthly ? `${monthly} a month` : ''].filter(Boolean).join(' + ') || '—';
}

/** Texts to a number that is no longer the office's are dropped by the server (no office owns it). */
const oldNumberNote = (old: string) => `Texts that leads send to ${old} will no longer be read here.`;

/**
 * Asked before a number is bought (a real charge on the office's Telnyx account). Buying also makes
 * it the office's number, so the number it replaces is named.
 */
export function buyNumberQuestion(o: { number: string; cost: NumberCost; current: string | null | undefined }): string {
  const once = money(o.cost.upfront_cost, o.cost.currency);
  const monthly = money(o.cost.monthly_cost, o.cost.currency);
  const charge =
    once && monthly
      ? `Telnyx charges your account ${once} now and ${monthly} every month.`
      : once
        ? `Telnyx charges your account ${once} now.`
        : monthly
          ? `Telnyx charges your account ${monthly} every month.`
          : 'Telnyx did not give a price for this number. It is charged to your Telnyx account.';
  const next = prettyNumber(o.number);
  const old = prettyNumber(o.current);
  return [
    `Buy ${next}?`,
    charge,
    old ? `The AI will call and text from ${next}, not from ${old}. ${oldNumberNote(old)}` : `The AI will call and text from ${next}.`,
  ].join('\n\n');
}

/** Asked before a number already on the Telnyx account replaces the one in use. */
export function switchNumberQuestion(o: { to: string; from: string }): string {
  const next = prettyNumber(o.to);
  const old = prettyNumber(o.from);
  return [`Switch to ${next}?`, `From now on the AI calls and texts from ${next}, not from ${old}. ${oldNumberNote(old)}`].join('\n\n');
}
