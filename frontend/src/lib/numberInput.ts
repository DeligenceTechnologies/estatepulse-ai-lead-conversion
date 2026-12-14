/**
 * Numbers typed into a text box the way people write them: "500k", "1.2m", "$750,000", "1,000.50".
 *
 * A `type="number"` box hands back "" for anything it cannot read ("1,000" in Firefox and Safari),
 * which a form then saves as "no value". These read the text themselves and say null when it is
 * not a number, so the form can refuse it instead of clearing what was stored.
 */

const SUFFIX: Record<string, number> = { k: 3, m: 6 };

/**
 * "500k" -> 500000, "1.2m" -> 1200000, "$750,000" -> 750000, "-3" -> -3. Commas must group
 * thousands ("1,000", not "1,0"); anything else, or a blank, is null.
 */
export function parseAmount(raw: string): number | null {
  const text = raw.trim().replace(/\s+/g, '').toLowerCase();
  const match = /^(-)?\$?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d+))?([km])?$/.exec(text);
  if (!match) return null;
  const [, minus, whole, fraction, suffix] = match;
  if (!whole && !fraction) return null;
  // Built as "1.2e6" so 1.15m is 1150000 exactly, not 1149999.9999999998.
  const digits = `${(whole ?? '0').replace(/,/g, '')}.${fraction ?? '0'}e${suffix ? SUFFIX[suffix] : 0}`;
  const value = Number(digits);
  if (!Number.isFinite(value)) return null;
  return minus ? -value : value;
}

/** A dollar amount: what parseAmount reads, at most two decimals (cents). Null otherwise. */
export function parseDollars(raw: string): number | null {
  const value = parseAmount(raw);
  if (value === null) return null;
  // Compared with a tolerance: 1.15 * 100 is 114.99999999999999 in floating point.
  return Math.abs(Math.round(value * 100) - value * 100) < 1e-6 ? value : null;
}
