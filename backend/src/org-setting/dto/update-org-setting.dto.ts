import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, IsTimeZone, Matches, Max, MaxLength, Min } from 'class-validator';
import { Transform } from 'class-transformer';
import { IsWeeklySchedule, type WorkingDayDto } from '@/common/utils/working-hours';
import { MAX_CONTACT_COUNTRIES } from '@/telnyx/destinations';

export class UpdateOrgSettingDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsTimeZone({ message: 'timezone must be a valid IANA time zone, e.g. America/Chicago' })
  @MaxLength(100)
  timezone?: string;

  @IsOptional()
  @IsWeeklySchedule()
  workingHours?: WorkingDayDto[];

  /** Of the org's concurrent call limit (max_concurrent_calls), kept free for calls outside an outreach batch. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(499)
  reservedCallSlots?: number;

  /** The owners' end-of-day summary email. */
  @IsOptional()
  @IsBoolean()
  dailySummaryEnabled?: boolean;

  /** The countries whose numbers the AI calls and texts, as ISO codes ("US", "CA"); the service checks each is a real one. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1, { message: 'Pick at least one country the AI may contact.' })
  @ArrayMaxSize(MAX_CONTACT_COUNTRIES, { message: `Pick at most ${MAX_CONTACT_COUNTRIES} countries.` })
  @IsString({ each: true })
  @MaxLength(2, { each: true, message: 'Countries are two-letter codes, like US or CA.' })
  contactCountries?: string[];

  /** HH:MM, 24-hour, in the organization's timezone. */
  @IsOptional()
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'dailySummaryTime must be a time like 21:00' })
  dailySummaryTime?: string;
}
