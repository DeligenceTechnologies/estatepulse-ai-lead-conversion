import { parsePhoneNumberFromString, getCountries, type CountryCode } from 'libphonenumber-js/max';
import { AppError } from '@/common/errors/app-error';
import type { PrismaService } from '@/common/prisma/prisma.service';

/**
 * Which numbers the AI may call or text. Every call and text goes out on the
 * office's own Telnyx account, and a lead's number can come from anyone who
 * fills in a form or posts to a webhook. Fraud rings use that: they submit
 * numbers they are paid for when called (toll fraud) or texted (SMS pumping),
 * and the office pays. So two rules hold before anything is sent:
 *
 * - never a premium-rate kind of number, or one in no single country
 *   (satellite and international service numbers), whatever the office allows;
 * - when the office has picked countries (`org_settings.contact_countries`), only those.
 *
 * An empty list means every country, and it is what an office starts with: the office's own
 * Telnyx account already decides which countries it can reach (the allowed destinations on its
 * outbound voice profile and its messaging profile), so a second list here only got in the way
 * until the office wanted one. An office that wants a tighter lock picks its countries.
 */

/** Every country: what an office starts with, stored as an empty list. */
export const ALL_COUNTRIES: readonly CountryCode[] = [];
export const MAX_CONTACT_COUNTRIES = 50;

/** The caller pays extra on these, and they are what fraud rings rent out. */
const PAID_KINDS = new Set(['PREMIUM_RATE', 'SHARED_COST', 'PERSONAL_NUMBER']);
const KNOWN = new Set<string>(getCountries());

const NAMES = new Intl.DisplayNames(['en'], { type: 'region' });
export const countryName = (code: string): string => NAMES.of(code) ?? code;

/** A country libphonenumber has numbers for, upper-cased; null for anything else. */
export function contactCountry(raw: unknown): CountryCode | null {
  const code = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  return KNOWN.has(code) ? (code as CountryCode) : null;
}

/** The office's list, cleaned: known countries only, each once. Empty means every country. */
export function contactCountries(raw: readonly string[] | null | undefined): CountryCode[] {
  return [...new Set((raw ?? []).map(contactCountry).filter((c): c is CountryCode => c !== null))];
}

/**
 * Why the AI may not call or text a number. `invalid`: nobody can dial it;
 * `premium` and `no_country`: never, it costs the office extra; `country`: the
 * office does not contact that country (yet). The reason is in plain words for
 * the lead's activity, and never holds the number itself, so it can be logged.
 */
export interface Refusal {
  kind: 'invalid' | 'premium' | 'no_country' | 'country' | 'test_only';
  reason: string;
}

/** Not a number to keep trying: nobody can dial it, or it costs the office extra. Not a country the office has yet to add, nor test mode. */
export const isJunkRefusal = (r: Pick<Refusal, 'kind'> | null | undefined): boolean => r?.kind === 'invalid' || r?.kind === 'premium' || r?.kind === 'no_country';

/**
 * Test mode, for a shared dev database and never for production. With
 * CONTACT_ONLY_NUMBERS set (comma-separated, E.164) the AI calls and texts only
 * those numbers, so the real outreach and follow-ups can run against a
 * tester's phone while every other lead in the database is left alone. An entry
 * written "sms:+1…" may be texted but never called: one of our own Telnyx
 * numbers playing a lead, where a call would reach an AI. Unset: no effect.
 */
export interface ContactOnly {
  numbers: string[];
  textOnly: string[];
}

const e164 = (phone: string): string | null => parsePhoneNumberFromString(phone ?? '')?.number ?? null;

export function contactOnly(raw: string | undefined = process.env.CONTACT_ONLY_NUMBERS): ContactOnly | null {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  if (!entries.length) return null;
  const textOnly = entries.filter((s) => /^sms:/i.test(s)).map((s) => e164(s.slice(4).trim()) ?? s.slice(4).trim());
  const numbers = entries.map((s) => (/^sms:/i.test(s) ? s.slice(4).trim() : s)).map((s) => e164(s) ?? s);
  return { numbers, textOnly };
}

/** Why test mode keeps the AI from this number on this channel; null outside test mode, or for a number on the list. */
export function contactOnlyRefusal(phone: string, channel: 'sms' | 'voice', only: ContactOnly | null = contactOnly()): Refusal | null {
  if (!only) return null;
  const number = e164(phone);
  if (!number || !only.numbers.includes(number)) {
    return { kind: 'test_only', reason: 'Test mode: the AI contacts only the numbers in CONTACT_ONLY_NUMBERS.' };
  }
  if (channel === 'voice' && only.textOnly.includes(number)) {
    return { kind: 'test_only', reason: 'Test mode: this number may be texted but not called (CONTACT_ONLY_NUMBERS).' };
  }
  return null;
}

/**
 * Null when the AI may call or text the number. `allowed` empty (the office contacts every country)
 * or null (an agent's own phone) checks the kind of number only.
 */
export function destinationRefusal(phone: string, allowed: readonly string[] | null): Refusal | null {
  const parsed = parsePhoneNumberFromString(phone ?? '');
  if (!parsed?.isValid()) return { kind: 'invalid', reason: 'This is not a phone number that can be dialed.' };
  const type = parsed.getType();
  if (type && PAID_KINDS.has(type)) {
    return { kind: 'premium', reason: 'This is a premium-rate number: every call or text to it costs extra, so the AI never contacts it.' };
  }
  const country = parsed.country;
  if (!country) {
    return {
      kind: 'no_country',
      reason: `This number (+${parsed.countryCallingCode}) is not in any one country, like a satellite or international service number, so the AI never contacts it.`,
    };
  }
  if (allowed?.length && !allowed.includes(country)) {
    return {
      kind: 'country',
      reason: `This number is in ${countryName(country)}, which is not one of the countries your office contacts. An admin can add it on the Call Assistant page (Outreach tab, Countries the AI Contacts).`,
    };
  }
  return null;
}

/** The AI was about to call or text a number it may not: nothing went out. */
export class NumberNotAllowedError extends AppError {
  readonly kind: Refusal['kind'];

  constructor(refusal: Refusal, prefix = '') {
    super('VALIDATION_ERROR', `${prefix}${refusal.reason}`);
    this.kind = refusal.kind;
  }

  /** Not a number to keep trying: the lead's number is junk, not merely in a country the office has not added. */
  get junk(): boolean {
    return isJunkRefusal(this);
  }
}

/** The countries this organization's AI calls and texts; empty when it contacts every country. */
export async function orgContactCountries(prisma: PrismaService, orgId: string): Promise<CountryCode[]> {
  const row = await prisma.organizationSetting.findUnique({ where: { orgId }, select: { contactCountries: true } });
  return contactCountries(row?.contactCountries);
}

/** The country a number is in ("IN"), or null when it cannot be read or is in no single country. */
export const numberCountry = (phone: string | null | undefined): string | null => parsePhoneNumberFromString(phone ?? '')?.country ?? null;

/** The refusal when the office picked countries and this number is in none of them (as stored); null otherwise, whatever else is wrong with it. */
export function countryRefusal(phone: string, stored: readonly string[] | null | undefined): Refusal | null {
  const refused = destinationRefusal(phone, contactCountries(stored));
  return refused?.kind === 'country' ? refused : null;
}

/** The refusal when this number is in a country the organization does not contact; null otherwise. */
export async function orgCountryRefusal(prisma: PrismaService, orgId: string, phone: string): Promise<Refusal | null> {
  return countryRefusal(phone, await orgContactCountries(prisma, orgId));
}

/**
 * Why a new lead is held for review instead of contacted: its number is in a country the office does not
 * contact. Nothing went out; approving the lead once the country is added starts outreach.
 */
export const countryHeldReview = (refusal: Refusal): string => `Not contacted yet. ${refusal.reason} Then approve this lead to start outreach.`;

/** Why this organization's AI may not call or text this number on this channel, or null when it may. */
export async function orgDestinationRefusal(prisma: PrismaService, orgId: string, phone: string, channel: 'sms' | 'voice'): Promise<Refusal | null> {
  return contactOnlyRefusal(phone, channel) ?? destinationRefusal(phone, await orgContactCountries(prisma, orgId));
}
