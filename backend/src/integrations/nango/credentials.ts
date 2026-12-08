import type { ApiProvider } from '@nangohq/node';

/** Pure helpers about a Nango integration's app credentials, shared by the admin screen and the connect flow. */

export type CredentialKind = 'oauth' | 'app' | 'custom' | 'none';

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

/** Scopes as Nango stores them (a string or a list) -> a list. */
export const scopesOf = (value: unknown): string[] => (typeof value === 'string' ? parseScopes(value) : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);
