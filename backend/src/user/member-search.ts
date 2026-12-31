import type { Prisma } from '@prisma/client';

/** The longest search the list takes, as every other list (pagination.parser MAX_SEARCH_LENGTH). */
const MAX_SEARCH_LENGTH = 100;

const TEXT_FIELDS = ['firstName', 'lastName', 'email'] as const;
/** `%` and `_` are wildcards to the database's LIKE, which `contains` becomes: typed by a person they are just characters. */
const literal = (text: string): string => text.replace(/[\\%_]/g, (char) => `\\${char}`);
const contains = (field: string, text: string): Prisma.UserWhereInput => ({ [field]: { contains: literal(text), mode: 'insensitive' } }) as Prisma.UserWhereInput;

/**
 * A search that reads as a phone number, as its digits: "(512) 555-0100", "512 555 0100" and
 * "+1 512-555-0100" are all the stored "+15125550100". Null for anything else. Leading zeros go: a
 * national "098765 43210" is stored as "+919876543210". Three digits at least, so "12" is not a phone.
 */
export function phoneDigits(search: string): string | null {
  if (!/^[\d\s()+.\-]+$/.test(search)) return null;
  const digits = search.replace(/\D/g, '').replace(/^0+/, '');
  return digits.length >= 3 ? digits : null;
}

/**
 * Team Members search: by name, email or phone.
 *
 * Every word has to be found in the first name, the last name or the email, so "ram singh" finds Ram
 * Singh (one field alone never holds both words). A search that reads as a phone number also looks
 * in the phone, by its digits, however it was typed. Null when there is nothing to search for.
 */
export function memberSearchWhere(raw: string | undefined): Prisma.UserWhereInput | null {
  const search = (raw ?? '').trim().slice(0, MAX_SEARCH_LENGTH);
  if (!search) return null;
  const words = search.split(/\s+/);
  const byText: Prisma.UserWhereInput = { AND: words.map((word) => ({ OR: TEXT_FIELDS.map((field) => contains(field, word)) })) };
  const digits = phoneDigits(search);
  if (!digits) return byText;
  // A phone kept as it was typed (an old row that could not be read as a number) is matched as typed.
  return { OR: [{ phone: { contains: digits } }, { phone: { contains: literal(search) } }, byText] };
}
