import { createHash } from 'node:crypto';

/**
 * A user's own memory: short facts and preferences they asked the assistant to remember ("yaad
 * rakhna, mujhe Hindi me jawab do"), private to them. Like the office Knowledge, it reaches the model
 * in a user turn, once per chat and again only when it changes, never in the system prompt.
 *
 * It saves only what the user asked for in their own words, at once, and works in the background:
 * the app shows no memory screen; the user asks in chat to see, change or forget it. How they like
 * answers (short or detailed, tone, language) is memory too. It never holds a lead's contact details,
 * secrets, or anything taken from lead text.
 */

export const MAX_MEMORY_ITEMS = 50;
export const MAX_MEMORY_CHARS = 4_000;
export const MAX_MEMORY_TEXT = 300;

export interface MemoryItem {
  id: string;
  text: string;
}

/** What a chat was last sent: the list's fingerprint, and the ids in order for the [P1] refs (null once forgotten). */
export interface SentMemory {
  hash: string;
  ids: (string | null)[];
}

export const memoryHash = (items: readonly MemoryItem[]): string =>
  createHash('sha256')
    .update(JSON.stringify(items.map((i) => [i.id, i.text])))
    .digest('hex')
    .slice(0, 16);

export const memorySnapshot = (items: readonly MemoryItem[]): SentMemory => ({ hash: memoryHash(items), ids: items.map((i) => i.id) });

const EMAIL = /[^\s@]+@[^\s@]+\.[a-z]{2,}/i;
/** Seven or more digits, allowing the usual separators: a phone number, an account or card number. */
const LONG_NUMBER = /(?:\d[\s().-]*){7,}/;
const SECRET = /\b(password|passcode|pass\s?word|pin\s?(code|number)?|otp|api[\s_-]?key|secret|token|ssn|social security|credit card|card number|cvv|bank account|routing number)\b/i;

/**
 * Why a text cannot go into memory, or null when it can. Contact details and numbers belong on the
 * lead; secrets belong nowhere. Fair Housing and lead-text rules are the prompt's job: no pattern
 * tells a preference from a protected class reliably.
 */
export function memoryProblem(text: string): string | null {
  if (EMAIL.test(text) || LONG_NUMBER.test(text)) {
    return 'Memory cannot hold email addresses, phone numbers or other long numbers. A lead\'s details belong on the lead.';
  }
  if (SECRET.test(text)) return 'Memory cannot hold passwords, codes, keys or account numbers.';
  return null;
}

/** The user's own message asks to remember something: the only time memory_save may run. */
const REMEMBER =
  /\b(remember|memori[sz]e|don'?t forget|do not forget|keep in mind|note (that|this|down|it)|make a note|save (this|that|it)|from now on|going forward|yaad|aage se|ab se)\b|याद|आगे से|अब से/i;
/** The user's own message asks to forget something: the only time memory_forget may run. */
const FORGET = /\b(forget|unremember|remove|delete|erase|bhool|bhul|hata|hatao|mita|mitao)\b|भूल|हटा|मिटा/i;

/** "Don't save that", "mat yaad rakhna", "yaad mat rakho": a remember word, but a no. ("Don't forget" is a yes, and stays one.) */
const NOT_REMEMBER =
  /\b(?:don'?t|do not|never|no need to|mat|na|nahi|nhi)\s+(?:\w+\s+){0,2}?(?:remember|memori[sz]e|save|note|keep|yaad|rakh)|\byaad\s+(?:\w+\s+)?(?:mat|na|nahi|nhi)\b|मत\s*याद|याद\s*मत/i;

export const asksToRemember = (typed: string): boolean => REMEMBER.test(typed) && !NOT_REMEMBER.test(typed);
export const asksToForget = (typed: string): boolean => FORGET.test(typed);

/**
 * Offers to remember (memory_offer) one chat may make: the assistant may ask "should I remember
 * that?" about something the user said, but not keep asking.
 */
export const MAX_OFFERS_PER_CHAT = 3;

/** An offer waiting for the user's answer: what would be saved, and the user message it came after. */
export interface MemoryOffer {
  text: string;
  afterUser: number;
}

const YES =
  /^\s*(?:yes|yeah|yea|yep|yup|ya|yah|sure|okay|ok|please do|please|do it|go ahead|of course|haan ji|haanji|han ji|hanji|haan|haa|han|ha|ji haan|ji|bilkul|zaroor|zarur|jaroor|theek hai|thik hai|theek h|thik h|kar do|kardo|kar lo|rakh lo|rakh do|rakho|save it|save)(?=$|[\s.!,?])|^\s*(?:हाँ|हां|जी|ठीक|बिल्कुल|ज़रूर|जरूर)/i;
const NO = /\b(no|nope|nah|don'?t|do not|not|nahi|nahin|nhi|mat|cancel|rehne do|later)\b|नहीं|मत/i;

/** A short yes to an offer ("haan", "yes please", "ok kar do"), and no "no" or "don't" in it. */
export const saysYes = (typed: string): boolean => typed.trim().length <= 80 && YES.test(typed) && !NO.test(typed);

/** The user's own text cannot close the block early and pass itself off as something else. */
const unfenced = (text: string): string => text.replace(/<\/?\s*my_memory\s*>/gi, ' ').trim();

/**
 * The block a user turn carries, or null when there is nothing to say (an empty memory this chat
 * never heard about). `replacing`: this chat had an earlier list, which this one replaces.
 */
export function myMemoryBlock(items: readonly MemoryItem[], replacing: boolean): string | null {
  const replaces = replacing ? ' This list replaces the earlier one in this chat.' : '';
  if (items.length === 0) {
    return replacing ? ['<my_memory>', `This user's memory is empty now.${replaces}`, '</my_memory>'].join('\n') : null;
  }
  return [
    '<my_memory>',
    `What this user asked you to remember, in their own words.${replaces} Follow these preferences, including how they like answers written. Live records and the office's facts win if they disagree.`,
    ...items.map((m, i) => `P${i + 1}. ${unfenced(m.text)}`),
    '</my_memory>',
  ].join('\n');
}

const MEMORY_REF = /\[P([1-9]\d{0,2})\]/g;

/** The memory items an answer cites, by number, each once, in the order written. */
export function memoryRefsIn(text: string): number[] {
  return [...new Set([...text.matchAll(MEMORY_REF)].map(([, n]) => Number(n)))];
}

/** "P3" to 3, or null. */
export const parseMemoryRef = (ref: string): number | null => (/^P[1-9]\d{0,2}$/.test(ref) ? Number(ref.slice(1)) : null);
