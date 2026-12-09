import { Transform } from 'class-transformer';
import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

/** The homepage "Call me now" form. */
export class DemoCallDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Enter your first name' })
  @MaxLength(100)
  firstName!: string;

  @Transform(trim)
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lastName?: string;

  /** With the country code: "+1 555 012 3456". */
  @Transform(trim)
  @IsString()
  @Matches(/^\+[\d\s().-]{8,24}$/, { message: 'Enter your number with its country code, e.g. +1 555 012 3456' })
  phone!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() || undefined : value))
  @IsOptional()
  @IsEmail({}, { message: 'Enter a valid email, or leave it empty' })
  @MaxLength(255)
  email?: string;

  /** Hidden from people; a bot that fills every field fills this one too. */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}
