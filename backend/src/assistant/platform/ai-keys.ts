import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parse } from 'dotenv';

export type AiProvider = 'claude' | 'openai';

export const AI_KEY_VARIABLE: Record<AiProvider, string> = { claude: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' };

/** What the admin console may know about a key: whether it is there and a few characters of it. Never the key. */
export interface AiKeyInfo {
  variable: string;
  set: boolean;
  hint: string | null;
}

const FILE_CHECK_MS = 2_000;

/**
 * The AI providers' API keys, read from the server's .env and re-read when the file changes, so a key can
 * be added or rotated without a restart. A value the real process environment set before the file was
 * loaded keeps winning, exactly as at startup. The keys never leave the server.
 */
@Injectable()
export class AiKeys {
  private readonly logger = new Logger(AiKeys.name);
  private readonly path = resolve(process.cwd(), '.env');
  private readonly fromRuntime = new Set<string>();
  private file: Record<string, string> = {};
  private fileMtime = 0;
  private checkedAt = 0;

  constructor(private readonly config: ConfigService) {
    const atBoot = this.parseFile();
    for (const name of Object.values(AI_KEY_VARIABLE)) {
      const value = process.env[name];
      if (value?.trim() && (!atBoot || atBoot[name] !== value)) this.fromRuntime.add(name);
    }
  }

  get(provider: AiProvider): string | null {
    const name = AI_KEY_VARIABLE[provider];
    this.refresh();
    const v = !this.fromRuntime.has(name) && name in this.file ? this.file[name] : this.config.get<string>(name);
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  }

  info(provider: AiProvider): AiKeyInfo {
    const key = this.get(provider);
    return { variable: AI_KEY_VARIABLE[provider], set: Boolean(key), hint: key ? keyHint(key) : null };
  }

  private refresh(): void {
    const now = Date.now();
    if (now - this.checkedAt < FILE_CHECK_MS) return;
    this.checkedAt = now;
    let mtime = 0;
    try {
      mtime = existsSync(this.path) ? statSync(this.path).mtimeMs : 0;
    } catch {
      mtime = 0;
    }
    if (mtime === this.fileMtime) return;
    const before = this.fileMtime;
    this.file = this.parseFile() ?? {};
    if (before) this.logger.log('The .env changed: AI API keys re-read');
  }

  private parseFile(): Record<string, string> | null {
    try {
      if (!existsSync(this.path)) return null;
      const parsed = parse(readFileSync(this.path));
      this.fileMtime = statSync(this.path).mtimeMs;
      this.file = parsed;
      return parsed;
    } catch (error) {
      this.logger.warn(`Could not read ${this.path}: ${(error as Error).message}`);
      return null;
    }
  }
}

/** "sk-ant-api03-abc…xyz1" -> "sk-ant-…xyz1". */
export const keyHint = (key: string): string => {
  const head = key.match(/^(sk-(?:ant-|proj-)?)/)?.[1] ?? key.slice(0, 3);
  return key.length <= 12 ? `${head}…` : `${head}…${key.slice(-4)}`;
};
