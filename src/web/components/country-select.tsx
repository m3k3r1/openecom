import { useMemo } from 'react';
import { ALL_COUNTRIES, countryName, countryOptions } from '../lib/countries';
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from './ui/select';

/** The choice of the country a competitor's ads are read for, or all of them. */
export function CountrySelect({
  id,
  value,
  onChange,
  disabled,
  describedBy,
  className,
}: {
  id?: string;
  value: string;
  onChange: (country: string) => void;
  disabled?: boolean;
  describedBy?: string;
  className?: string;
}) {
  const options = useMemo(() => countryOptions(), []);
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger id={id} aria-describedby={describedBy} className={className}>
        <SelectValue>{countryName(value)}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL_COUNTRIES}>{countryName(ALL_COUNTRIES)}</SelectItem>
        <SelectSeparator />
        {options.map((option) => (
          <SelectItem key={option.code} value={option.code}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
