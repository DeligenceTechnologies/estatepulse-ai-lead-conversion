import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ApiProvider, ApiPublicIntegration, Nango } from '@nangohq/node';
import { AuditService } from '@/audit/audit.service';
import type { AuthContext } from '@/auth/auth.types';
import { httpError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { isPlatformAdmin } from '@/admin/platform-admin';
import type { NangoEnv } from '@/common/utils/interface';
import { NANGO_WEBHOOK_ROUTE } from '../integrations.constants';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { ConnectionsService } from '../connections/connections.service';
import { NangoService } from '../nango/nango.service';
import { NangoEnvCredentialsSync, type EnvSyncOutcome } from '../nango/env-credentials-sync.service';
import { pickIntegration } from '../providers/providers.service';
import { OAuthEnvCredentials, type EnvKeysInfo, type EnvOAuthApp } from '../nango/oauth-env';
import { clientIdProblem, credentialKindOf, isGoogleOAuth, parseScopes, scopesOf, type CredentialKind } from '../nango/credentials';
import type { CatalogQueryDto, CreateNangoIntegrationDto, DeleteNangoIntegrationQueryDto, UpdateNangoIntegrationDto } from './nango-admin.dto';

/** Nango's integration credentials (`@nangohq/types` is not a direct dependency). */
type ApiPublicIntegrationCredentials = NonNullable<Parameters<Nango['updateIntegration']>[1]['credentials']>;

// Kept importable from here for existing callers.
export { clientIdProblem, credentialKindOf, isGoogleOAuth, parseScopes };

/** Which credential fields a provider's auth mode takes. Anything else (API key, basic, none…) is entered per connection. */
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
  /** RealtyVA has an adapter: customers can use it once it is added. */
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
  /** Which prefix the .env keys come from ('GOOGLE_SHEET', 'GOOGLE'), and the client ID shortened. */
  envSource: string | null;
  envClientIdHint: string | null;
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
  /** Scopes RealtyVA's adapter needs that this integration does not request. */
  missingScopes: string[];
  envCredentials: boolean;
  /** The stored client ID differs from the .env one (the .env was changed since). */
  envDiffers: boolean;
  envVars: string[];
  envSource: string | null;
  envClientIdHint: string | null;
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

/** One provider RealtyVA supports, as the .env and Nango see it: the admin console's ".env setup" table. */
export interface EnvSetupRow {
  provider: string;
  displayName: string;
  logoUrl: string | null;
  credentialKind: CredentialKind;
  google: boolean;
  env: Omit<EnvKeysInfo, 'state'> & {
    /** not_needed: customers type their own key (API key providers). invalid: the .env client ID is unusable. */
    state: EnvKeysInfo['state'] | 'invalid' | 'not_needed';
    problem: string | null;
  };
  nango: {
    /**
     * missing: not added. in_sync: matches the .env. differs: the .env has other keys or scopes.
     * own_keys: keys were typed in the admin console (none in the .env). ready: added, needs no keys.
     * manual: an app-style provider, set up by hand.
     */
    state: 'missing' | 'in_sync' | 'differs' | 'own_keys' | 'ready' | 'manual';
    uniqueKey: string | null;
    /** What Apply changes when state is differs: 'client ID', 'client secret', 'scopes', 'missing fields'. */
    differs: string[];
    liveConnections: number;
  };
  /** What Apply does for it: add it to Nango, put the .env keys on it, or nothing. */
  action: 'create' | 'update' | null;
  /** Why the last apply failed, or why it could not be checked now. */
  error: string | null;
}

export interface EnvSetup {
  rows: EnvSetupRow[];
  /** The server's .env file: whether it exists and when its OAuth keys were last read (re-read when it changes). */
  envFile: { found: boolean; readAt: string | null };
  oauthCallbackUrl: string;
  /** Rows Apply would change. */
  pending: number;
}

export interface EnvApplyResult {
  provider: string;
  displayName: string;
  outcome: EnvSyncOutcome | 'skipped';
  error: string | null;
}

/** How our Nango environment is wired, for the admin console's status card. Never a secret. */
export interface NangoStatus {
  configured: boolean;
  /** Our own Nango (NANGO_HOST set) rather than Nango Cloud. */
  selfHosted: boolean;
  /** Nango's API, e.g. https://nango.example.com. */
  host: string;
  /** Where customers' Connect window loads from. */
  connectUiUrl: string;
  oauthCallbackUrl: string;
  /** Nango's webhooks are checked with a signing key: without one, revoked grants are only noticed on use. */
  webhooksConfigured: boolean;
  /** The URL to register in Nango → Environment Settings → Webhooks. Null without PUBLIC_API_URL. */
  webhookUrl: string | null;
  /** Whether Nango answered just now, how fast, and how many integrations it has. */
  reachable: boolean;
  latencyMs: number | null;
  integrations: number | null;
  error: string | null;
  /** Accounts customers have connected through Nango (not disconnected). */
  liveConnections: number;
  checkedAt: string;
}

/** Google's OAuth client ids: "<project number>-<id>.apps.googleusercontent.com". */
/**
 * Manages the integrations of OUR Nango environment from the admin console, so
 * nobody has to open the Nango dashboard to add Google Sheets, rotate a
 * client secret or remove a provider.
 *
 * A Nango integration is shared by every organization on this server, so this
 * is RealtyVA staff's tool only: the caller must hold `platform.admin` (the
 * admin console's role, which no customer role can be given). The routes live
 * in AdminNangoController behind PlatformAdminGuard, and every method checks
 * again. Client secrets and private keys are write-only: they are sent to
 * Nango and never returned to a browser.
 */
@Injectable()
export class NangoAdminService implements OnApplicationBootstrap {
  private readonly logger = new Logger(NangoAdminService.name);
  private readonly publicApiUrl: string | null;

  constructor(
    config: ConfigService<NangoEnv & { PUBLIC_API_URL?: string }, true>,
    private readonly nango: NangoService,
    private readonly adapters: AdapterRegistry,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly connections: ConnectionsService,
    private readonly envApps: OAuthEnvCredentials,
    private readonly envSync: NangoEnvCredentialsSync,
  ) {
    this.publicApiUrl = (config.get('PUBLIC_API_URL', { infer: true }) ?? '').trim().replace(/\/+$/, '') || null;
    for (const gone of ['NANGO_ADMIN_USER_IDS', 'NANGO_ADMIN_EMAILS', 'NANGO_AUTO_SETUP']) {
      if (process.env[gone]?.trim()) this.logger.warn(`${gone} is no longer read: Nango is managed by RealtyVA staff in the admin console. Remove it from the .env.`);
    }
  }

  /**
   * At startup, makes Nango match the .env for every provider RealtyVA supports:
   *
   * - OAuth (Google, HubSpot, Calendly, Airtable…): the app's client ID and secret
   *   live in the .env only. Missing in Nango → created; stored keys differ from
   *   the .env → updated (the .env wins, so rotating a secret is "edit .env, restart").
   * - API key / basic (Tally, Jotform, Cal.com…): no app credentials exist; each
   *   customer types their own key in Nango's Connect window when connecting.
   *   Missing in Nango → created empty.
   *
   * Best effort: logs, never blocks startup. An integration added or edited in
   * the admin console is left alone unless its provider's OAuth app is in the .env.
   */
  onApplicationBootstrap(): void {
    if (!this.nango.configured) return;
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
      if (kind !== 'oauth') continue; // GitHub-App style providers stay manual (admin console → Integrations).

      const outcome = await this.envSync.sync(provider.name, provider);
      if (outcome === 'no_env') {
        if (existing.length) ready.push(`${provider.name} (keys stored in Nango)`);
        else needsKeys.push(`${provider.name} (${this.envApps.names(provider.name, google).join(', ')})`);
      } else if (outcome === 'created' || outcome === 'updated' || outcome === 'in_sync') ready.push(provider.name);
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
    if (!isPlatformAdmin(auth.permissions)) return { ...base, allowed: false, reason: 'Only RealtyVA staff can manage Nango integrations.' };
    if (!this.nango.configured) return { ...base, allowed: false, reason: 'Nango is not configured on this server (NANGO_SECRET_KEY is unset).' };
    return { ...base, allowed: true, reason: null };
  }

  /**
   * Every provider RealtyVA supports: whether its OAuth app is in the .env
   * (read live: no restart needed), whether Nango has it, and whether Nango
   * matches the .env. Read-only.
   */
  async envSetup(auth: AuthContext): Promise<EnvSetup> {
    await this.assertOperator(auth);
    return this.envSetupOf();
  }

  /**
   * Makes Nango match the .env for the given providers (all supported ones when
   * none are given): adds what is missing and puts the .env keys and the scopes
   * RealtyVA needs on what differs. Integrations whose keys are not in the .env
   * are left alone. Returns what happened per provider and the refreshed table.
   */
  async applyEnv(auth: AuthContext, only: string[] | undefined): Promise<{ results: EnvApplyResult[]; setup: EnvSetup }> {
    await this.assertOperator(auth);
    this.envApps.reload();
    const supported = this.adapters.all().map((a) => a.provider);
    const unknown = (only ?? []).filter((p) => !supported.includes(p));
    if (unknown.length) throw httpError(422, 'VALIDATION_ERROR', `RealtyVA does not support ${unknown.join(', ')}.`);
    const targets = only?.length ? [...new Set(only)] : supported;

    const [catalog, configured] = await Promise.all([this.nango.listCatalog(), this.freshConfigured()]);
    const results: EnvApplyResult[] = [];
    for (const provider of targets) {
      const entry = catalog.find((p) => p.name === provider) ?? null;
      const displayName = entry?.display_name ?? provider;
      if (!entry) {
        results.push({ provider, displayName, outcome: 'failed', error: `Nango's catalog has no provider called "${provider}".` });
        continue;
      }
      const kind = credentialKindOf(entry.auth_mode);
      if (kind === 'none') {
        if (configured.some((c) => c.provider === provider)) {
          results.push({ provider, displayName, outcome: 'in_sync', error: null });
          continue;
        }
        try {
          await this.nango.createIntegration({ provider, unique_key: provider });
          results.push({ provider, displayName, outcome: 'created', error: null });
        } catch (error) {
          results.push({ provider, displayName, outcome: 'failed', error: (error as Error).message });
        }
        continue;
      }
      if (kind !== 'oauth') {
        results.push({ provider, displayName, outcome: 'skipped', error: null });
        continue;
      }
      this.envSync.forget(provider);
      const outcome = await this.envSync.sync(provider, entry);
      results.push({ provider, displayName, outcome, error: outcome === 'failed' || outcome === 'invalid_env' ? this.envSync.lastError(provider) : null });
    }

    const changed = results.filter((r) => r.outcome === 'created' || r.outcome === 'updated' || r.outcome === 'failed');
    if (changed.length) {
      this.audit.quietly({
        orgId: auth.organizationId,
        actorType: 'user',
        actorId: auth.userId,
        action: 'nango.env_applied',
        entityType: 'nango_integration',
        payload: { results: changed.map((r) => ({ provider: r.provider, outcome: r.outcome })) },
      });
    }
    this.logger.log(`Nango .env keys applied by user ${auth.userId}: ${results.map((r) => `${r.provider} ${r.outcome}`).join(', ')}`);
    return { results, setup: await this.envSetupOf() };
  }

  private async envSetupOf(): Promise<EnvSetup> {
    const [catalog, configured, counts] = await Promise.all([this.nango.listCatalog(), this.freshConfigured(), this.liveCounts()]);
    const rows = await Promise.all(
      this.adapters.all().map(async (adapter): Promise<EnvSetupRow | null> => {
        const entry = catalog.find((p) => p.name === adapter.provider);
        if (!entry) return null;
        const kind = credentialKindOf(entry.auth_mode);
        const google = isGoogleOAuth(entry);
        const existing = pickIntegration(entry.name, configured.filter((c) => c.provider === entry.name));
        const base = { provider: entry.name, displayName: entry.display_name ?? entry.name, logoUrl: entry.logo_url || null, credentialKind: kind, google };
        const live = existing ? (counts.get(existing.unique_key) ?? 0) : 0;
        const notNeeded = { state: 'not_needed' as const, source: null, clientIdHint: null, scopesSet: false, unpaired: null, vars: [], problem: null };

        if (kind !== 'oauth') {
          const state = existing ? 'ready' : kind === 'none' ? 'missing' : 'manual';
          return {
            ...base,
            env: notNeeded,
            nango: { state, uniqueKey: existing?.unique_key ?? null, differs: [], liveConnections: live },
            action: kind === 'none' && !existing ? 'create' : null,
            error: null,
          };
        }

        const info = this.envApps.inspect(entry.name, google);
        try {
          const preview = await this.envSync.preview(entry.name, entry, configured);
          const state =
            preview.state === 'missing' || preview.state === 'in_sync' || preview.state === 'differs' ? preview.state : preview.uniqueKey ? 'own_keys' : 'missing';
          return {
            ...base,
            env: { ...info, state: preview.state === 'invalid_env' ? 'invalid' : info.state, problem: preview.problem },
            nango: { state, uniqueKey: preview.uniqueKey, differs: preview.differs, liveConnections: live },
            action: preview.state === 'missing' ? 'create' : preview.state === 'differs' ? 'update' : null,
            error: this.envSync.lastError(entry.name),
          };
        } catch (error) {
          return {
            ...base,
            env: { ...info, problem: null },
            nango: { state: existing ? 'own_keys' : 'missing', uniqueKey: existing?.unique_key ?? null, differs: [], liveConnections: live },
            action: null,
            error: `Could not compare with Nango: ${(error as Error).message}`,
          };
        }
      }),
    );
    const list = rows.filter((r): r is EnvSetupRow => r !== null).sort((a, b) => a.displayName.localeCompare(b.displayName));
    return { rows: list, envFile: this.envApps.fileInfo(), oauthCallbackUrl: this.nango.oauthCallbackUrl, pending: list.filter((r) => r.action).length };
  }

  /** How Nango is wired and whether it answers now. Works without NANGO_SECRET_KEY too, to say so. */
  async status(auth: AuthContext): Promise<NangoStatus> {
    if (!isPlatformAdmin(auth.permissions)) throw httpError(403, 'NANGO_ADMIN_FORBIDDEN', 'Only RealtyVA staff can manage Nango integrations.');
    const ui = this.nango.connectUi;
    const live = await this.liveCounts();
    const base = {
      configured: this.nango.configured,
      selfHosted: Boolean(ui.apiURL),
      host: ui.apiURL ?? 'https://api.nango.dev',
      connectUiUrl: ui.baseURL ?? 'https://connect.nango.dev',
      oauthCallbackUrl: this.nango.oauthCallbackUrl,
      webhooksConfigured: this.nango.webhooksConfigured,
      webhookUrl: this.publicApiUrl ? `${this.publicApiUrl}/${NANGO_WEBHOOK_ROUTE}` : null,
      liveConnections: [...live.values()].reduce((a, b) => a + b, 0),
      checkedAt: new Date().toISOString(),
    };
    if (!this.nango.configured) return { ...base, reachable: false, latencyMs: null, integrations: null, error: 'NANGO_SECRET_KEY is not set on the server.' };
    const started = Date.now();
    try {
      this.nango.forgetConfigured();
      const configs = await this.nango.listConfigured(true);
      return { ...base, reachable: true, latencyMs: Date.now() - started, integrations: configs.length, error: null };
    } catch (error) {
      return { ...base, reachable: false, latencyMs: null, integrations: null, error: (error as Error).message };
    }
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
    // The integration Connect will use takes its keys from the .env when the .env has them.
    const wouldBeUsed = uniqueKey === provider.name || !existing.some((c) => c.provider === provider.name);
    if (kind === 'oauth' && wouldBeUsed) this.assertKeysNotFromEnv(provider.name, google, input);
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
    this.envSync.forget(input.provider);
    return this.detailOf(uniqueKey);
  }

  async update(auth: AuthContext, uniqueKey: string, input: UpdateNangoIntegrationDto): Promise<ManagedIntegrationDetail> {
    await this.assertOperator(auth);
    const current = await this.nango.getIntegration(uniqueKey, true);
    const provider = await this.catalogQuietly().then((all) => all.find((p) => p.name === current.provider) ?? null);
    const authMode = provider?.auth_mode ?? (current.credentials as { type?: string } | undefined)?.type ?? null;
    const kind = credentialKindOf(authMode);

    const google = isGoogleOAuth(provider);
    if (kind === 'oauth' && !input.fromEnv) {
      const usedByConnect = pickIntegration(current.provider, await this.freshConfigured())?.unique_key === uniqueKey;
      if (usedByConnect) this.assertKeysNotFromEnv(current.provider, google, input);
    }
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
    this.envSync.forget(current.provider);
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
    this.envSync.forget();
    for (const row of live) {
      try {
        await this.connections.markRemoved(row.nangoConnectionId, 'This integration was removed by the RealtyVA team. Connect again once it is available.');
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
   * Client ID / secret typed for a provider whose OAuth app is in the .env would
   * be put back from the .env on the next Connect (NangoEnvCredentialsSync), so
   * the operator is told where to change them instead of seeing "saved".
   */
  private assertKeysNotFromEnv(provider: string, google: boolean, input: { clientId?: string; clientSecret?: string }): void {
    if (!input.clientId && !input.clientSecret) return;
    if (!this.envApps.for(provider, google)) return;
    const vars = this.envApps.names(provider, google).join(', ');
    throw httpError(
      422,
      'NANGO_KEYS_FROM_ENV',
      `The ${provider} OAuth app comes from the server's .env (${vars}). Change it there and restart the server; the next Connect uses it.`,
    );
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
    const creds = (stored?.credentials ?? null) as { type?: string; client_id?: string | null; client_secret?: string | null; scopes?: string | null } | null;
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
      ...this.envInfo(c.provider, kind, isGoogleOAuth(provider), creds),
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
      ...(({ envCredentials, envVars, envSource, envClientIdHint }) => ({ envCredentials, envVars, envSource, envClientIdHint }))(
        this.envInfo(p.name, credentialKindOf(p.auth_mode), isGoogleOAuth(p), null),
      ),
    };
  }

  /** `stored`: the integration's stored credentials, to tell whether the .env has other keys (compared here, never sent out). */
  private envInfo(
    provider: string,
    kind: CredentialKind,
    google: boolean,
    stored: { client_id?: string | null; client_secret?: string | null } | null,
  ): { envCredentials: boolean; envDiffers: boolean; envVars: string[]; envSource: string | null; envClientIdHint: string | null } {
    if (kind !== 'oauth') return { envCredentials: false, envDiffers: false, envVars: [], envSource: null, envClientIdHint: null };
    const env = this.envApps.for(provider, google);
    const info = this.envApps.inspect(provider, google);
    return {
      envCredentials: Boolean(env),
      envDiffers: Boolean(env && stored && (stored.client_id !== env.clientId || (stored.client_secret != null && stored.client_secret !== env.clientSecret))),
      envVars: info.vars,
      envSource: info.source,
      envClientIdHint: info.clientIdHint,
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

  private async assertOperator(auth: AuthContext): Promise<void> {
    const access = await this.access(auth);
    if (!access.allowed) throw httpError(403, 'NANGO_ADMIN_FORBIDDEN', access.reason ?? 'Only RealtyVA staff can manage Nango integrations.');
  }
}
