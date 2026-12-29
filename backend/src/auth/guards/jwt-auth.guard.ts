import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { PrismaService } from '@/common/prisma/prisma.service';
import { effectivePermissions } from '@/role/permissions';
import { AuthErrorCode, IS_PUBLIC_KEY, authError } from '../auth.constants';
import { AuthTokenService } from '../auth-token.service';
import type { AuthContext } from '../auth.types';

/** lastSeenAt is written at most this often per session. */
const LAST_SEEN_THROTTLE_MS = 60_000;

/**
 * Global guard: every route needs a valid access token unless marked @Public().
 *
 * The session row is checked on every request, so logout, logout-all and a
 * password change take effect immediately instead of when the access token
 * expires.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: AuthTokenService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic || context.getType() !== 'http') {
      return true;
    }

    const request = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const token = extractBearerToken(request);
    if (!token) {
      throw authError(HttpStatus.UNAUTHORIZED, 'Authentication required.', AuthErrorCode.UNAUTHENTICATED);
    }

    const payload = this.tokens.verifyAccessToken(token);

    const session = await this.readSession(payload.sid);

    if (!session || session.userId !== payload.sub || session.revokedAt) {
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'This session is no longer active. Please log in again.',
        AuthErrorCode.SESSION_REVOKED,
      );
    }
    if (session.expiresAt.getTime() <= Date.now()) {
      throw authError(
        HttpStatus.UNAUTHORIZED,
        'Your session has expired. Please log in again.',
        AuthErrorCode.SESSION_EXPIRED,
      );
    }
    if (session.userStatus !== 'active' || session.orgStatus !== 'active') {
      throw authError(HttpStatus.FORBIDDEN, 'This account is inactive.', AuthErrorCode.ACCOUNT_INACTIVE);
    }

    if (Date.now() - session.lastSeenAt.getTime() > LAST_SEEN_THROTTLE_MS) {
      // Best effort: a failed bookkeeping write must not fail the request.
      this.prisma.userSession
        .update({ where: { id: payload.sid }, data: { lastSeenAt: new Date() } })
        .catch(() => undefined);
    }

    request.auth = {
      userId: payload.sub,
      organizationId: payload.orgId,
      sessionId: payload.sid,
      roleIds: session.roles.map((role) => role.id),
      permissions: effectivePermissions(session.roles, session.extraPermissions),
    };
    return true;
  }

  /**
   * The session with its member, their organization and their roles, in one query: this runs on every
   * request, and read through the relations it is five queries, one after another.
   */
  private async readSession(sessionId: string): Promise<SessionRow | undefined> {
    if (!UUID.test(sessionId ?? '')) return undefined;
    const rows = await this.prisma.$queryRaw<SessionRow[]>`
      SELECT s.user_id            AS "userId",
             s.expires_at         AS "expiresAt",
             s.revoked_at         AS "revokedAt",
             s.last_seen_at       AS "lastSeenAt",
             u.status::text       AS "userStatus",
             o.status::text       AS "orgStatus",
             u.extra_permissions  AS "extraPermissions",
             COALESCE(
               (SELECT json_agg(json_build_object('id', r.id, 'isSystem', r.is_system, 'permissions', r.permissions))
                  FROM user_roles AS ur
                  JOIN roles AS r ON r.id = ur.role_id
                 WHERE ur.user_id = u.id),
               '[]'::json
             )                    AS "roles"
        FROM user_sessions AS s
        JOIN users AS u ON u.id = s.user_id
        JOIN organizations AS o ON o.id = u.organization_id
       WHERE s.id = ${sessionId}::uuid`;
    return rows[0];
  }
}

interface SessionRow {
  userId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date;
  userStatus: string;
  orgStatus: string;
  extraPermissions: string[];
  roles: { id: string; isSystem: boolean; permissions: string[] }[];
}

/** A session id that is not a UUID names no session, and must not reach the ::uuid cast. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractBearerToken(request: Request): string | undefined {
  const [scheme, token] = request.headers.authorization?.split(' ') ?? [];
  return scheme?.toLowerCase() === 'bearer' && token ? token : undefined;
}
