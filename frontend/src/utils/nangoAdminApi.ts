import { apiFetch } from '../lib/api';

/**
 * Managing the integrations of our Nango environment from the app
 * (backend/src/integrations/nango-admin). Platform operators only: the server
 * checks NANGO_ADMIN_USER_IDS on every call. Secrets are write-only: the API
 * never returns a client secret or private key, only whether one is stored.
 */

export type CredentialKind = 'oauth' | 'app' | 'custom' | 'none';

export interface NangoAccess {
  allowed: boolean;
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
  supported: boolean;
  suggestedScopes: string[];
  configuredKeys: string[];
  google: boolean;
  /** The server's .env holds this provider's OAuth client ID and secret. */
  envCredentials: boolean;
  /** The .env variable names that would hold them. */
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
  liveConnections: number;
  google: boolean;
  credentialProblem: string | null;
  missingScopes: string[];
  envCredentials: boolean;
  /** The client ID stored in Nango is not the one in the .env. */
  envDiffers: boolean;
  envVars: string[];
  createdAt: string | null;
  updatedAt: string | null;
}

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

export interface CredentialInput {
  clientId?: string;
  clientSecret?: string;
  scopes?: string;
  appId?: string;
  appLink?: string;
  privateKey?: string;
}

const BASE = '/integrations/nango-admin';
const enc = (value: string) => encodeURIComponent(value);

export const nangoAdminApi = {
  access: () => apiFetch<NangoAccess>(`${BASE}/access`, { auth: true }),
  catalog: (search: string, limit = 40) => {
    const q = new URLSearchParams({ limit: String(limit), ...(search.trim() ? { search: search.trim() } : {}) }).toString();
    return apiFetch<CatalogEntry[]>(`${BASE}/catalog?${q}`, { auth: true });
  },
  list: () => apiFetch<ManagedIntegration[]>(`${BASE}/integrations`, { auth: true }),
  detail: (uniqueKey: string) => apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations/${enc(uniqueKey)}`, { auth: true }),
  create: (body: CredentialInput & { provider: string; uniqueKey?: string; displayName?: string }) =>
    apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations`, { method: 'POST', body, auth: true }),
  update: (uniqueKey: string, body: CredentialInput & { displayName?: string; fromEnv?: boolean }) =>
    apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations/${enc(uniqueKey)}`, { method: 'PATCH', body, auth: true }),
  remove: (uniqueKey: string, force: boolean) => {
    const q = new URLSearchParams({ confirm: uniqueKey, ...(force ? { force: 'true' } : {}) }).toString();
    return apiFetch<{ deleted: true; connectionsAffected: number }>(`${BASE}/integrations/${enc(uniqueKey)}?${q}`, { method: 'DELETE', auth: true });
  },
};
