import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength, ValidateNested } from 'class-validator';
import { OutreachChoiceDto } from '@/outreach/outreach.dto';
import { MAX_START } from '../lead-outreach-start.service';

/** Every lead in Leads → Saved only that matches the list's own filters ("Select all N matching"). */
export class StartOutreachFilterDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @IsOptional()
  @IsUUID()
  agentId?: string;

  @IsOptional()
  @IsBoolean()
  unassigned?: boolean;
}

/** These leads, or every lead matching `filter`. One of the two. */
export class StartOutreachSelectionDto {
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_START)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  leadIds?: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => StartOutreachFilterDto)
  filter?: StartOutreachFilterDto;
}

/** Start outreach for leads saved without calling: now, or from a chosen time. */
export class StartOutreachDto extends StartOutreachSelectionDto {
  @ValidateNested()
  @Type(() => OutreachChoiceDto)
  choice!: OutreachChoiceDto;
}
