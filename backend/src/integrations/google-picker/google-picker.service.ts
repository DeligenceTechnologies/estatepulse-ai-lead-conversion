import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { httpError } from '@/common/errors/app-error';
import type { NangoEnv } from '@/common/utils/interface';
import { NangoError, NangoService } from '../nango/nango.service';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

/**
 * The only scopes a token may carry to reach the browser: the files the person
 * picks, and who they are. A token that can do more (an account connected when
 * RealtyVA still asked for every spreadsheet) is never handed out.
 */
const BROWSER_SAFE_SCOPES: ReadonlySet<string> = new Set([
  DRIVE_FILE_SCOPE,
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
]);

const TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo';
const TOKENINFO_TIMEOUT_MS = 10_000;

/** What Google's file picker needs to open in the browser, for one connected account. */
export interface GooglePickerSession {
  /** A short-lived Google access token limited to drive.file and the account's identity. */
  accessToken: string;
  /** GOOGLE_PICKER_API_KEY: public by design, restricted to our website in Google Cloud. */
  apiKey: string;
  /** The Google Cloud project number. Without it a picked file is not shared with RealtyVA. */
  appId: string;
  /** The only kind of file to offer. */
  mimeType: string;
}

interface TokenInfo {
  scopes: string[];
  clientId: string;
}

/** The connected account a picker is opened for. */
export interface PickerConnection {
  providerConfigKey: string;
  nangoConnectionId: string;
  connectedById: string | null;
}

/**
 * Opens Google's file picker on a connected Google account. With the
 * drive.file scope RealtyVA can read only the files the person picks there, so
 * the picker is how a spreadsheet or form is chosen.
 *
 * The picker runs in the browser and lists the account's Drive, so it is only
 * opened for the person who authorized that account, and only with a token
 * that can do nothing beyond drive.file. The token is never logged or stored.
 */
@Injectable()
export class GooglePickerService implements OnModuleInit {
  private readonly logger = new Logger(GooglePickerService.name);
  private readonly apiKey: string | null;

  constructor(
    config: ConfigService<NangoEnv, true>,
    private readonly nango: NangoService,
  ) {
    this.apiKey = config.get('GOOGLE_PICKER_API_KEY', { infer: true })?.trim() || null;
  }

  onModuleInit(): void {
    if (!this.apiKey && this.nango.configured) {
      this.logger.warn('GOOGLE_PICKER_API_KEY is unset: nobody can choose a new Google Sheet or Form. Ones already set up keep syncing.');
    }
  }

  /** Throws NangoError REAUTH when the grant is dead; every other refusal is an HTTP error in words for the person. */
  async open(userId: string, connection: PickerConnection, mimeType: string, label: string): Promise<GooglePickerSession> {
    if (!this.apiKey) {
      throw httpError(503, 'INTEGRATION_NOT_CONFIGURED', `Choosing a file from Google Drive is not set up on this server yet. Please contact support.`);
    }
    let grant = await this.grant(connection, false);
    // Whoever authorized the account last (a reconnect may be someone else's Google account), else who connected it.
    if ((grant.userId ?? connection.connectedById) !== userId) {
      throw httpError(
        403,
        'GOOGLE_PICKER_NOT_YOURS',
        `Only the person who connected this Google account can choose a file from its Drive. Ask them to choose it, or connect your own ${label} account.`,
      );
    }

    let info = await this.inspect(grant.accessToken);
    if (!info) {
      // Google no longer accepts it although it had not expired: get a new one once.
      grant = await this.grant(connection, true);
      info = await this.inspect(grant.accessToken);
      if (!info) throw new NangoError('REAUTH', 'Google does not accept the access token of this connection', 401);
    }

    if (!info.scopes.includes(DRIVE_FILE_SCOPE) || info.scopes.some((s) => !BROWSER_SAFE_SCOPES.has(s))) {
      throw httpError(
        409,
        'GOOGLE_PICKER_RECONNECT',
        'To choose a file, press Reconnect on this account and allow access to the Google Drive files you use with RealtyVA. Then choose the file here.',
      );
    }
    const appId = /^(\d+)-/.exec(info.clientId)?.[1];
    if (!appId) throw httpError(502, 'INTEGRATION_UNAVAILABLE', 'Could not reach Google. Try again shortly.');
    return { accessToken: grant.accessToken, apiKey: this.apiKey, appId, mimeType };
  }

  private async grant(connection: PickerConnection, forceRefresh: boolean): Promise<{ accessToken: string; userId: string | null }> {
    const remote = await this.nango.getConnection(connection.providerConfigKey, connection.nangoConnectionId, forceRefresh);
    const c = remote.credentials as { type?: string; access_token?: unknown };
    if (c.type !== 'OAUTH2' || typeof c.access_token !== 'string' || !c.access_token) {
      throw new NangoError('REAUTH', 'The connection holds no usable credential', 404);
    }
    return { accessToken: c.access_token, userId: this.nango.ownerOf(remote).userId };
  }

  /**
   * What Google says the token may do and which OAuth client it belongs to; null
   * when Google does not accept it. Asked of Google, not assumed from what was
   * requested: a person can untick a permission on the consent screen.
   */
  private async inspect(accessToken: string): Promise<TokenInfo | null> {
    let status: number;
    let body: { scope?: unknown; aud?: unknown } | null;
    try {
      const res = await fetch(TOKENINFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ access_token: accessToken }).toString(),
        signal: AbortSignal.timeout(TOKENINFO_TIMEOUT_MS),
      });
      status = res.status;
      body = (await res.json().catch(() => null)) as typeof body;
    } catch (error) {
      this.logger.warn(`Could not reach Google to check a token: ${(error as Error).name}`);
      throw httpError(502, 'INTEGRATION_UNAVAILABLE', 'Could not reach Google. Try again shortly.');
    }
    if (status === 400 || status === 401) return null;
    if (status !== 200 || typeof body?.scope !== 'string' || typeof body.aud !== 'string') {
      this.logger.warn(`Google did not describe a token (HTTP ${status})`);
      throw httpError(502, 'INTEGRATION_UNAVAILABLE', 'Could not reach Google. Try again shortly.');
    }
    return { scopes: body.scope.split(/\s+/).filter(Boolean), clientId: body.aud };
  }
}
