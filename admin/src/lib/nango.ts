import {apiFetch} from './api';

/**
 * Our Nango environment, managed from the admin console (backend: /api/admin/nango, RealtyVA staff
 * only). Secrets are write-only: the API never returns a client secret or private key, only whether
 * one is stored.
 */

export type CredentialKind = 'oauth' | 'app' | 'custom' | 'none';

export interface NangoStatus {
  configured: boolean;
  selfHosted: boolean;
  host: string;
  connectUiUrl: string;
  oauthCallbackUrl: string;
  webhooksConfigured: boolean;
  webhookUrl: string | null;
  reachable: boolean;
  latencyMs: number | null;
  integrations: number | null;
  error: string | null;
  liveConnections: number;
  checkedAt: string;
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
  envVars: string[];
  /** The .env prefix the keys come from ('GOOGLE_SHEET', 'GOOGLE') and the client ID shortened. */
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
  liveConnections: number;
  google: boolean;
  credentialProblem: string | null;
  missingScopes: string[];
  envCredentials: boolean;
  envDiffers: boolean;
  envVars: string[];
  envSource: string | null;
  envClientIdHint: string | null;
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

export type EnvKeysState = 'found' | 'half' | 'missing' | 'invalid' | 'not_needed';
export type NangoSetupState = 'missing' | 'in_sync' | 'differs' | 'own_keys' | 'ready' | 'manual';

/** One provider RealtyVA supports, as the server's .env and Nango see it. */
export interface EnvSetupRow {
  provider: string;
  displayName: string;
  logoUrl: string | null;
  credentialKind: CredentialKind;
  google: boolean;
  env: {state: EnvKeysState; source: string | null; clientIdHint: string | null; scopesSet: boolean; unpaired: string | null; vars: string[]; problem: string | null};
  nango: {state: NangoSetupState; uniqueKey: string | null; differs: string[]; liveConnections: number};
  action: 'create' | 'update' | null;
  error: string | null;
}

export interface EnvSetup {
  rows: EnvSetupRow[];
  envFile: {found: boolean; readAt: string | null};
  oauthCallbackUrl: string;
  pending: number;
}

export type EnvApplyOutcome = 'no_env' | 'invalid_env' | 'not_oauth' | 'created' | 'updated' | 'in_sync' | 'failed' | 'skipped';
export interface EnvApplyResult {
  provider: string;
  displayName: string;
  outcome: EnvApplyOutcome;
  error: string | null;
}

const BASE = '/admin/nango';
const enc = encodeURIComponent;
const json = (method: string, body: unknown): RequestInit => ({method, body: JSON.stringify(body)});

export const nangoApi = {
  status: () => apiFetch<NangoStatus>(`${BASE}/status`),
  list: () => apiFetch<ManagedIntegration[]>(`${BASE}/integrations`),
  envSetup: () => apiFetch<EnvSetup>(`${BASE}/env`),
  applyEnv: (providers?: string[]) => apiFetch<{results: EnvApplyResult[]; setup: EnvSetup}>(`${BASE}/env/apply`, json('POST', providers ? {providers} : {})),
  catalog: (search: string, limit = 40) => {
    const q = new URLSearchParams({limit: String(limit), ...(search.trim() ? {search: search.trim()} : {})});
    return apiFetch<CatalogEntry[]>(`${BASE}/catalog?${q}`);
  },
  detail: (uniqueKey: string) => apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations/${enc(uniqueKey)}`),
  create: (body: CredentialInput & {provider: string; uniqueKey?: string; displayName?: string}) => apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations`, json('POST', body)),
  update: (uniqueKey: string, body: CredentialInput & {displayName?: string; fromEnv?: boolean}) => apiFetch<ManagedIntegrationDetail>(`${BASE}/integrations/${enc(uniqueKey)}`, json('PATCH', body)),
  remove: (uniqueKey: string, force: boolean) => {
    const q = new URLSearchParams({confirm: uniqueKey, ...(force ? {force: 'true'} : {})});
    return apiFetch<{deleted: true; connectionsAffected: number}>(`${BASE}/integrations/${enc(uniqueKey)}?${q}`, {method: 'DELETE'});
  },
};

/** "a, b\nc" → one scope per line, for the text area. */
export const scopesText = (scopes: string[]) => scopes.join('\n');
export const parseScopes = (text: string) => [
  ...new Set(
    text
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];

/** Mirrors clientIdProblem on the server (which checks again). */
export const clientIdProblem = (clientId: string | undefined, google: boolean): string | null => {
  const id = (clientId ?? '').trim();
  if (!id) return null;
  if (id.includes('@')) return 'This looks like an email address. Paste the OAuth client ID from the provider’s developer console.';
  if (/\s/.test(id)) return 'The client ID contains spaces.';
  if (google && !/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(id)) return 'A Google OAuth client ID ends in .apps.googleusercontent.com.';
  return null;
};

/** Required scopes not in the text; a broader Google scope covers its ".readonly" form. */
export const missingScopes = (required: string[], text: string) => {
  const have = new Set(parseScopes(text));
  return required.filter((s) => !have.has(s) && !(s.endsWith('.readonly') && have.has(s.slice(0, -'.readonly'.length))));
};

export const KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;

/* ---------------------------------------------------------------- app view */

/** Where a supported app stands, in the words the admin console shows. */
export type AppHealth = 'live' | 'broken' | 'update' | 'ready' | 'needs_keys' | 'manual';

export interface AppView {
  row: EnvSetupRow;
  /** Its integration in Nango (the one customers' Connect uses), when added. */
  integration: ManagedIntegration | null;
  health: AppHealth;
  /** One short label: "Live", "Ready to add"… */
  label: string;
  /** One plain sentence: what it means and what to do. */
  explain: string;
  /** A few words for the list, only when something is left to do; null when live. */
  hint: string | null;
  /** Where its keys come from, e.g. ".env · GOOGLE_*", "Typed in admin", "Not needed". */
  keysFrom: string;
}

export const HEALTH_TONE: Record<AppHealth, 'good' | 'warn' | 'bad' | 'info' | 'neutral'> = {
  live: 'good',
  broken: 'bad',
  update: 'warn',
  ready: 'info',
  needs_keys: 'neutral',
  manual: 'neutral',
};

/** Most urgent first. */
export const HEALTH_ORDER: AppHealth[] = ['broken', 'update', 'ready', 'needs_keys', 'manual', 'live'];

/** What stops customers from using an integration, in a few words; null when nothing does. */
export const integrationProblem = (i: ManagedIntegration): string | null =>
  i.credentialProblem
    ? `Invalid client ID: ${i.credentialProblem}`
    : i.missingFields.length
      ? `Nango still needs ${i.missingFields.join(', ')}`
      : i.missingScopes.length
        ? `Missing scopes RealtyVA needs: ${i.missingScopes.join(' ')}`
        : null;

const listOf = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

export const describeApp = (row: EnvSetupRow, integration: ManagedIntegration | null): AppView => {
  const keysFrom =
    row.credentialKind === 'none'
      ? 'Not needed'
      : row.credentialKind !== 'oauth'
        ? 'App keys, set by hand'
        : row.env.state === 'found' || row.env.state === 'invalid'
          ? `.env · ${row.env.source ?? row.env.vars[0]?.replace(/_CLIENT_ID$/, '')}_*`
          : row.nango.state === 'own_keys'
            ? 'Typed in admin'
            : 'Not set';
  const view = (health: AppHealth, label: string, explain: string, hint: string | null = null): AppView => ({row, integration, health, label, explain, hint, keysFrom});
  const problem = integration ? integrationProblem(integration) : null;

  if (row.env.state === 'invalid')
    return view('broken', 'Wrong key in .env', `${row.env.problem ?? 'The client ID in the .env is not valid.'} Fix it in the .env and check again.`, 'Invalid client ID in .env');
  if (problem) return view('broken', 'Customers can’t connect', `${problem}. Open it to fix.`, problem);
  if (row.nango.state === 'differs')
    return view('update', 'Update available', `The .env has a newer ${listOf(row.nango.differs)}. Apply it so customers connect with the current keys.`, `Newer ${listOf(row.nango.differs)} in .env`);
  if (row.nango.state === 'in_sync') return view('live', 'Live', 'Customers can connect it. Its keys come from the .env.');
  if (row.nango.state === 'own_keys') return view('live', 'Live', 'Customers can connect it. Its keys were entered here, not in the .env.');
  if (row.nango.state === 'ready') return view('live', 'Live', row.credentialKind === 'none' ? 'Customers can connect it with their own API key.' : 'Customers can connect it.');
  if (row.nango.state === 'manual') return view('manual', 'Not set up', 'Needs app credentials entered by hand.', 'Credentials entered by hand');
  // Not in Nango yet.
  if (row.credentialKind === 'none') return view('ready', 'Ready to add', 'No keys needed: each customer uses their own API key. Add it to make it available.', 'No keys needed');
  if (row.env.state === 'found') return view('ready', 'Ready to add', `Keys found in the .env (${row.env.source}_*). One click adds it.`, 'Keys found in .env');
  if (row.env.state === 'half') return view('needs_keys', 'Needs keys', `Only ${row.env.unpaired} is in the .env. Add its pair, then check again.`, `Only ${row.env.unpaired} in .env`);
  return view('needs_keys', 'Needs keys', 'Create an OAuth app at the provider and put its keys in the .env, or enter them here.', 'Add OAuth keys to .env');
};

/** Rows whose Apply swaps the OAuth app under connected customers: they must reconnect. */
export const breaksConnections = (r: EnvSetupRow) => r.action === 'update' && r.nango.differs.includes('client ID') && r.nango.liveConnections > 0;

/** The .env lines still to add, for every OAuth app whose keys are missing. Google apps share GOOGLE_*. */
export const envSnippet = (rows: EnvSetupRow[]) => {
  const missing = rows.filter((r) => r.credentialKind === 'oauth' && (r.env.state === 'missing' || r.env.state === 'half'));
  const google = missing.filter((r) => r.google);
  const blocks: string[] = [];
  if (google.length) blocks.push(`# Google (${google.map((r) => r.displayName).join(', ')}): one OAuth client for all\nGOOGLE_CLIENT_ID=\nGOOGLE_CLIENT_SECRET=`);
  for (const r of missing.filter((m) => !m.google))
    blocks.push(
      `# ${r.displayName}\n${r.env.vars
        .filter((v) => !v.startsWith('or '))
        .map((v) => `${v}=`)
        .join('\n')}`,
    );
  return blocks.join('\n\n');
};

/** The .env lines for one app. */
export const envLinesFor = (r: EnvSetupRow) =>
  r.google
    ? 'GOOGLE_CLIENT_ID=\nGOOGLE_CLIENT_SECRET='
    : r.env.vars
        .filter((v) => !v.startsWith('or '))
        .map((v) => `${v}=`)
        .join('\n');
