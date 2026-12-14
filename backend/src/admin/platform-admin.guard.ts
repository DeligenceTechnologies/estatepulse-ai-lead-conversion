import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { AuthErrorCode, authError } from '@/auth/auth.constants';
import type { AuthContext } from '@/auth/auth.types';
import { isPlatformAdmin } from './platform-admin';

/**
 * Runs after the global JwtAuthGuard, which has already checked the session and put the caller's
 * permissions on the request. Lets through RealtyVA staff only.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { auth } = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    if (!isPlatformAdmin(auth?.permissions)) {
      throw authError(HttpStatus.FORBIDDEN, 'This is for RealtyVA staff only.', AuthErrorCode.FORBIDDEN);
    }
    return true;
  }
}
