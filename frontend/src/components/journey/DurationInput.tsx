import React from 'react';
import { Select } from '../common/Select';
import { UNIT_LABEL, type DurationUnit } from '../../utils/duration';

const box =
  'bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-600 disabled:opacity-40';

/**
 * A wait as a number and a unit: "2 days", "30 minutes". The unit is the
 * caller's state, not worked out from the number, so typing "60" in minutes
 * does not flip itself to "1 hour" halfway through.
 */
export const DurationInput: React.FC<{
  value: number;
  unit: DurationUnit;
  units?: readonly DurationUnit[];
  /** Smallest number allowed (in the chosen unit). */
  min?: number;
  disabled?: boolean;
  invalid?: boolean;
  ariaLabel: string;
  onChange: (value: number, unit: DurationUnit) => void;
}> = ({ value, unit, units = ['minutes', 'hours', 'days'], min = 0, disabled, invalid, ariaLabel, onChange }) => (
  <span className="inline-flex items-center gap-1.5">
    <input
      type="number"
      inputMode="numeric"
      min={min}
      step={1}
      value={Number.isFinite(value) ? value : ''}
      disabled={disabled}
      aria-label={ariaLabel}
      aria-invalid={invalid || undefined}
      onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value), unit)}
      className={`${box} w-16 text-center ${invalid ? '!border-rose-500/70' : ''}`}
    />
    <Select
      value={unit}
      disabled={disabled}
      aria-label={`${ariaLabel}: unit`}
      onChange={(e) => onChange(value, e.target.value as DurationUnit)}
      className={`${box} pr-7`}
    >
      {units.map((u) => (
        <option key={u} value={u}>
          {value === 1 ? UNIT_LABEL[u].one : UNIT_LABEL[u].many}
        </option>
      ))}
    </Select>
  </span>
);
