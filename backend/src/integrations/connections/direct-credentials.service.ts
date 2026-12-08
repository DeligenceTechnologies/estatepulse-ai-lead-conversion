import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';
import { SecretBoxService } from '@/common/service/secret-box.service';
import { aad } from '@/common/utils/crypto';
import { NangoError } from '../nango/nango.service';

/**
 * The login of a direct connection (one RealtyVA connects itself, not through
 * Nango: custom-email IMAP/SMTP), sealed in `integration_connections.credentials`
 * with AES-256-GCM. The AAD binds it to its organization and row, so a sealed
 * value copied onto another row does not open. Opened only in memory, per use.
 */
@Injectable()
export class DirectCredentialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly box: SecretBoxService,
  ) {}

  get enabled(): boolean {
    return this.box.enabled;
  }

  seal(orgId: string, connectionId: string, secret: unknown): string {
    return this.box.seal(JSON.stringify(secret), aad.connectionCredentials(orgId, connectionId));
  }

  /** The stored login of one connection. MISCONFIGURED when there is none or it cannot be opened (key changed). */
  async open<T>(orgId: string, connectionId: string): Promise<T> {
    const row = await this.prisma.integrationConnection.findFirst({ where: { id: connectionId, orgId }, select: { credentials: true } });
    return this.openSealed<T>(orgId, connectionId, row?.credentials ?? null);
  }

  openSealed<T>(orgId: string, connectionId: string, sealed: string | null): T {
    if (!sealed) throw new NangoError('REAUTH', 'No login is stored for this account. Reconnect it.', 401, null, 'NO_CREDENTIALS');
    try {
      return JSON.parse(this.box.open(sealed, aad.connectionCredentials(orgId, connectionId))) as T;
    } catch {
      // The encryption key changed or the value was tampered with: only a new login fixes it.
      throw new NangoError('REAUTH', 'The stored login for this account can no longer be read. Reconnect it.', 401, null, 'CREDENTIALS_UNREADABLE');
    }
  }
}
