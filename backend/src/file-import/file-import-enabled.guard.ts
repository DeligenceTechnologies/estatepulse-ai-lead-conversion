import { CanActivate, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { httpError } from '@/common/errors/app-error';
import type { FileImportEnv } from '@/common/utils/interface';

/** Switched off (FILE_IMPORT_ENABLED=false), every file import and Import Review route answers 404 and the app hides them. */
@Injectable()
export class FileImportEnabledGuard implements CanActivate {
  constructor(private readonly config: ConfigService<FileImportEnv, true>) {}

  canActivate(): boolean {
    if (!this.config.get('FILE_IMPORT_ENABLED', { infer: true })) {
      throw httpError(404, 'FILE_IMPORT_DISABLED', 'File import is not enabled on this server.');
    }
    return true;
  }
}
