import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LeadSourceProvider } from '@prisma/client';
import type { ImapFlow } from 'imapflow';
import { AppError } from '@/common/errors/app-error';
import type { NangoEnv } from '@/common/utils/interface';
import { DirectCredentialsService } from '../../connections/direct-credentials.service';
import { NangoError } from '../../nango/nango.service';
import {
  IMPORT_CHECKPOINT_KEY,
  type AccountIdentity,
  type AdapterContext,
  type AdapterDirectAuth,
  type AdapterImport,
  type AdapterSetup,
  type ImportPage,
  type ImportedRecord,
  type IntegrationAdapter,
  type SetupResource,
  type SetupState,
} from '../adapter.interface';
import { parseLead } from '../gmail/gmail.mapping';
import { CUSTOM_EMAIL_PROVIDER, readCredentials, serversTyped, viewOf, type MailCredentials } from './custom-email.types';
import { discoverServers, liveDiscoveryDeps, type DiscoveryDeps } from './mail-discovery';
import { toImapQuery } from './imap-search';
import { parseEmail, type ParsedEmail } from './mail-parse';
import { MAX_SOURCE_BYTES, usableFolders, verifySmtp, withImap, type Folder } from './mail-transport';

/**
 * Any IMAP/SMTP mailbox (cPanel and Roundcube hosting, Zoho, Outlook.com,
 * Yahoo, Fastmail…), connected directly: Nango only proxies HTTP APIs. The
 * owner types the login once; it is checked by logging in to IMAP and SMTP,
 * then sealed on the connection row (DirectCredentialsService).
 *
 * Lead import works like Gmail's: every email in one folder (optionally
 * narrowed by a search) becomes a lead, parsed by the shared gmail.mapping
 * parseLead. Incremental by IMAP UID: the first run reads `lookbackDays`; later
 * runs read only UIDs above the last one seen. A mailbox whose UIDVALIDITY
 * changed (the server renumbered it) is read again from the window; records are
 * keyed by the Message-ID header, so that never duplicates a lead.
 *
 * The assistant's email tools use the same mailbox (ImapMailboxService).
 */

interface ImapSettings {
  folder: string;
  folderName: string;
  /** Gmail-style search (from:, subject:…), translated to IMAP SEARCH. Empty = the whole folder. */
  query: string;
  lookbackDays: number;
}

interface Checkpoint {
  fingerprint: string;
  uidValidity: string;
  /** Highest UID that existed when the last complete run started. */
  lastUid: number;
}

interface Cursor {
  /** UIDs still to read in this run, oldest first. */
  uids: number[];
  folder: string;
  uidValidity: string;
  mailbox: string;
  checkpoint: Checkpoint;
}

export const OBJECT_TYPE = 'custom-email:message';
const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_LOOKBACK_DAYS = 90;
const PAGE_SIZE = 50;
const PREVIEW_SIZE = 5;
const MAX_QUERY = 300;
const MAX_CUSTOM_VALUE = 1_000;
/** Most UIDs one run reads; the rest wait for the next run (the checkpoint only moves past what was read). */
const MAX_RUN_UIDS = 5_000;

function clampDays(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), MAX_LOOKBACK_DAYS) : DEFAULT_LOOKBACK_DAYS;
}

function readSettings(settings: Record<string, unknown>): ImapSettings | null {
  const { folder, folderName, query, lookbackDays } = settings as Partial<ImapSettings>;
  if (typeof folder !== 'string' || !folder || folder.length > 500) return null;
  return {
    folder,
    folderName: typeof folderName === 'string' && folderName ? folderName : folder,
    query: typeof query === 'string' ? query.slice(0, MAX_QUERY) : '',
    lookbackDays: clampDays(lookbackDays),
  };
}

function cleanQuery(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new AppError('VALIDATION_ERROR', 'The search must be text.');
  const q = v.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (q.length > MAX_QUERY) throw new AppError('VALIDATION_ERROR', `Keep the search under ${MAX_QUERY} characters.`);
  const parsed = toImapQuery(q);
  if (parsed.folder !== 'inbox' || /\bin:/i.test(q)) throw new AppError('VALIDATION_ERROR', 'Pick the folder above instead of writing "in:" in the search.');
  if (parsed.ignored.length) throw new AppError('VALIDATION_ERROR', `This mailbox cannot search by ${parsed.ignored.join(', ')}. Use from:, to:, subject: or words.`);
  return q;
}

const fingerprintOf = (s: ImapSettings) => createHash('sha256').update(JSON.stringify([s.folder, s.query, s.lookbackDays])).digest('hex').slice(0, 24);

function readCheckpoint(settings: Record<string, unknown>, fingerprint: string): Checkpoint | null {
  const c = settings[IMPORT_CHECKPOINT_KEY] as Partial<Checkpoint> | undefined;
  if (!c || c.fingerprint !== fingerprint || typeof c.uidValidity !== 'string' || !Number.isInteger(c.lastUid) || (c.lastUid ?? -1) < 0) return null;
  return { fingerprint, uidValidity: c.uidValidity, lastUid: c.lastUid! };
}

/**
 * The UIDs a run reads: above the checkpoint when it still applies, else the
 * lookback window. Pure, so it is tested without a server.
 */
export function planRun(
  prior: Checkpoint | null,
  mailbox: { uidValidity: string; uidNext: number },
): { mode: 'incremental'; fromUid: number } | { mode: 'window' } {
  if (prior && prior.uidValidity === mailbox.uidValidity && prior.lastUid > 0) return { mode: 'incremental', fromUid: prior.lastUid + 1 };
  return { mode: 'window' };
}

/** A stable record id: the Message-ID header (survives a UIDVALIDITY change), else the UID. */
export function externalIdOf(folder: string, msg: Pick<ParsedEmail, 'messageIdHeader'>, uidValidity: string, uid: number): string {
  if (msg.messageIdHeader) return `m:${createHash('sha256').update(`${folder}\u0000${msg.messageIdHeader}`).digest('hex').slice(0, 40)}`;
  return `u:${uidValidity}.${uid}`;
}

export function toRecord(msg: ParsedEmail, mailbox: string, externalId: string): ImportedRecord {
  const lead = parseLead(msg, mailbox);
  const customFields: Record<string, string> = {};
  if (msg.subject) customFields['Email subject'] = msg.subject.slice(0, MAX_CUSTOM_VALUE);
  if (msg.from) customFields['Email from'] = (msg.from.name ? `${msg.from.name} <${msg.from.email}>` : msg.from.email).slice(0, MAX_CUSTOM_VALUE);
  if (msg.receivedAt) customFields['Email received'] = msg.receivedAt.toISOString();
  customFields['Mailbox'] = mailbox;
  for (const [k, v] of Object.entries(lead.extra)) if (!(k in customFields)) customFields[k] = v;
  return {
    objectType: OBJECT_TYPE,
    externalId,
    firstName: lead.firstName,
    lastName: lead.lastName,
    email: lead.email,
    phone: lead.phone,
    location: lead.location,
    timeline: lead.timeline,
    motivation: lead.motivation,
    minBudget: lead.minBudget,
    maxBudget: lead.maxBudget,
    bedrooms: lead.bedrooms,
    customFields,
  };
}

@Injectable()
export class CustomEmailAdapter implements IntegrationAdapter {
  readonly provider = CUSTOM_EMAIL_PROVIDER;
  readonly displayName = 'Custom email (IMAP/SMTP)';
  readonly description =
    'Connect any business mailbox (cPanel, Roundcube, Zoho, Outlook and other hosts) with its email login. Ask RealtyVA reads, searches and sends from it, and lead emails can become leads.';
  readonly features = [
    'Works with any mailbox that offers IMAP and SMTP',
    'Ask RealtyVA reads, searches, sends and replies to email',
    'Optional: emails in a folder become leads',
    'Every email is approved by you before it is sent',
  ] as const;
  readonly capabilities = ['lead_import'] as const;
  readonly fallbackCategories = ['communication'] as const;
  readonly requiredScopes = [] as const;
  readonly leadSourceProvider = LeadSourceProvider.CUSTOM_EMAIL;

  constructor(
    private readonly credentials: DirectCredentialsService,
    private readonly config: ConfigService<NangoEnv, true>,
  ) {}

  private get allowInternal(): boolean {
    return this.config.get('CUSTOM_EMAIL_ALLOW_PRIVATE_HOSTS', { infer: true }) === true;
  }

  /** The stored login of a connection. */
  login(ctx: Pick<AdapterContext, 'orgId' | 'connectionId'>): Promise<MailCredentials> {
    return this.credentials.open<MailCredentials>(ctx.orgId, ctx.connectionId);
  }

  imap<T>(creds: MailCredentials, work: (client: ImapFlow) => Promise<T>): Promise<T> {
    return withImap(creds, this.allowInternal, work);
  }

  /** The network used to find a mailbox's servers; replaced in tests. */
  discoveryDeps(): DiscoveryDeps {
    return liveDiscoveryDeps(this.allowInternal);
  }

  readonly direct: AdapterDirectAuth = {
    verify: async (input, previous) => {
      const prior = (previous as MailCredentials | null) ?? null;
      const creds = readCredentials(input, { anyPort: this.allowInternal, previous: prior });
      // Only an email and a password typed (a new account): find the servers from the address.
      let discoveredFrom: string | null = null;
      if (!prior && !serversTyped(input)) {
        const found = await discoverServers(creds.email, this.discoveryDeps());
        creds.imap = found.imap;
        creds.smtp = found.smtp;
        discoveredFrom = found.source;
      }
      // Both must work: reading (IMAP) and sending (SMTP). Nothing is stored before.
      const folders = await this.imap(creds, async (client) => (await client.list()).length);
      await verifySmtp(creds, this.allowInternal);
      return {
        secret: creds,
        identity: {
          accountName: creds.email,
          accountEmail: creds.email,
          externalAccountId: creds.email,
          metadata: { imapHost: creds.imap.host, smtpHost: creds.smtp.host, folders, ...(discoveredFrom ? { discoveredFrom } : {}) },
        },
      };
    },
    view: (secret) => viewOf(secret as MailCredentials) as unknown as Record<string, unknown>,
  };

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    const creds = await this.login(ctx);
    return { accountName: creds.email, accountEmail: creds.email, externalAccountId: creds.email, metadata: { imapHost: creds.imap.host, smtpHost: creds.smtp.host } };
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      const creds = await this.login(ctx);
      await this.imap(creds, (client) => client.noop());
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly setup: AdapterSetup = {
    resourceKinds: ['folders', 'preview'],

    // Lead import is optional: the mailbox works for the assistant without it.
    state: (settings): SetupState => {
      const s = readSettings(settings);
      if (!s) return { complete: true, missing: null, summary: 'Lead import off' };
      return { complete: true, missing: null, summary: s.query ? `${s.folderName} · ${s.query}` : s.folderName };
    },

    listResources: async (ctx, kind, parentId): Promise<SetupResource[]> => {
      if (kind === 'folders') {
        const folders = await this.folders(ctx);
        return folders.map((f) => ({ id: f.path, name: f.name, detail: { specialUse: f.specialUse } }));
      }
      if (kind === 'preview') {
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(parentId ?? '') as Record<string, unknown>;
        } catch {
          throw new AppError('VALIDATION_ERROR', 'Choose a folder first.');
        }
        return this.preview(ctx, await this.checkChoice(ctx, input));
      }
      throw new AppError('VALIDATION_ERROR', `This mailbox has no "${kind}" to list.`);
    },

    saveSettings: async (ctx, input) => {
      if (input.folder === null || input.folder === undefined || input.folder === '') return {};
      const s = await this.checkChoice(ctx, input);
      const settings: ImapSettings = s;
      return { ...settings };
    },
  };

  readonly import: AdapterImport<Cursor> = {
    sourceName: (settings) => {
      const s = readSettings(settings);
      return s ? `Email · ${s.folderName}` : 'Email';
    },

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const s = readSettings(ctx.settings);
      if (!s) return { records: [], next: null };
      const creds = await this.login(ctx);
      const mailbox = creds.email.toLowerCase();

      return this.imap(creds, async (client) => {
        let run: Cursor;
        if (cursor) {
          run = cursor;
          const opened = await client.mailboxOpen(run.folder, { readOnly: true });
          // Renumbered mid-run: stop; the next run starts over from the window (records are keyed by Message-ID).
          if (String(opened.uidValidity) !== run.uidValidity) return { records: [], next: null };
        } else {
          const opened = await client.mailboxOpen(s.folder, { readOnly: true });
          const uidValidity = String(opened.uidValidity);
          const fingerprint = fingerprintOf(s);
          const plan = planRun(readCheckpoint(ctx.settings, fingerprint), { uidValidity, uidNext: opened.uidNext });
          const { criteria } = toImapQuery(s.query);
          delete criteria.all;
          const search =
            plan.mode === 'incremental'
              ? { ...criteria, uid: `${plan.fromUid}:*` }
              : { ...criteria, since: new Date(Date.now() - s.lookbackDays * 86_400_000) };
          const found = (await client.search(search, { uid: true })) || [];
          // "n:*" always matches the newest message even below n; keep only what is new.
          const fresh = found.filter((uid) => plan.mode === 'window' || uid >= plan.fromUid).sort((a, b) => a - b);
          const uids = fresh.slice(0, MAX_RUN_UIDS);
          const highest = fresh.length > MAX_RUN_UIDS ? uids[uids.length - 1] : Math.max(opened.uidNext - 1, 0);
          run = { uids, folder: s.folder, uidValidity, mailbox, checkpoint: { fingerprint, uidValidity, lastUid: highest } };
        }

        const batch = run.uids.slice(0, PAGE_SIZE);
        const rest = run.uids.slice(PAGE_SIZE);
        const records: ImportedRecord[] = [];
        if (batch.length) {
          for await (const m of client.fetch(batch, { uid: true, internalDate: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true })) {
            if (!m.source) continue;
            const internal = m.internalDate ? new Date(m.internalDate) : null;
            const parsed = await parseEmail(m.source, String(m.uid), internal && !Number.isNaN(internal.getTime()) ? internal : null);
            // The mailbox's own mail (a copy of what it sent) is never a lead.
            if (parsed.from?.email === run.mailbox) continue;
            records.push(toRecord(parsed, run.mailbox, externalIdOf(run.folder, parsed, run.uidValidity, m.uid)));
          }
        }
        return {
          records,
          next: rest.length ? { ...run, uids: rest } : null,
          checkpoint: { ...run.checkpoint },
        };
      });
    },
  };

  // ─── Helpers ───────────────────────────────────────────────────────────────

  private async folders(ctx: AdapterContext): Promise<Folder[]> {
    const creds = await this.login(ctx);
    return this.imap(creds, async (client) => usableFolders(await client.list()));
  }

  /** The owner's choice, checked against the mailbox: the folder must exist. */
  private async checkChoice(ctx: AdapterContext, input: Record<string, unknown>): Promise<ImapSettings> {
    const folder = typeof input.folder === 'string' ? input.folder : '';
    if (!folder) throw new AppError('VALIDATION_ERROR', 'Choose the folder your lead emails arrive in.');
    const hit = (await this.folders(ctx)).find((f) => f.path === folder);
    if (!hit) throw new AppError('VALIDATION_ERROR', 'That folder no longer exists. Pick another one.');
    return { folder: hit.path, folderName: hit.name, query: cleanQuery(input.query), lookbackDays: clampDays(input.lookbackDays) };
  }

  /** The newest few matching emails and the lead each would become. */
  private async preview(ctx: AdapterContext, s: ImapSettings): Promise<SetupResource[]> {
    const creds = await this.login(ctx);
    const mailbox = creds.email.toLowerCase();
    return this.imap(creds, async (client) => {
      await client.mailboxOpen(s.folder, { readOnly: true });
      const { criteria } = toImapQuery(s.query);
      delete criteria.all;
      const found = (await client.search({ ...criteria, since: new Date(Date.now() - s.lookbackDays * 86_400_000) }, { uid: true })) || [];
      const newest = found.sort((a, b) => b - a).slice(0, PREVIEW_SIZE);
      const out: SetupResource[] = [];
      if (!newest.length) return out;
      for await (const m of client.fetch(newest, { uid: true, internalDate: true, source: { maxLength: MAX_SOURCE_BYTES } }, { uid: true })) {
        if (!m.source) continue;
        const parsed = await parseEmail(m.source, String(m.uid), m.internalDate ? new Date(m.internalDate) : null);
        const lead = parseLead(parsed, mailbox);
        out.push({
          id: String(m.uid),
          name: parsed.subject || '(no subject)',
          detail: {
            from: parsed.from?.email ?? null,
            receivedAt: parsed.receivedAt?.toISOString() ?? null,
            lead: {
              name: [lead.firstName, lead.lastName].filter(Boolean).join(' ') || null,
              email: lead.email,
              emailFrom: lead.emailFrom,
              phone: lead.phone,
              location: lead.location,
              minBudget: lead.minBudget,
              maxBudget: lead.maxBudget,
              bedrooms: lead.bedrooms,
            },
            contactable: Boolean(lead.email || lead.phone),
          },
        });
      }
      return out.sort((a, b) => Number(b.id) - Number(a.id));
    });
  }
}
