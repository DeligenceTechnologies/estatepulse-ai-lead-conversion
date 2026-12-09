import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { OutreachChoiceDto } from '@/outreach/outreach.dto';
import { MAPPING_TARGETS } from '../import-rows';

export class ColumnMappingDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  fieldKey!: string;

  @IsIn(MAPPING_TARGETS)
  target!: (typeof MAPPING_TARGETS)[number];
}

/** The rows ticked in the preview, approved as they are imported. */
export class ApproveOnImportDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10_000)
  @Transform(({ value }) => (Array.isArray(value) ? [...new Set(value)] : value))
  @IsInt({ each: true })
  @Min(2, { each: true })
  @Max(10_001, { each: true })
  approveRows?: number[];
}

export class RowIdsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  rowIds!: string[];
}

export class ApproveRowsDto extends RowIdsDto {
  /** Read only with OUTREACH_SCHEDULING_ENABLED; without it the leads launch now. */
  @IsOptional()
  @ValidateNested()
  @Type(() => OutreachChoiceDto)
  outreach?: OutreachChoiceDto;
}

export class ReviewQueryDto {
  @IsOptional()
  @IsIn(['pending', 'rejected'])
  state?: 'pending' | 'rejected';

  /** One uploaded file; all of them when absent. */
  @IsOptional()
  @IsUUID()
  sourceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
