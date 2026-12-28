import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { OutreachChoiceDto } from '@/outreach/outreach.dto';
import { PERMISSIONS } from '@/role/permissions';
import { UpdateLeadDto } from '@/lead/dto/update-lead.dto';
import { ApproveOnImportDto, ApproveRowsDto, ColumnMappingDto, ReviewQueryDto, RowIdsDto } from './dto/review.dto';
import { CommitUploadDto, PreviewUploadDto } from './dto/upload.dto';
import { FileImportEnabledGuard } from './file-import-enabled.guard';
import { FileImportService, type UploadedFileLike } from './file-import.service';
import type { ColumnMapping } from './import-rows';
import { ImportReviewService } from './import-review.service';
import { parseMatchPlan } from './import-matches';

/** Hard ceiling on the request itself; the configured limit is checked with a friendlier message. */
const UPLOAD_CEILING_BYTES = 20 * 1024 * 1024;
const upload = () => FileInterceptor('file', { limits: { fileSize: UPLOAD_CEILING_BYTES, files: 1, fields: 7, fieldSize: 1024 * 1024 } });

function parseJson(raw: string, field: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    throw new AppError('VALIDATION_ERROR', `Invalid ${field}`, [{ path: field, message: `The ${field} is not valid JSON` }]);
  }
}

function parseMapping(raw: string | undefined): ColumnMapping[] | null {
  if (raw === undefined) return null;
  const json = parseJson(raw, 'mapping');
  if (!Array.isArray(json) || json.length > 100) {
    throw new AppError('VALIDATION_ERROR', 'Invalid mapping', [{ path: 'mapping', message: 'The mapping must be a list of at most 100 columns' }]);
  }
  const columns = plainToInstance(ColumnMappingDto, json);
  const errors = columns.flatMap((c, i) =>
    validateSync(c).flatMap((e) => Object.values(e.constraints ?? {}).map((message) => ({ path: `mapping.${i}.${e.property}`, message }))),
  );
  if (errors.length) throw new AppError('VALIDATION_ERROR', 'Invalid mapping', errors);
  return columns;
}

/** The ticked rows; null when the client sent none (an older client's "only the ready" import approves them all). */
function parseApproveRows(raw: string | undefined): number[] | null {
  if (raw === undefined) return null;
  const dto = plainToInstance(ApproveOnImportDto, { approveRows: parseJson(raw, 'approveRows') });
  const errors = validateSync(dto).flatMap((e) => Object.values(e.constraints ?? {}).map((message) => ({ path: 'approveRows', message })));
  if (errors.length) throw new AppError('VALIDATION_ERROR', 'Invalid approval', errors);
  return dto.approveRows ?? [];
}

function parseOutreach(raw: string | undefined): OutreachChoiceDto | undefined {
  if (raw === undefined) return undefined;
  const dto = plainToInstance(OutreachChoiceDto, parseJson(raw, 'outreach'));
  const errors = validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).flatMap((e) =>
    Object.values(e.constraints ?? {}).map((message) => ({ path: `outreach.${e.property}`, message })),
  );
  if (errors.length) throw new AppError('VALIDATION_ERROR', 'Invalid outreach choice', errors);
  return dto;
}

@Controller('integrations/file-import')
@UseGuards(FileImportEnabledGuard)
export class FileImportController {
  constructor(private readonly files: FileImportService) {}

  @Get('config')
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  config() {
    return this.files.limits();
  }

  @Post('preview')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_UPLOAD)
  @UseInterceptors(upload())
  preview(@CurrentAuth() auth: AuthContext, @UploadedFile() file: UploadedFileLike | undefined, @Body() body: PreviewUploadDto) {
    return this.files.preview(auth.organizationId, file, parseMapping(body.mapping), body.sheet ?? null);
  }

  @Post('batches')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_UPLOAD)
  @UseInterceptors(upload())
  commit(@CurrentAuth() auth: AuthContext, @UploadedFile() file: UploadedFileLike | undefined, @Body() body: CommitUploadDto) {
    return this.files.commit(
      { organizationId: auth.organizationId, userId: auth.userId },
      file,
      parseMapping(body.mapping) ?? [],
      body.clientToken,
      body.sheet ?? null,
      parseApproveRows(body.approveRows),
      body.onlyClean === '1',
      parseOutreach(body.outreach),
      body.matches === undefined ? null : parseMatchPlan(parseJson(body.matches, 'matches')),
    );
  }

  @Delete('batches/:id')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_UPLOAD)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.files.remove({ organizationId: auth.organizationId, userId: auth.userId }, id);
  }

  @Get('history')
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  async history(@CurrentAuth() auth: AuthContext) {
    return { imports: await this.files.history(auth.organizationId) };
  }
}

/** Leads imported from uploaded files, waiting for the owner: nothing here contacts anyone until it is approved. */
@Controller('integrations/file-import/review')
@UseGuards(FileImportEnabledGuard)
export class ImportReviewController {
  constructor(private readonly reviews: ImportReviewService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.IMPORT_VIEW)
  list(@CurrentAuth() auth: AuthContext, @Query() q: ReviewQueryDto) {
    return this.reviews.list(auth.organizationId, q);
  }

  @Post('approve')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  approve(@CurrentAuth() auth: AuthContext, @Body() body: ApproveRowsDto) {
    return this.reviews.approve({ organizationId: auth.organizationId, userId: auth.userId }, body.rowIds, body.outreach);
  }

  /** Corrects a waiting lead's details; only the fields sent change. Answers the row as the list shows it. */
  @Patch(':rowId')
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  edit(@CurrentAuth() auth: AuthContext, @Param('rowId', ParseUUIDPipe) rowId: string, @Body() body: UpdateLeadDto) {
    return this.reviews.edit(auth, rowId, body);
  }

  @Post('reject')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.IMPORT_APPROVE)
  reject(@CurrentAuth() auth: AuthContext, @Body() body: RowIdsDto) {
    return this.reviews.reject({ organizationId: auth.organizationId, userId: auth.userId }, body.rowIds);
  }
}
