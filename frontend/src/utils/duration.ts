/**
 * Waits as a person types them: a number and a unit ("2 days", "30 minutes"),
 * never a raw count of minutes. The server keeps minutes; these helpers turn
 * one into the other so nobody has to work out that a day is 1440.
 */

export type DurationUnit = 'minutes' | 'hours' | 'days';

export const UNIT_MINUTES: Record<DurationUnit, number> = { minutes: 1, hours: 60, days: 1440 };

export const UNIT_LABEL: Record<DurationUnit, { one: string; many: string }> = {
  minutes: { one: 'minute', many: 'minutes' },
  hours: { one: 'hour', many: 'hours' },
  days: { one: 'day', many: 'days' },
};

export interface Duration {
  value: number;
  unit: DurationUnit;
}

/** The largest unit that holds the minutes exactly: 1440 is 1 day, 90 stays 90 minutes, 0 is 0 minutes. */
export function splitMinutes(minutes: number, units: readonly DurationUnit[] = ['minutes', 'hours', 'days']): Duration {
  const m = Math.max(0, Math.round(minutes || 0));
  const largestFirst = [...units].sort((a, b) => UNIT_MINUTES[b] - UNIT_MINUTES[a]);
  if (m > 0) {
    for (const unit of largestFirst) {
      if (m % UNIT_MINUTES[unit] === 0) return { value: m / UNIT_MINUTES[unit], unit };
    }
  }
  const smallest = largestFirst[largestFirst.length - 1] ?? 'minutes';
  return { value: Math.round(m / UNIT_MINUTES[smallest]), unit: smallest };
}

export const toMinutes = (d: Duration): number => Math.round((d.value || 0) * UNIT_MINUTES[d.unit]);

/** "1 day", "3 hours", "45 minutes"; 0 reads "right away". */
export function describeMinutes(minutes: number): string {
  if (!minutes || minutes <= 0) return 'right away';
  const { value, unit } = splitMinutes(minutes);
  if (unit === 'minutes' && minutes >= 60) {
    // 90 minutes reads better as "1.5 hours"; 2,000 minutes as "1.4 days".
    const big: DurationUnit = minutes >= 1440 ? 'days' : 'hours';
    const v = Math.round((minutes / UNIT_MINUTES[big]) * 10) / 10;
    return `${v} ${v === 1 ? UNIT_LABEL[big].one : UNIT_LABEL[big].many}`;
  }
  return `${value} ${value === 1 ? UNIT_LABEL[unit].one : UNIT_LABEL[unit].many}`;
}

/**
 * Where each step lands, counted from the moment the lead joined: "Right away",
 * "After 2 hours", "Day 3". Day 1 is the day they joined, so a step 1 day in is on day 2.
 */
export function landsAt(totalMinutes: number): string {
  if (totalMinutes <= 0) return 'Right away';
  if (totalMinutes < 1440) return `After ${describeMinutes(totalMinutes)}`;
  return `Day ${Math.floor(totalMinutes / 1440) + 1}`;
}

/** A running total of the waits, in minutes: what each step's "lands at" is computed from. */
export const runningTotals = (waits: number[]): number[] => {
  let total = 0;
  return waits.map((w) => (total += Math.max(0, w || 0)));
};
