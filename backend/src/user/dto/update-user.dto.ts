import { OmitType, PartialType } from '@nestjs/mapped-types';
import { ArrayMaxSize, ArrayUnique, IsArray, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ALL_PERMISSIONS } from '@/role/permissions';
import { CreateUserDto } from './create-user.dto';

/** A user cannot be moved to another organization. */
export class UpdateUserDto extends PartialType(OmitType(CreateUserDto, ['orgId'] as const)) {
  /** Sets a new password for the user (an admin reset). */
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  /**
   * Permissions for this member alone, on top of their roles; the list replaces what they had. Only
   * what a role could give is kept (withBasePermissions), and never more than the editor holds.
   */
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(100)
  @IsIn(ALL_PERMISSIONS, { each: true, message: 'each value in extraPermissions must be a known permission' })
  extraPermissions?: string[];
}
