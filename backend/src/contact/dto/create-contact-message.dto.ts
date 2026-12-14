import { ContactTopic } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsEnum, IsNotEmpty, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { IsEmailAddress, IsPersonName, IsPhoneWithCountryCode, ToE164 } from '@/common/validation/decorators';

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
  @MaxLength(100)
  @IsPersonName('Name')
  name!: string;

  /** We reply here, so not a placeholder domain or a throwaway inbox. */
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value))
  @IsString()
  @IsNotEmpty({ message: 'Enter your email address' })
  @MaxLength(255)
  @IsEmailAddress({ allowDisposable: false })
  email!: string;

  @Transform(trimmedOrNone)
  @IsOptional()
  @IsString()
  @MaxLength(160)
  company?: string;

  /** With its country code; stored as E.164. */
  @ToE164({ empty: undefined })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  @IsPhoneWithCountryCode()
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
