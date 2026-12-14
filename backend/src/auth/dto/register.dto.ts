import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, IsTimeZone, MaxLength, MinLength } from 'class-validator';
import { toCanonicalZone } from '@/common/utils/lead-timezone';
import { IsBusinessName, IsEmailAddress, IsPersonName, IsPhoneWithCountryCode, ToE164 } from '@/common/validation/decorators';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class RegisterDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Business name is required.' })
  @MaxLength(255)
  @IsBusinessName('Business name')
  organizationName!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'First name is required.' })
  @MaxLength(100)
  @IsPersonName('First name')
  firstName!: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Last name is required.' })
  @MaxLength(100)
  @IsPersonName('Last name')
  lastName!: string;

  /** The service also checks the domain can receive mail (assertEmailDomainAcceptsMail). */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @IsNotEmpty({ message: 'Email is required.' })
  @MaxLength(255)
  @IsEmailAddress({ allowDisposable: false })
  email!: string;

  /** With its country code; stored as E.164 ("+14165550123"). */
  @ToE164()
  @IsString()
  @IsNotEmpty({ message: 'Phone number is required.' })
  @MaxLength(50)
  @IsPhoneWithCountryCode()
  phone!: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters.' })
  @MaxLength(128)
  password!: string;

  /** The office's IANA time zone, for reports and calendars; North America when left out. Outreach follows each lead's own zone. */
  @Transform(toCanonicalZone)
  @IsOptional()
  @IsTimeZone({ message: 'timezone must be an IANA time zone such as America/New_York' })
  @MaxLength(100)
  timezone?: string;
}
