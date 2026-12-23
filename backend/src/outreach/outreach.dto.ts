import { IsIn, IsTimeZone, Matches, MaxLength, ValidateIf } from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export class RescheduleDto {
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date!: string;

  @Matches(TIME, { message: 'time must be HH:mm (24-hour)' })
  time!: string;

  @IsTimeZone({ message: 'timeZone must be a valid IANA time zone, e.g. America/Chicago' })
  @MaxLength(100)
  timeZone!: string;
}

/** How approved leads launch: now, at a wall-clock time in a zone, or not at all yet (save without calling). */
export class OutreachChoiceDto {
  @IsIn(['now', 'scheduled', 'save'])
  mode!: 'now' | 'scheduled' | 'save';

  @ValidateIf((o: OutreachChoiceDto) => o.mode === 'scheduled')
  @Matches(DATE, { message: 'date must be YYYY-MM-DD' })
  date?: string;

  @ValidateIf((o: OutreachChoiceDto) => o.mode === 'scheduled')
  @Matches(TIME, { message: 'time must be HH:mm (24-hour)' })
  time?: string;

  @ValidateIf((o: OutreachChoiceDto) => o.mode === 'scheduled')
  @IsTimeZone({ message: 'timeZone must be a valid IANA time zone, e.g. America/Chicago' })
  @MaxLength(100)
  timeZone?: string;
}
