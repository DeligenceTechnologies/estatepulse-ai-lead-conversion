import type { OutreachConfig } from './outreachApi';

/**
 * The words that tell an owner exactly what happens when they start or
 * schedule calls to many leads: how many go out at once, how many lines stay
 * free, and when each lead may be called. Plain sentences with the office's
 * own numbers, because the owner reads them right before calling real people.
 */

export interface Pace {
  /** Calls the office may run at once (Call Capacity). */
  limit: number;
  /** Lines kept free for new leads and follow-ups (Call Pacing). Capped one below the limit, as the server does. */
  free: number;
  /** What a bulk launch may use at a time. */
  perBatch: number;
}

/** The same sums as the server's releaseCapacity (outreach/schedule.ts). */
export function paceOf(config: Pick<OutreachConfig, 'maxConcurrentCalls' | 'reservedCallSlots'>): Pace {
  const limit = Math.max(1, Math.floor(config.maxConcurrentCalls || 1));
  const free = Math.min(Math.max(0, Math.floor(config.reservedCallSlots || 0)), limit - 1);
  return { limit, free, perBatch: limit - free };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "21:00" → "9:00 PM". */
export function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** [6, 0] → "Saturday or Sunday", Monday first so a weekend reads naturally. */
function dayList(days: readonly number[]): string {
  const names = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAYS[d]);
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`;
}

/** "Calls start right away, up to 4 at a time." / "Nobody is called before …". */
export function startLine(mode: 'now' | 'scheduled', pace: Pace, startText?: string): string {
  const rate = pace.perBatch === 1 ? 'one at a time' : `up to ${pace.perBatch} at a time`;
  return mode === 'now' ? `Calls start right away, ${rate}.` : `Nobody is called before ${startText}. Then calls start, ${rate}.`;
}

/** Why that many: the office's limit and the lines kept free. */
export function paceLine(pace: Pace): string {
  if (pace.limit === 1) return 'Your office runs 1 call at a time, so these leads are called one by one.';
  if (pace.free === 0) return `Your office runs up to ${pace.limit} calls at once, and these leads may use all of them. No line is kept free for new leads.`;
  return `Your office runs up to ${pace.limit} calls at once. ${plural(pace.free, 'line stays', 'lines stay')} free for new leads and follow-ups, so they never wait behind this list.`;
}

/** When each lead may be called, on their own clock. */
export function hoursLine(config: Pick<OutreachConfig, 'quietHours' | 'skipDays'>): string {
  const off = config.skipDays?.length ? `, never on ${dayList(config.skipDays)}` : '';
  if (!config.quietHours) return `Each lead is called only within the legal calling hours where they live${off}.`;
  return `Each lead is called only between ${clock12(config.quietHours.end)} and ${clock12(config.quietHours.start)} in their own time zone${off}. Anyone outside those hours is called when their hours begin.`;
}

/** A wall-clock choice as words: "Tue, Dec 23 at 10:00 AM CST". */
export function wallLabel(date: string, time: string, timeZone: string): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return `${date} ${time}`;
  const noon = new Date(Date.UTC(y, m - 1, d, 12));
  const day = noon.toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  let zone = timeZone;
  try {
    zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'short' }).formatToParts(noon).find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
  } catch {
    // An unknown zone keeps its id.
  }
  return `${day} at ${clock12(time)} ${zone}`;
}

/** One line for a "when you import / approve" summary: "69 new leads are approved and called starting now, up to 4 at a time." */
export function calledLine(count: string, mode: 'now' | 'scheduled', pace: Pace, startText?: string): string {
  const rate = pace.perBatch === 1 ? 'one at a time' : `up to ${pace.perBatch} at a time`;
  return mode === 'now'
    ? `${count} approved and called starting now, ${rate}, only inside each lead's calling hours.`
    : `${count} approved and called from ${startText}, ${rate}, only inside each lead's calling hours.`;
}
