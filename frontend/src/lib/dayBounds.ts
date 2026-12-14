import { addDays, dayFromIsoDate } from './datetime';

/**
 * A date box's 'YYYY-MM-DD' as the instants a server filter needs, in the display zone (the one
 * every screen shows dates in). Sent as-is, the server reads '2026-12-11' as UTC midnight, so a
 * "to" date left out the very day it names and a "from" date started hours off.
 */

/** The first instant of the day, as ISO; null when it is not a date. */
export const dayStartIso = (date: string): string | null => {
  const start = dayFromIsoDate(date);
  return start === null ? null : new Date(start).toISOString();
};

/** The last millisecond of the day, as ISO, so "up to and including" holds; null when it is not a date. */
export const dayEndIso = (date: string): string | null => {
  const start = dayFromIsoDate(date);
  return start === null ? null : new Date(addDays(start, 1) - 1).toISOString();
};
