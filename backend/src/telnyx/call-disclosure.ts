/**
 * What an AI call says for itself, whatever the office's own script says. The office writes the
 * greeting and the voicemail; this only adds what is missing, at the start, so an edited script can
 * never drop it. Whether these lines are enough for a given state or province is a legal question
 * (docs/follow-up-production-readiness.md); this makes sure they are always said and kept on the call.
 */

/** The optional notices, each an office setting (org_settings.call_opt_out_notice, call_number_notice). */
export interface DisclosureSettings {
  optOutNotice: boolean;
  numberNotice: boolean;
}

export type Disclosure = 'ai_identity' | 'opt_out' | 'callback_number';

/** Words that tell the listener the voice is an AI. */
const AI_WORDS = /\b(ai|a\.i\.|artificial intelligence|virtual assistant|automated assistant|digital assistant)\b/i;

/** How far into the script the disclosure must come: the first two sentences. */
const OPENING_SENTENCES = 2;

const sentencesOf = (text: string): string[] => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * What the opening of a script fails to say: that this is an AI, and for which business. Only the
 * first two sentences count, so a name said at the very end does not pass.
 */
export function missingIdentity(script: string, brokerage: string): { ai: boolean; business: boolean } {
  const opening = sentencesOf(script).slice(0, OPENING_SENTENCES).join(' ');
  const name = squash(brokerage);
  return {
    ai: !AI_WORDS.test(opening),
    business: name.length > 0 && !` ${squash(opening)} `.includes(` ${name} `),
  };
}

/** A North American number read in groups; anything else as it is. */
export function spokenNumber(e164: string): string {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : e164.trim();
}

export const OPT_OUT_LINE = "If you'd rather we didn't call, just say so and we'll stop.";
export const VOICEMAIL_OPT_OUT_LINE = "If you'd rather we didn't call, text STOP to this number.";

/**
 * The script as it will be spoken: an identity sentence in front when the script's opening lacks it,
 * and the notices the office switched on. On a live call the notices go right after the opening
 * sentence when the script ends on a question, so the question is still the last thing the lead hears.
 * `added` lists what was put in, for the call's record.
 */
export function disclosedScript(
  script: string,
  ctx: { brokerage: string; fromNumber?: string | null },
  settings: DisclosureSettings,
  kind: 'live' | 'voicemail',
): { text: string; added: Disclosure[] } {
  const added: Disclosure[] = [];
  const brokerage = ctx.brokerage.trim();
  const missing = missingIdentity(script, brokerage);
  const sentences = sentencesOf(script);
  if (missing.ai || missing.business) {
    sentences.unshift(brokerage ? `This is an AI assistant calling on behalf of ${brokerage}.` : 'This is an AI assistant calling.');
    added.push('ai_identity');
  }
  const notices: string[] = [];
  if (settings.optOutNotice) {
    notices.push(kind === 'live' ? OPT_OUT_LINE : VOICEMAIL_OPT_OUT_LINE);
    added.push('opt_out');
  }
  const number = ctx.fromNumber?.trim();
  if (settings.numberNotice && number) {
    notices.push(`You can reach ${brokerage || 'us'} at ${spokenNumber(number)}.`);
    added.push('callback_number');
  }
  if (notices.length) {
    const endsOnQuestion = kind === 'live' && sentences.length > 1 && sentences[sentences.length - 1].endsWith('?');
    if (endsOnQuestion) sentences.splice(sentences.length - 1, 0, ...notices);
    else sentences.push(...notices);
  }
  return { text: sentences.join(' '), added };
}
