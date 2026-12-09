import React, { useMemo } from 'react';
import { allTimeZones, utcOffset } from '../../utils/workingHours';
import { RichSelect } from '../integrations/RichSelect';

interface TimezoneSelectProps {
  id?: string;
  value: string;
  onChange: (zone: string) => void;
  disabled?: boolean;
  /** Shown for an empty value, when no zone is known yet. */
  placeholder?: string;
  /** Id of the visible label, for screen readers. */
  labelledBy?: string;
  /** Height (or vertical padding) and corners of the closed field, to match the inputs around it. */
  shape?: string;
  /** Text size of the closed field. */
  size?: 'md' | 'sm' | 'xs';
  /** Classes for the outer box, e.g. a width or max-width. */
  className?: string;
  icon?: React.ReactNode;
}

/**
 * Every IANA zone the browser knows, labelled "Asia/Kolkata (GMT+5:30)", in a
 * searchable list of fixed height. Not a native <select>: the browser's list of
 * ~400 zones runs the full height of the screen. A saved zone the browser does
 * not list is still shown, so it is never lost.
 */
export const TimezoneSelect: React.FC<TimezoneSelectProps> = ({
  id,
  value,
  onChange,
  disabled,
  placeholder,
  labelledBy,
  shape,
  size = 'sm',
  className,
  icon,
}) => {
  const zones = useMemo(() => {
    const now = new Date();
    return allTimeZones().map((zone) => ({ value: zone, label: `${zone.replace(/_/g, ' ')} (${utcOffset(zone, now)})` }));
  }, []);
  const options = useMemo(
    () => (value && !zones.some((z) => z.value === value) ? [{ value, label: value }, ...zones] : zones),
    [zones, value],
  );
  return (
    <RichSelect
      id={id}
      labelledBy={labelledBy}
      value={value}
      onChange={onChange}
      options={options}
      disabled={disabled}
      placeholder={placeholder || 'Choose a time zone'}
      searchPlaceholder="Search a city or GMT offset"
      shape={shape}
      size={size}
      className={className}
      icon={icon}
    />
  );
};
