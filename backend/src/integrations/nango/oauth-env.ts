import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export interface EnvOAuthApp {
  clientId: string;
  clientSecret: string;
  /** Optional override of the scopes to request; empty = the adapter's / Nango's defaults. */
  scopes: string | null;
  /** The variable prefix it was read from, e.g. 'GOOGLE_SHEET' or 'GOOGLE' (never the values). */
  source: string;
}

/**
 * OAuth app credentials kept in the server's .env, so an operator never has to
 * paste them into the app. For a Nango provider 'google-sheet' it looks for
 *
 *   GOOGLE_SHEET_CLIENT_ID / GOOGLE_SHEET_CLIENT_SECRET [/ GOOGLE_SHEET_SCOPES]
 *
 * and, for any provider that signs in through Google, falls back to the shared
 *
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 *
 * An id and its secret always come from the same prefix, never mixed. Values
 * stay on the server: they are only ever sent to Nango.
 */
@Injectable()
export class OAuthEnvCredentials {
  constructor(private readonly config: ConfigService) {}

  for(provider: string, google: boolean): EnvOAuthApp | null {
    const prefixes = [prefixOf(provider), ...(google ? ['GOOGLE'] : [])];
    for (const prefix of [...new Set(prefixes)]) {
      const clientId = this.read(`${prefix}_CLIENT_ID`);
      const clientSecret = this.read(`${prefix}_CLIENT_SECRET`);
      if (clientId && clientSecret)
        return {
          clientId,
          clientSecret,
          scopes: this.read(`${prefix}_SCOPES`),
          source: prefix,
        };
    }
    return null;
  }

  /** A variable set without its pair (e.g. GOOGLE_CLIENT_SECRET but no GOOGLE_CLIENT_ID), named, or null. */
  halfSet(provider: string, google: boolean): string | null {
    for (const prefix of [...new Set([prefixOf(provider), ...(google ? ['GOOGLE'] : [])])]) {
      const id = this.read(`${prefix}_CLIENT_ID`);
      const secret = this.read(`${prefix}_CLIENT_SECRET`);
      if (Boolean(id) !== Boolean(secret)) return id ? `${prefix}_CLIENT_ID` : `${prefix}_CLIENT_SECRET`;
    }
    return null;
  }

  /** The variable names an operator would set for `provider`, for hints in the UI. */
  names(provider: string, google: boolean): string[] {
    const p = prefixOf(provider);
    return google && p !== 'GOOGLE'
      ? [
          `${p}_CLIENT_ID`,
          `${p}_CLIENT_SECRET`,
          'or GOOGLE_CLIENT_ID',
          'GOOGLE_CLIENT_SECRET',
        ]
      : [`${p}_CLIENT_ID`, `${p}_CLIENT_SECRET`];
  }

  private read(name: string): string | null {
    const v = this.config.get<string>(name);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }
}

/** 'google-sheet' -> 'GOOGLE_SHEET', 'cal-com-v2' -> 'CAL_COM_V2'. */
export const prefixOf = (provider: string): string =>
  provider
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
