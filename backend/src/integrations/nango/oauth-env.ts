import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parse } from 'dotenv';

export interface EnvOAuthApp {
  clientId: string;
  clientSecret: string;
  /** Optional override of the scopes to request; empty = the adapter's / Nango's defaults. */
  scopes: string | null;
  /** The variable prefix it was read from, e.g. 'GOOGLE_SHEET' or 'GOOGLE' (never the values). */
  source: string;
}

/** What the .env says about one provider's OAuth app, for the admin console. Never a secret. */
export interface EnvKeysInfo {
  /** found: id + secret from one prefix. half: one of the pair is set without the other. missing: neither. */
  state: 'found' | 'half' | 'missing';
  /** The prefix the keys come from ('GOOGLE_SHEET', 'GOOGLE'), when found. */
  source: string | null;
  /** The client ID shortened for display (client IDs are public, but there is no need to show all of it). */
  clientIdHint: string | null;
  /** <PREFIX>_SCOPES is set and overrides the scopes. */
  scopesSet: boolean;
  /** The variable that is set while its pair is empty, when state is half. */
  unpaired: string | null;
  /** The variables an operator would set (primary prefix first). */
  vars: string[];
}

/** The .env is looked at again at most this often (a stat; the file is only parsed when it changed). */
const FILE_CHECK_MS = 2_000;

/**
 * OAuth app credentials kept in the server's .env, so an operator never has to
 * paste them into the app. For a Nango provider 'google-sheet' it looks for
 *
 *   GOOGLE_SHEET_CLIENT_ID / GOOGLE_SHEET_CLIENT_SECRET [/ GOOGLE_SHEET_SCOPES]
 *
 * (GOOGLESHEET_* is accepted too) and, for any provider that signs in through
 * Google, falls back to the shared GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.
 *
 * Live: the .env file is re-read when it changes, so adding or rotating keys is
 * "edit the .env, press Apply in the admin console", no restart. A variable set
 * in the real process environment (not by the file) keeps winning, exactly as
 * at startup. An id and its secret always come from the same prefix, never
 * mixed. Values stay on the server: they are only ever sent to Nango.
 */
@Injectable()
export class OAuthEnvCredentials {
  private readonly logger = new Logger(OAuthEnvCredentials.name);
  private readonly path = resolve(process.cwd(), '.env');
  /** Variables the process environment set before the file was loaded: those are not the file's to change. */
  private readonly fromRuntime = new Set<string>();
  private file: Record<string, string> = {};
  private fileMtime = 0;
  private checkedAt = 0;
  private fileReadAt: Date | null = null;

  constructor(private readonly config: ConfigService) {
    const atBoot = this.parseFile();
    if (atBoot) {
      for (const [name, value] of Object.entries(process.env)) {
        // An empty runtime value does not hide the file's (dotenv never overwrites a set variable, even an empty one).
        if (value?.trim() && name in atBoot && atBoot[name] !== value) this.fromRuntime.add(name);
      }
    }
  }

  for(provider: string, google: boolean): EnvOAuthApp | null {
    for (const prefix of this.prefixes(provider, google)) {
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
    for (const prefix of this.prefixes(provider, google)) {
      const id = this.read(`${prefix}_CLIENT_ID`);
      const secret = this.read(`${prefix}_CLIENT_SECRET`);
      if (Boolean(id) !== Boolean(secret)) return id ? `${prefix}_CLIENT_ID` : `${prefix}_CLIENT_SECRET`;
    }
    return null;
  }

  /** Everything the admin console shows about a provider's keys in the .env. */
  inspect(provider: string, google: boolean): EnvKeysInfo {
    const vars = this.names(provider, google);
    const app = this.for(provider, google);
    if (app) return { state: 'found', source: app.source, clientIdHint: hint(app.clientId), scopesSet: Boolean(app.scopes), unpaired: null, vars };
    const unpaired = this.halfSet(provider, google);
    return { state: unpaired ? 'half' : 'missing', source: null, clientIdHint: null, scopesSet: false, unpaired, vars };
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

  /** Whether the server has a .env file, and when it was last read. */
  fileInfo(): { found: boolean; readAt: string | null } {
    this.refresh(true);
    return { found: this.fileMtime > 0, readAt: this.fileReadAt?.toISOString() ?? null };
  }

  /** Reads the .env again now when it changed (the admin console's "apply" does this first). */
  reload(): void {
    this.refresh(true);
  }

  private prefixes(provider: string, google: boolean): string[] {
    const p = prefixOf(provider);
    return [...new Set([p, p.replace(/_/g, ''), ...(google ? ['GOOGLE'] : [])])];
  }

  private read(name: string): string | null {
    this.refresh(false);
    const v = !this.fromRuntime.has(name) && name in this.file ? this.file[name] : this.config.get<string>(name);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }

  private refresh(force: boolean): void {
    const now = Date.now();
    if (!force && now - this.checkedAt < FILE_CHECK_MS) return;
    this.checkedAt = now;
    let mtime = 0;
    try {
      mtime = existsSync(this.path) ? statSync(this.path).mtimeMs : 0;
    } catch {
      mtime = 0;
    }
    if (mtime === this.fileMtime) return;
    const before = this.fileMtime;
    const parsed = this.parseFile();
    this.file = parsed ?? {};
    this.fileMtime = parsed ? mtime : 0;
    if (before) this.logger.log('The .env changed: OAuth app keys re-read');
  }

  private parseFile(): Record<string, string> | null {
    try {
      if (!existsSync(this.path)) return null;
      const parsed = parse(readFileSync(this.path));
      this.fileMtime = statSync(this.path).mtimeMs;
      this.file = parsed;
      this.fileReadAt = new Date();
      return parsed;
    } catch (error) {
      this.logger.warn(`Could not read ${this.path}: ${(error as Error).message}`);
      return null;
    }
  }
}

/** 'google-sheet' -> 'GOOGLE_SHEET', 'cal-com-v2' -> 'CAL_COM_V2'. */
export const prefixOf = (provider: string): string =>
  provider
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

/** "1234567890-abcdefg.apps.googleusercontent.com" -> "1234…googleusercontent.com"; short ids keep their ends only. */
const hint = (id: string): string => {
  const google = id.match(/^(\d{4})\d*-[a-z0-9]+(\.apps\.googleusercontent\.com)$/i);
  if (google) return `${google[1]}…${google[2]}`;
  return id.length <= 8 ? `${id.slice(0, 2)}…` : `${id.slice(0, 4)}…${id.slice(-4)}`;
};
