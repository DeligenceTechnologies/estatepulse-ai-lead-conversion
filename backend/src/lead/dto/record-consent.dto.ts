import { Type } from 'class-transformer';
import { IsDate, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/**
 * A person records consent evidence for a lead: the lead agreed (express), asked the office something
 * (an inquiry), or bought, leased or signed with it (a business relationship). Each is kept as its own
 * record; a request for one callback is recorded by the AI's callback tool, not here.
 */
export class RecordConsentDto {
  @IsIn(['express', 'inquiry', 'relationship'])
  basis!: 'express' | 'inquiry' | 'relationship';

  @IsIn(['sms', 'voice', 'all'])
  channel!: 'sms' | 'voice' | 'all';

  /** When it was given: the inquiry's or the contract's date, not when it is typed in. Not in the future. */
  @Type(() => Date)
  @IsDate()
  obtainedAt!: Date;

  /** A fixed end, such as the end of a lease; without one the office's policy decides. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  expiresAt?: Date;

  /** What shows it: where the lead agreed or asked, the deal it came from. Kept with the record. */
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  evidence!: string;
}
