import { Injectable, Logger } from '@nestjs/common';
import type { ApiProvider, ApiPublicIntegration, Nango } from '@nangohq/node';
import { AdapterRegistry } from '../adapters/adapter.registry';
import { pickIntegration } from '../providers/providers.service';
import { clientIdProblem, credentialKindOf, isGoogleOAuth, parseScopes, scopesOf } from './credentials';
import { NangoService } from './nango.service';
import { OAuthEnvCredentials, type EnvOAuthApp } from './oauth-env';

type IntegrationCredentials = NonNullable<Parameters<Nango['updateIntegration']>[1]['credentials']>;

export type EnvSyncOutcome =
  /** No OAuth app for the provider in the .env: whatever Nango stores stands. */
  | 'no_env'
  /** The .env client ID is unusable (an email, spaces, a non-Google ID on Google); Nango is left alone. */
  | 'invalid_env'
  /** Not an OAuth provider (API key, basic…): there are no app keys to sync. */
  | 'not_oauth'
  | 'created'
  | 'updated'
  | 'in_sync'
  /** Nango could not be read or written; logged. */
  | 'failed';

/** A provider found in sync is not checked again for this long (several clicks on Connect cost one check). */
const IN_SYNC_TTL_MS = 60_000;

/**
 * Keeps each OAuth provider's app keys in Nango equal to the ones in the
 * server's .env (`<PROVIDER>_CLIENT_ID` / `_CLIENT_SECRET`, see oauth-env.ts).
 * The .env is the source of truth: rotating a secret or moving to a new OAuth
 * app is "edit the .env, restart", and the next Connect already uses it.
 *
 * Runs right before every connect and reconnect session (ConnectionsService),
 * whatever NANGO_AUTO_SETUP says: a session opened on stale keys sends the
 * customer to the provider with the old app's client ID, which fails on the
 * provider's own page ("redirect URI doesn't match", "invalid client").
 * Best effort: a failure is logged and the connect goes ahead with what Nango has.
 */
@Injectable()
export class NangoEnvCredentialsSync {
  private readonly logger = new Logger(NangoEnvCredentialsSync.name);
  private readonly inflight = new Map<string, Promise<EnvSyncOutcome>>();
  private readonly inSyncAt = new Map<string, number>();

  constructor(
    private readonly nango: NangoService,
    private readonly adapters: AdapterRegistry,
    private readonly envApps: OAuthEnvCredentials,
  ) {}

  /** Before a connect: makes Nango's keys for `provider` the .env's. Never throws. */
  async ensure(provider: string): Promise<EnvSyncOutcome> {
    if (!this.nango.configured || !this.adapters.get(provider)) return 'no_env';
    const checked = this.inSyncAt.get(provider);
    if (checked && Date.now() - checked < IN_SYNC_TTL_MS) return 'in_sync';

    const running = this.inflight.get(provider);
    if (running) return running;
    const run = this.sync(provider).finally(() => this.inflight.delete(provider));
    this.inflight.set(provider, run);
    return run;
  }

  /**
   * One provider, now. `catalog` may be passed by a caller that already read
   * Nango's catalog (the startup sweep); otherwise it is read here.
   */
  async sync(provider: string, catalog?: ApiProvider | null): Promise<EnvSyncOutcome> {
    try {
      const entry = catalog === undefined ? await this.nango.catalogProvider(provider).catch(() => null) : catalog;
      if (entry && credentialKindOf(entry.auth_mode) !== 'oauth') return 'not_oauth';
      const google = isGoogleOAuth(entry);
      const env = this.envApps.for(provider, google);
      if (!env) {
        const half = this.envApps.halfSet(provider, google);
        if (half) this.logger.warn(`${half} is set but its pair is empty: ${provider} keeps the keys stored in Nango.`);
        return 'no_env';
      }
      const problem = clientIdProblem(env.clientId, google);
      if (problem) {
        this.logger.error(`${env.source}_CLIENT_ID in the .env is invalid for ${provider}: ${problem}`);
        return 'invalid_env';
      }

      const existing = (await this.nango.listConfigured(true)).filter((c) => c.provider === provider);
      if (!existing.length) {
        // Without the catalog the auth mode is unknown: creating blind could make a wrong integration.
        if (!entry) return 'failed';
        await this.nango.createIntegration({ provider, unique_key: provider, credentials: this.credentials(entry.auth_mode, env, [], provider) });
        this.logger.log(`Nango integration "${provider}" created with the keys in ${env.source}_*`);
        this.markInSync(provider);
        return 'created';
      }

      // Only the integration Connect opens sessions on. Extra integrations of the same provider (another
      // OAuth app on purpose, made in Manage Nango) are an operator's choice and are left alone.
      const target = pickIntegration(provider, existing);
      const updated = target ? await this.syncIntegration(target, entry, env, provider) : false;
      this.markInSync(provider);
      return updated ? 'updated' : 'in_sync';
    } catch (error) {
      this.logger.warn(`Could not sync the Nango keys of ${provider} with the .env: ${(error as Error).message}`);
      return 'failed';
    }
  }

  /** Forgets that `provider` was in sync, so the next connect checks again (after an operator edits it in the app). */
  forget(provider?: string): void {
    if (provider) this.inSyncAt.delete(provider);
    else this.inSyncAt.clear();
  }

  private async syncIntegration(integration: ApiPublicIntegration, entry: ApiProvider | null, env: EnvOAuthApp, provider: string): Promise<boolean> {
    const current = await this.nango.getIntegration(integration.unique_key, true);
    const stored = (current.credentials ?? {}) as { type?: string; client_id?: string | null; client_secret?: string | null; scopes?: unknown };
    // The scopes chosen in Nango stay; a scope list in the .env (<PROVIDER>_SCOPES) wins over them.
    // Either way the scopes EstatePulse needs for this provider are added, so a connect always asks for them.
    const storedScopes = scopesOf(stored.scopes);
    const keep = this.withRequired(provider, env.scopes ? parseScopes(env.scopes) : storedScopes);
    const scopesDiffer = [...keep].sort().join(',') !== [...storedScopes].sort().join(',');
    const missing = Boolean(current.missing_fields?.length);
    if (stored.client_id === env.clientId && stored.client_secret === env.clientSecret && !scopesDiffer && !missing) return false;

    await this.nango.updateIntegration(integration.unique_key, {
      credentials: this.credentials(entry?.auth_mode ?? stored.type ?? null, env, keep, provider),
    });
    this.logger.log(
      `Nango integration "${integration.unique_key}" now uses the OAuth app in ${env.source}_*` +
        (stored.client_id && stored.client_id !== env.clientId
          ? ' (client ID changed: accounts connected with the old app must reconnect)'
          : stored.client_secret !== env.clientSecret
            ? ' (secret updated)'
            : ' (scopes updated)'),
    );
    return true;
  }

  /**
   * `scopes` plus the adapter's required scopes it lacks. A broader Google
   * scope covers its read-only form ("spreadsheets" covers "spreadsheets.readonly").
   * An empty list stays empty: Nango then asks for the provider's own defaults.
   */
  private withRequired(provider: string, scopes: string[]): string[] {
    if (!scopes.length) return scopes;
    const have = new Set(scopes);
    const missing = (this.adapters.get(provider)?.requiredScopes ?? []).filter(
      (s) => !have.has(s) && !(s.endsWith('.readonly') && have.has(s.slice(0, -'.readonly'.length))),
    );
    if (missing.length) this.logger.log(`Adding the scopes ${provider} needs to its Nango integration: ${missing.join(', ')}`);
    return [...scopes, ...missing];
  }

  private credentials(authMode: string | null | undefined, env: EnvOAuthApp, scopes: string[], provider: string): IntegrationCredentials {
    const list = scopes.length ? scopes : env.scopes ? this.withRequired(provider, parseScopes(env.scopes)) : [...(this.adapters.get(provider)?.requiredScopes ?? [])];
    const type = (authMode === 'OAUTH1' || authMode === 'TBA' || authMode === 'MCP_OAUTH2' ? authMode : 'OAUTH2') as 'OAUTH2';
    return { type, client_id: env.clientId, client_secret: env.clientSecret, ...(list.length ? { scopes: list.join(',') } : {}) };
  }

  private markInSync(provider: string): void {
    this.inSyncAt.set(provider, Date.now());
  }
}
