import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** Deleting the organization asks the Owner for their password again. */
export class DeleteOrganizationDto {
  @IsString()
  @IsNotEmpty({ message: 'Enter your password to delete the organization' })
  @MaxLength(256)
  password!: string;
}
