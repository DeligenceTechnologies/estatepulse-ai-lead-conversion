import { IsBoolean, IsISO8601, IsOptional } from 'class-validator';

/** Setting how long an organization may use RealtyVA. */
export class SetAccessDto {
  /** When access ends, with its zone (e.g. 2027-01-31T18:30:00.000Z). A moment that has passed ends it now. */
  @IsISO8601({ strict: true, strictSeparator: true }, { message: 'Pick a valid date' })
  endsAt!: string;

  /** Email the owners that the account is active. Default true. */
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}
