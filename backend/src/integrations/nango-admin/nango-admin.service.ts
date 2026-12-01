import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ApiProvider, ApiPublicIntegration, Nango } from '@nangohq/node';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { NangoEnv } from '@/common/utils/interface';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { ConnectionsService } from '../connections/connections.service';
import { NangoService } from '../nango/nango.service';
import { OAuthEnvCredentials, type EnvOAuthApp } from '../nango/oauth-env';
import type { CatalogQueryDto, CreateNangoIntegrationDto, DeleteNangoIntegrationQueryDto, UpdateNangoIntegrationDto } from './nango-admin.dto';

/** Nango's integration credentials (`@nangohq/types` is not a direct dependency). */
type ApiPublicIntegrationCredentials = NonNullable<Parameters<Nango['updateIntegration']>[1]['credentials']>;

/** Which credential fields a provider's auth mode takes. Anything else (API key, basic, none…) is entered per connection. */
type CredentialKind = 'oauth' | 'app' | 'custom' | 'none';

export function credentialKindOf(authMode: string | null | undefined): CredentialKind {
  switch (authMode) {
    case 'OAUTH2':
    case 'OAUTH1':
    case 'TBA':
    case 'MCP_OAUTH2':
      return 'oauth';
    case 'APP':
      return 'app';
    case 'CUSTOM':
      return 'custom';
    default:
      return 'none';
  }
}

export interface NangoAccess {
  allowed: boolean;
  /** Why not, in a sentence, when not allowed. */
  reason: string | null;
  nangoConfigured: boolean;
  oauthCallbackUrl: string;
}

export interface CatalogEntry {
  provider: string;
  displayName: string;
  logoUrl: string | null;
  authMode: string | null;
  credentialKind: CredentialKind;
  categories: string[];
  docsUrl: string | null;
  /** EstatePulse has an adapter: customers can use it once it is added. */
  supported: boolean;
  /** Scopes to request: the adapter's when supported, else Nango's defaults. */
  suggestedScopes: string[];
  /** Keys of the integrations already made from this provider. */
  configuredKeys: string[];
  /** Signs in through Google: the setup screen shows Google's checklist and checks the client ID format. */
  google: boolean;
  /** The OAuth client ID and secret are in the server's .env: adding it needs no typing. */
  envCredentials: boolean;
  /** The .env variables that would hold them (names only). */
  envVars: string[];
}

export interface ManagedIntegration {
  uniqueKey: string;
  provider: string;
  displayName: string;
  logoUrl: string | null;
  authMode: string | null;
  credentialKind: CredentialKind;
  missingFields: string[];
  supported: boolean;
  requiredScopes: string[];
  /** Accounts organizations have connected through it (not disconnected). */
  liveConnections: number;
  google: boolean;
  /** A stored credential that will make every connect fail (e.g. an email saved as the client ID). */
  credentialProblem: string | null;
  /** Scopes EstatePulse's adapter needs that this integration does not request. */
  missingScopes: string[];
  envCredentials: boolean;
  /** The stored client ID differs from the .env one (the .env was changed since). */
  envDiffers: boolean;
  envVars: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

/** Never a secret: only whether one is stored. */
export interface ManagedIntegrationDetail extends ManagedIntegration {
  credentials: {
    type: string | null;
    clientId: string | null;
    hasClientSecret: boolean;
    scopes: string[];
    appId: string | null;
    appLink: string | null;
    hasPrivateKey: boolean;
  } | null;
  webhookUrl: string | null;
  oauthCallbackUrl: string;
}

/** Google's OAuth client ids: "<project number>-<id>.apps.googleusercontent.com". */
const GOOGLE_CLIENT_ID = /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i;

/** Whether a catalog provider signs in through Google's OAuth (Sheets, Forms, Calendar, Drive…). */
export const isGoogleOAuth = (p: ApiProvider | null | undefined): boolean =>
  Boolean(p && typeof (p as { authorization_url?: unknown }).authorization_url === 'string' && (p as { authorization_url: string }).authorization_url.includes('accounts.google.com'));

/**
 * What is wrong with an OAuth client id, in a sentence, or null. Catches the
 * mistakes that otherwise only surface as "invalid_client" in the customer's
 * consent popup: an email pasted as the id, or a non-Google id on a Google provider.
 */
export function clientIdProblem(clientId: string | null | undefined, google: boolean): string | null {
  const id = (clientId ?? '').trim();
  if (!id) return null;
  if (id.includes('@')) return 'The client ID looks like an email address. Paste the OAuth client ID from the provider’s developer console instead.';
  if (/\s/.test(id)) return 'The client ID contains spaces. Copy it again without extra characters.';
  if (google && !GOOGLE_CLIENT_ID.test(id)) {
    return 'That is not a Google OAuth client ID. In Google Cloud Console → APIs & Services → Credentials, copy the ID of a "Web application" OAuth client; it ends in .apps.googleusercontent.com.';
  }
  return null;
}

/** "a b,c\nd" -> ['a','b','c','d'], deduplicated, order kept. */
export function parseScopes(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean))];
}

const scopesOf = (value: unknown): string[] => (typeof value === 'string' ? parseScopes(value) : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/**
 * Manages the integrations of OUR Nango environment from inside the app, so
 * nobody has to open the Nango dashboard to add Google Sheets, rotate a
 * client secret or remove a provider.
 *
 * A Nango integration is shared by every organization on this server, so this
 * is a platform operator's tool: allowed only for the emails in
 * NANGO_ADMIN_EMAILS (and the caller must also hold "integration.update").
 * Client secrets and private keys are write-only: they are sent to Nango and
 * never returned to a browser.
 */
@Injectable()
export class NangoAdminService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NangoAdminService.name);
  private readonly adminEmails: ReadonlySet<string>;
  private readonly autoSetup: boolean;

  constructor(
    config: ConfigService<NangoEnv, true>,
    private readonly nango: NangoService,
    private readonly adapters: AdapterRegistry,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly connections: ConnectionsService,
    private readonly envApps: OAuthEnvCredentials,
  ) {
    this.autoSetup = config.get('NANGO_AUTO_SETUP', { infer: true }) !== false;
    const raw = config.get('NANGO_ADMIN_EMAILS', { infer: true }) ?? '';
    this.adminEmails = new Set(
      raw
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );
  }

  /**
   * At startup, makes Nango match the .env for every provider EstatePulse supports:
   *
   * - OAuth (Google, HubSpot, Calendly, Airtable…): the app's client ID and secret
   *   live in the .env only. Missing in Nango → created; stored keys differ from
   *   the .env → updated (the .env wins, so rotating a secret is "edit .env, restart").
   * - API key / basic (Tally, Jotform, Cal.com…): no app credentials exist; each
   *   customer types their own key in Nango's Connect window when connecting.
   *   Missing in Nango → created empty.
   *
   * Off with NANGO_AUTO_SETUP=false. Best effort: logs, never blocks startup.
   */
  onApplicationBootstrap(): void {
    if (!this.autoSetup || !this.nango.configured) return;
    void this.syncWithEnv().catch((error) => this.logger.warn(`Nango sync with .env skipped: ${(error as Error).message}`));
  }

  private async syncWithEnv(): Promise<void> {
    const [providers, configured] = await Promise.all([this.nango.listCatalog(), this.freshConfigured()]);
    const ready: string[] = [];
    const needsKeys: string[] = [];

    for (const adapter of this.adapters.all()) {
      const provider = providers.find((p) => p.name === adapter.provider);
      if (!provider) continue;
      const kind = credentialKindOf(provider.auth_mode);
      const google = isGoogleOAuth(provider);
      const existing = configured.filter((c) => c.provider === provider.name);

      if (kind === 'none') {
        if (!existing.length) await this.tryCreate(provider.name, null, 'no app credentials needed; customers enter their own key when connecting');
        ready.push(provider.name);
        continue;
      }
      if (kind !== 'oauth') continue; // GitHub-App style providers stay manual (Manage Nango).

      const half = this.envApps.halfSet(provider.name, google);
      if (half) this.logger.warn(`${half} is set but its pair is empty: ${provider.name} cannot use it.`);
      const env = this.envApps.for(provider.name, google);
      if (!env) {
        if (!existing.length) needsKeys.push(`${provider.name} (${this.envApps.names(provider.name, google).join(', ')})`);
        else ready.push(`${provider.name} (keys stored in Nango)`);
        continue;
      }
      const problem = clientIdProblem(env.clientId, google);
      if (problem) {
        this.logger.error(`${env.source}_CLIENT_ID in the .env is invalid for ${provider.name}: ${problem}`);
        continue;
      }

      if (!existing.length) {
        const credentials = this.credentialsFor('oauth', provider.auth_mode, {}, null, google, env, provider.name);
        if (await this.tryCreate(provider.name, credentials, `keys from ${env.source}_*`)) ready.push(provider.name);
        continue;
      }
      for (const integration of existing) {
        try {
          const current = await this.nango.getIntegration(integration.unique_key, true);
          const stored = (current.credentials ?? {}) as { client_id?: string | null; client_secret?: string | null };
          if (stored.client_id !== env.clientId || stored.client_secret !== env.clientSecret) {
            const credentials = this.credentialsFor('oauth', provider.auth_mode, { fromEnv: true }, current, google, env, provider.name);
            await this.nango.updateIntegration(integration.unique_key, credentials ? { credentials } : {});
            this.logger.log(`Nango integration "${integration.unique_key}" updated to the keys in ${env.source}_*`);
          }
          ready.push(integration.unique_key);
        } catch (error) {
          this.logger.warn(`Could not sync Nango integration "${integration.unique_key}" with the .env: ${(error as Error).message}`);
        }
      }
    }

    if (ready.length) this.logger.log(`Nango ready: ${ready.join(', ')}`);
    if (needsKeys.length) this.logger.warn(`Not connectable until their OAuth keys are in the .env: ${needsKeys.join('; ')}`);
  }

  private async tryCreate(provider: string, credentials: ApiPublicIntegrationCredentials | null, why: string): Promise<boolean> {
    try {
      await this.nango.createIntegration({ provider, unique_key: provider, ...(credentials ? { credentials } : {}) });
      this.logger.log(`Nango integration "${provider}" created (${why})`);
      return true;
    } catch (error) {
      this.logger.warn(`Could not create Nango integration "${provider}": ${(error as Error).message}`);
      return false;
    }
  }

  async access(auth: AuthContext): Promise<NangoAccess> {
    const base = { nangoConfigured: this.nango.configured, oauthCallbackUrl: this.nango.oauthCallbackUrl };
    if (!this.adminEmails.size) return { ...base, allowed: false, reason: 'No platform operators are set up (NANGO_ADMIN_EMAILS is empty).' };
    const email = await this.emailOf(auth);
    if (!email || !this.adminEmails.has(email)) return { ...base, allowed: false, reason: 'Only platform operators can manage Nango integrations.' };
    if (!this.nango.configured) return { ...base, allowed: false, reason: 'Nango is not configured on this server (NANGO_SECRET_KEY is unset).' };
    return { ...base, allowed: true, reason: null };
  }

  async catalog(auth: AuthContext, query: CatalogQueryDto): Promise<CatalogEntry[]> {
    await this.assertOperator(auth);
    const [providers, configured] = await Promise.all([this.nango.listCatalog(), this.freshConfigured()]);
    const keysByProvider = new Map<string, string[]>();
    for (const c of configured) keysByProvider.set(c.provider, [...(keysByProvider.get(c.provider) ?? []), c.unique_key]);

    const q = query.search?.toLowerCase().replace(/\s+/g, ' ').trim() ?? '';
    // "google sheet" should find "google-sheet": compare with separators removed too.
    const squashed = q.replace(/[\s._-]+/g, '');
    const score = (p: ApiProvider): number => {
      if (!q) return 0;
      const name = p.name.toLowerCase();
      const display = (p.display_name ?? '').toLowerCase();
      const flat = (s: string) => s.replace(/[\s._-]+/g, '');
      if (name === q || display === q || flat(name) === squashed || flat(display) === squashed) return 4;
      if (name.startsWith(q) || display.startsWith(q) || flat(display).startsWith(squashed)) return 3;
      if (name.includes(q) || display.includes(q) || flat(name).includes(squashed) || flat(display).includes(squashed)) return 2;
      if ((p.categories ?? []).some((c) => c.toLowerCase().includes(q))) return 1;
      return -1;
    };

    return providers
      .map((p) => ({ p, s: score(p) }))
      .filter(({ s }) => s >= 0)
      .sort(
        (a, b) =>
          b.s - a.s ||
          Number(Boolean(this.adapters.get(b.p.name))) - Number(Boolean(this.adapters.get(a.p.name))) ||
          (a.p.display_name ?? a.p.name).localeCompare(b.p.display_name ?? b.p.name),
      )
      .slice(0, query.limit)
      .map(({ p }) => this.catalogEntry(p, keysByProvider.get(p.name) ?? []));
  }

  async list(auth: AuthContext): Promise<ManagedIntegration[]> {
    await this.assertOperator(auth);
    const [configured, providers, counts] = await Promise.all([this.freshConfigured(), this.catalogQuietly(), this.liveCounts()]);
    const byName = new Map(providers.map((p) => [p.name, p]));
    // The stored credentials are read to flag a broken client ID or missing scopes; they never leave this service.
    const stored = await Promise.all(configured.map((c) => this.nango.getIntegration(c.unique_key, true).catch(() => null)));
    return configured
      .map((c, i) => this.managed(c, byName.get(c.provider) ?? null, counts.get(c.unique_key) ?? 0, stored[i]))
      .sort((a, b) => Number(b.supported) - Number(a.supported) || a.displayName.localeCompare(b.displayName));
  }

  async detail(auth: AuthContext, uniqueKey: string): Promise<ManagedIntegrationDetail> {
    await this.assertOperator(auth);
    return this.detailOf(uniqueKey);
  }

  async create(auth: AuthContext, input: CreateNangoIntegrationDto): Promise<ManagedIntegrationDetail> {
    await this.assertOperator(auth);
    const provider = await this.nango.catalogProvider(input.provider);
    if (!provider) throw httpError(422, 'NANGO_UNKNOWN_PROVIDER', `Nango has no provider called "${input.provider}".`);

    const uniqueKey = input.uniqueKey || input.provider;
    const existing = await this.freshConfigured();
    if (existing.some((c) => c.unique_key === uniqueKey)) {
      throw httpError(409, 'NANGO_INTEGRATION_EXISTS', `An integration with the key "${uniqueKey}" already exists. Pick another key, or edit the existing one.`);
    }

    const kind = credentialKindOf(provider.auth_mode);
    const google = isGoogleOAuth(provider);
    const credentials = this.credentialsFor(kind, provider.auth_mode, input, null, google, this.envApps.for(provider.name, google), provider.name);
    await this.nango.createIntegration({
      provider: input.provider,
      unique_key: uniqueKey,
      ...(input.displayName ? { display_name: input.displayName } : {}),
      ...(credentials ? { credentials } : {}),
    });

    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'nango.integration_created',
      entityType: 'nango_integration',
      payload: { uniqueKey, provider: input.provider, scopes: parseScopes(input.scopes) },
    });
    this.logger.log(`Nango integration "${uniqueKey}" (${input.provider}) created by user ${auth.userId}`);
    return this.detailOf(uniqueKey);
  }

  async update(auth: AuthContext, uniqueKey: string, input: UpdateNangoIntegrationDto): Promise<ManagedIntegrationDetail> {
    await this.assertOperator(auth);
    const current = await this.nango.getIntegration(uniqueKey, true);
    const provider = await this.catalogQuietly().then((all) => all.find((p) => p.name === current.provider) ?? null);
    const authMode = provider?.auth_mode ?? (current.credentials as { type?: string } | undefined)?.type ?? null;
    const kind = credentialKindOf(authMode);

    const google = isGoogleOAuth(provider);
    const env = input.fromEnv ? this.envApps.for(current.provider, google) : null;
    if (input.fromEnv && !env) throw httpError(422, 'VALIDATION_ERROR', `No OAuth app for ${current.provider} in the server's .env (${this.envApps.names(current.provider, google).join(', ')}).`);
    const touchesCredentials =
      Boolean(env) ||
      ['clientId', 'clientSecret', 'scopes', 'appId', 'appLink', 'privateKey'].some(
        (k) => (input as Record<string, unknown>)[k] !== undefined && (input as Record<string, unknown>)[k] !== '',
      );
    const credentials = touchesCredentials ? this.credentialsFor(kind, authMode, input, current, google, env, current.provider) : null;
    if (!credentials && input.displayName === undefined) throw httpError(422, 'VALIDATION_ERROR', 'Nothing to change.');

    await this.nango.updateIntegration(uniqueKey, {
      ...(input.displayName !== undefined ? { display_name: input.displayName || current.provider } : {}),
      ...(credentials ? { credentials } : {}),
    });

    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'nango.integration_updated',
      entityType: 'nango_integration',
      payload: {
        uniqueKey,
        displayName: input.displayName ?? null,
        clientIdChanged: Boolean(input.clientId),
        secretRotated: Boolean(input.clientSecret || input.privateKey),
        scopes: input.scopes !== undefined ? parseScopes(input.scopes) : null,
      },
    });
    return this.detailOf(uniqueKey);
  }

  async remove(auth: AuthContext, uniqueKey: string, query: DeleteNangoIntegrationQueryDto): Promise<{ deleted: true; connectionsAffected: number }> {
    await this.assertOperator(auth);
    if (query.confirm !== uniqueKey) throw httpError(422, 'VALIDATION_ERROR', `Type the integration key "${uniqueKey}" to confirm.`);

    const live = await this.prisma.integrationConnection.findMany({
      where: { providerConfigKey: uniqueKey, status: { not: 'disconnected' } },
      select: { nangoConnectionId: true },
    });
    if (live.length && !query.force) {
      throw httpError(
        409,
        'NANGO_INTEGRATION_IN_USE',
        `${live.length} connected account${live.length === 1 ? '' : 's'} use${live.length === 1 ? 's' : ''} this integration. Deleting it disconnects them in every organization.`,
        { connections: live.length },
      );
    }

    // Nango deletes the integration's connections with it; the organizations' rows are closed to match, with the reason.
    await this.nango.deleteIntegration(uniqueKey);
    for (const row of live) {
      try {
        await this.connections.markRemoved(row.nangoConnectionId, 'This integration was removed by the EstatePulse team. Connect again once it is available.');
      } catch (error) {
        this.logger.warn(`Could not flag connection ${row.nangoConnectionId} after deleting "${uniqueKey}": ${(error as Error).message}`);
      }
    }

    this.audit.quietly({
      orgId: auth.organizationId,
      actorType: 'user',
      actorId: auth.userId,
      action: 'nango.integration_deleted',
      entityType: 'nango_integration',
      payload: { uniqueKey, connectionsAffected: live.length },
    });
    this.logger.warn(`Nango integration "${uniqueKey}" deleted by user ${auth.userId} (${live.length} connection(s) affected)`);
    return { deleted: true, connectionsAffected: live.length };
  }

  /**
   * The credentials to send for `kind`. On an update (`current` set), a blank
   * secret or key keeps the stored one, read from Nango server-side.
   */
  private credentialsFor(
    kind: CredentialKind,
    authMode: string | null,
    input: Partial<CreateNangoIntegrationDto & UpdateNangoIntegrationDto>,
    current: ApiPublicIntegration | null,
    google: boolean,
    /** OAuth app from the .env: fills a blank client ID / secret on create, or replaces the stored ones on an update with fromEnv. */
    env: EnvOAuthApp | null = null,
    provider: string | null = null,
  ): ApiPublicIntegrationCredentials | null {
    const stored = (current?.credentials ?? {}) as {
      type?: string;
      client_id?: string | null;
      client_secret?: string | null;
      scopes?: string | null;
      app_id?: string | null;
      app_link?: string | null;
      private_key?: string | null;
    };
    const pick = (given: string | undefined, kept: string | null | undefined) => (given ? given : kept || '');
    const missing = (fields: [string, string][]) => {
      const gone = fields.filter(([, v]) => !v).map(([label]) => label);
      if (gone.length) throw httpError(422, 'VALIDATION_ERROR', `${gone.join(' and ')} ${gone.length === 1 ? 'is' : 'are'} required for this provider.`);
    };

    if (kind === 'none') {
      if (input.clientId || input.clientSecret || input.appId || input.privateKey) {
        throw httpError(422, 'VALIDATION_ERROR', 'This provider takes no app credentials: each customer enters their own key when connecting.');
      }
      return null;
    }

    // Typed > .env > what Nango already stores. On create nothing is stored, so .env fills the blanks.
    const clientId = pick(input.clientId, env?.clientId ?? stored.client_id);
    const clientSecret = pick(input.clientSecret, env?.clientSecret ?? stored.client_secret);
    const defaultScopes = current ? scopesOf(stored.scopes) : env?.scopes ? parseScopes(env.scopes) : [...(this.adapters.get(provider ?? '')?.requiredScopes ?? [])];
    const scopes = (input.scopes !== undefined && input.scopes !== '' ? parseScopes(input.scopes) : defaultScopes).join(',');
    const appId = pick(input.appId, stored.app_id);
    const appLink = pick(input.appLink, stored.app_link);
    const privateKey = pick(input.privateKey, stored.private_key);

    if (kind === 'oauth' || kind === 'custom') {
      const problem = clientIdProblem(clientId, google);
      if (problem) throw httpError(422, 'VALIDATION_ERROR', !input.clientId && env ? `${env.source}_CLIENT_ID in the .env: ${problem}` : problem);
    }

    if (kind === 'oauth') {
      if (!clientId || !clientSecret) {
        const gone = [!clientId && 'Client ID', !clientSecret && 'Client secret'].filter(Boolean).join(' and ');
        const hint = provider ? ` Enter ${gone === 'Client ID' || gone === 'Client secret' ? 'it' : 'them'}, or set ${this.envApps.names(provider, google).join(', ')} in the server's .env.` : '';
        throw httpError(422, 'VALIDATION_ERROR', `${gone} ${gone.includes(' and ') ? 'are' : 'is'} required.${hint}`);
      }
      const type = (authMode === 'OAUTH1' || authMode === 'TBA' || authMode === 'MCP_OAUTH2' ? authMode : 'OAUTH2') as 'OAUTH2';
      return { type, client_id: clientId, client_secret: clientSecret, ...(scopes ? { scopes } : {}) };
    }
    if (kind === 'app') {
      missing([
        ['App ID', appId],
        ['App link', appLink],
        ['Private key', privateKey],
      ]);
      return { type: 'APP', app_id: appId, app_link: appLink, private_key: privateKey };
    }
    missing([
      ['Client ID', clientId],
      ['Client secret', clientSecret],
      ['App ID', appId],
      ['App link', appLink],
      ['Private key', privateKey],
    ]);
    return { type: 'CUSTOM', client_id: clientId, client_secret: clientSecret, app_id: appId, app_link: appLink, private_key: privateKey };
  }

  private async detailOf(uniqueKey: string): Promise<ManagedIntegrationDetail> {
    const [integration, providers, counts] = await Promise.all([this.nango.getIntegration(uniqueKey, true), this.catalogQuietly(), this.liveCounts(uniqueKey)]);
    const provider = providers.find((p) => p.name === integration.provider) ?? null;
    const c = (integration.credentials ?? null) as {
      type?: string;
      client_id?: string | null;
      client_secret?: string | null;
      scopes?: string | null;
      app_id?: string | null;
      app_link?: string | null;
      private_key?: string | null;
    } | null;
    return {
      ...this.managed(integration, provider, counts.get(uniqueKey) ?? 0),
      credentials: c
        ? {
            type: c.type ?? null,
            clientId: c.client_id ?? null,
            hasClientSecret: Boolean(c.client_secret),
            scopes: scopesOf(c.scopes),
            appId: c.app_id ?? null,
            appLink: c.app_link ?? null,
            hasPrivateKey: Boolean(c.private_key),
          }
        : null,
      webhookUrl: integration.webhook_url ?? null,
      oauthCallbackUrl: this.nango.oauthCallbackUrl,
    };
  }

  private managed(c: ApiPublicIntegration, provider: ApiProvider | null, liveConnections: number, stored: ApiPublicIntegration | null = c): ManagedIntegration {
    const adapter = this.adapters.get(c.provider);
    const creds = (stored?.credentials ?? null) as { type?: string; client_id?: string | null; scopes?: string | null } | null;
    const authMode = provider?.auth_mode ?? creds?.type ?? null;
    const kind = credentialKindOf(authMode);
    return {
      uniqueKey: c.unique_key,
      provider: c.provider,
      displayName: c.display_name || provider?.display_name || c.provider,
      logoUrl: c.logo || provider?.logo_url || null,
      authMode,
      credentialKind: kind,
      missingFields: c.missing_fields ?? [],
      supported: Boolean(adapter),
      requiredScopes: [...(adapter?.requiredScopes ?? [])],
      liveConnections,
      google: isGoogleOAuth(provider),
      credentialProblem: creds && (kind === 'oauth' || kind === 'custom') ? clientIdProblem(creds.client_id, isGoogleOAuth(provider)) : null,
      missingScopes: creds ? this.missingScopes(c.provider, scopesOf(creds.scopes)) : [],
      ...this.envInfo(c.provider, kind, isGoogleOAuth(provider), creds?.client_id ?? null),
      createdAt: c.created_at ? new Date(c.created_at).toISOString() : null,
      updatedAt: c.updated_at ? new Date(c.updated_at).toISOString() : null,
    };
  }

  private catalogEntry(p: ApiProvider, configuredKeys: string[]): CatalogEntry {
    const adapter = this.adapters.get(p.name);
    return {
      provider: p.name,
      displayName: p.display_name ?? p.name,
      logoUrl: p.logo_url || null,
      authMode: p.auth_mode ?? null,
      credentialKind: credentialKindOf(p.auth_mode),
      categories: p.categories ?? [],
      docsUrl: p.docs ?? null,
      supported: Boolean(adapter),
      suggestedScopes: adapter ? [...adapter.requiredScopes] : [...((p as { default_scopes?: string[] }).default_scopes ?? [])],
      configuredKeys,
      google: isGoogleOAuth(p),
      envCredentials: this.envInfo(p.name, credentialKindOf(p.auth_mode), isGoogleOAuth(p), null).envCredentials,
      envVars: this.envInfo(p.name, credentialKindOf(p.auth_mode), isGoogleOAuth(p), null).envVars,
    };
  }

  private envInfo(provider: string, kind: CredentialKind, google: boolean, storedClientId: string | null): { envCredentials: boolean; envDiffers: boolean; envVars: string[] } {
    if (kind !== 'oauth') return { envCredentials: false, envDiffers: false, envVars: [] };
    const env = this.envApps.for(provider, google);
    return {
      envCredentials: Boolean(env),
      envDiffers: Boolean(env && storedClientId && env.clientId !== storedClientId),
      envVars: this.envApps.names(provider, google),
    };
  }

  /**
   * Adapter scopes the integration does not request. A broader Google scope
   * covers its read-only form ("spreadsheets" covers "spreadsheets.readonly").
   */
  private missingScopes(provider: string, requested: string[]): string[] {
    const adapter = this.adapters.get(provider);
    if (!adapter || !requested.length) return [];
    const have = new Set(requested);
    return adapter.requiredScopes.filter((s) => !have.has(s) && !(s.endsWith('.readonly') && have.has(s.slice(0, -'.readonly'.length))));
  }

  /** Always fresh here: an operator must see the change they just made. */
  private async freshConfigured(): Promise<ApiPublicIntegration[]> {
    this.nango.forgetConfigured();
    return this.nango.listConfigured();
  }

  /** The catalog is decoration on the list and detail screens: an outage must not hide the integrations. */
  private async catalogQuietly(): Promise<ApiProvider[]> {
    try {
      return await this.nango.listCatalog();
    } catch {
      return [];
    }
  }

  private async liveCounts(uniqueKey?: string): Promise<Map<string, number>> {
    const rows = await this.prisma.integrationConnection.groupBy({
      by: ['providerConfigKey'],
      where: { status: { not: 'disconnected' }, ...(uniqueKey ? { providerConfigKey: uniqueKey } : {}) },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.providerConfigKey, r._count._all]));
  }

  private async emailOf(auth: AuthContext): Promise<string | null> {
    const user = await this.prisma.user.findFirst({ where: { id: auth.userId, orgId: auth.organizationId }, select: { email: true } });
    return user?.email?.trim().toLowerCase() || null;
  }

  private async assertOperator(auth: AuthContext): Promise<void> {
    const access = await this.access(auth);
    if (!access.allowed) throw httpError(403, 'NANGO_ADMIN_FORBIDDEN', access.reason ?? 'Only platform operators can manage Nango integrations.');
  }
}
