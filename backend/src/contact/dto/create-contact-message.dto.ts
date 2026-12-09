import { ContactTopic } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEmail, IsEnum, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';

const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
/** An optional text field left blank is the same as one left out. */
const trimmedOrNone = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  return text === '' ? undefined : text;
};

/** The website's Contact us form (home page and /contact). Anyone may send it; no account needed. */
export class CreateContactMessageDto {
  @IsEnum(ContactTopic, { message: 'Choose what we can help with' })
  topic!: ContactTopic;

  @Transform(trimmed)
  @IsString()
  @IsNotEmpty({ message: 'Enter your name' })
  @MaxLength(120)
  name!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsEmail({}, { message: 'Enter a valid email address' })
  @MaxLength(255)
  email!: string;

  @Transform(trimmedOrNone)
  @IsOptional()
  @IsString()
  @MaxLength(160)
  company?: string;

  @Transform(trimmedOrNone)
  @IsOptional()
  @IsString()
  @Matches(/^\+?[\d\s().-]{7,30}$/, { message: 'Enter a valid phone number' })
  phone?: string;

  @Transform(trimmed)
  @IsString()
  @IsNotEmpty({ message: 'Enter a message' })
  @MaxLength(5000)
  message!: string;

  /** The page the form was sent from, such as "/" or "/contact". */
  @IsOptional()
  @IsString()
  @Matches(/^\/[\w\-/#?=&.]*$/)
  @MaxLength(200)
  page?: string;

  /**
   * A field people never see (it is hidden on the form); a bot that fills in every
   * field fills this one too, and its message is dropped without saying so.
   */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;
}
