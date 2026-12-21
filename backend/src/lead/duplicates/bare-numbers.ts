import type { Prisma } from '@prisma/client';
import type { PrismaService } from '@/common/prisma/prisma.service';
import { bareDigits, nationalNumber } from './identity';

type Db = PrismaService | Prisma.TransactionClient;

const CHUNK = 200;

/**
 * Phone numbers written with no country code ("(512) 555-0141"), each given the one full number
 * it matches: among `known` (numbers already in hand, such as the other rows of the same file) or
 * the organization's leads. The match is the evidence of the country; a number that matches no
 * known number, or more than one, stays unresolved. Nothing is guessed.
 *
 * Returns raw text (trimmed) -> E.164, for the numbers that resolved.
 */
export async function resolveBareNumbers(db: Db, orgId: string, raws: Iterable<string>, known: Iterable<string> = []): Promise<Map<string, string>> {
  const wanted = new Map<string, string[]>();
  for (const raw of raws) {
    const text = raw.trim();
    if (!text || text.startsWith('+') || wanted.has(text)) continue;
    const digits = bareDigits(text);
    if (digits.length) wanted.set(text, digits);
  }
  if (wanted.size === 0) return new Map();

  const lookFor = new Set([...wanted.values()].flat());
  const byNational = new Map<string, Set<string>>();
  const add = (e164: string | null | undefined) => {
    const national = nationalNumber(e164);
    if (!e164 || !national || !lookFor.has(national)) return;
    const set = byNational.get(national) ?? new Set<string>();
    set.add(e164);
    byNational.set(national, set);
  };
  for (const e164 of known) add(e164);

  const digits = [...lookFor];
  for (let i = 0; i < digits.length; i += CHUNK) {
    const leads = await db.lead.findMany({
      where: { orgId, mergedIntoId: null, OR: digits.slice(i, i + CHUNK).map((d) => ({ normalizedPhone: { endsWith: d } })) },
      select: { normalizedPhone: true },
      take: 5_000,
    });
    for (const l of leads) add(l.normalizedPhone);
  }

  const out = new Map<string, string>();
  for (const [text, candidates] of wanted) {
    const matches = new Set(candidates.flatMap((d) => [...(byNational.get(d) ?? [])]));
    if (matches.size === 1) out.set(text, [...matches][0]);
  }
  return out;
}
