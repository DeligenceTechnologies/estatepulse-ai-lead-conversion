import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';
import { IsWeeklySchedule, type WorkingDayDto } from '@/common/utils/working-hours';
import { IsEmailAddress, IsPersonName, IsPhoneWithCountryCode, ToE164 } from '@/common/validation/decorators';

export class CreateUserDto {
  @IsOptional()
  @IsUUID()
  orgId!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'First name is required.' })
  @MaxLength(100)
  @IsPersonName('First name')
  firstName!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty({ message: 'Last name is required.' })
  @MaxLength(100)
  @IsPersonName('Last name')
  lastName!: string;

  /** The service also checks the domain can receive mail: the welcome email goes there. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @IsNotEmpty({ message: 'Email is required.' })
  @MaxLength(255)
  @IsEmailAddress({ allowDisposable: false })
  email!: string;

  /**
   * Optional; with its country code when given, stored as E.164. Empty or null means no phone, and
   * then they cannot take live transfers (the service checks: assertTransferPhone).
   */
  @ToE164({ empty: null })
  @IsOptional()
  @IsString({ message: 'Add a phone number with its country code (e.g. +1 512 555 0100).' })
  @MaxLength(50)
  @IsPhoneWithCountryCode()
  phone?: string | null;

  /** IANA time zone, e.g. "America/Chicago"; the database defaults to America/New_York. */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsTimeZone({ message: 'timezone must be a valid IANA time zone, e.g. America/Chicago' })
  @MaxLength(100)
  timezone?: string;

  /** How many leads routing may hand them at once; 0 = none. The database defaults to 25. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1000)
  maxActiveLeads?: number;

  /** All seven days; the database defaults to Monday-Friday 09:00-18:00, weekends off. */
  @IsOptional()
  @IsWeeklySchedule()
  workingHours?: WorkingDayDto[];

  /** Live call transfers: the AI may put a hot lead's call through to their phone, so it needs one. */
  @IsOptional()
  @IsBoolean()
  acceptsLiveTransfers?: boolean;

  /** ZIP codes or city names they cover, for routing live transfers; at least one. */
  @IsArray()
  @ArrayMinSize(1, { message: 'Add at least one area (ZIP code or city) they cover.' })
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  serviceAreas!: string[];

  /** Every role the user holds; their permissions are the union of these. */
  @IsArray()
  @ArrayNotEmpty({ message: 'Choose at least one role' })
  @ArrayMaxSize(50)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  roleIds!: string[];
}
