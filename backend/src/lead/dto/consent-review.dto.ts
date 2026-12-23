import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, IsArray, IsOptional, IsUUID, ValidateNested } from 'class-validator';
import { OutreachChoiceDto } from '@/outreach/outreach.dto';

export class LeadIdsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  leadIds!: string[];
}

/** All Leads → Needs review, many at once, with when to call them (read only with OUTREACH_SCHEDULING_ENABLED). */
export class ApproveReviewsDto extends LeadIdsDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => OutreachChoiceDto)
  outreach?: OutreachChoiceDto;
}
