import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { LeadSourceProvider } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import {
  IMPORT_CHECKPOINT_KEY,
  type AccountIdentity,
  type AdapterContext,
  type AdapterImport,
  type AdapterSetup,
  type ImportPage,
  type ImportedRecord,
  type IntegrationAdapter,
  type SetupResource,
  type SetupState,
} from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import { GMAIL_PROVIDER } from './gmail-mailbox.service';
import { decodeMessage, parseLead, toImportedRecord, usableLabels, type GmailLabel, type GmailMessage, type UsableLabel } from './gmail.mapping';

/**
 * Gmail through Nango. Nango's "google-mail" provider (OAuth 2) proxies to
 * https://gmail.googleapis.com and refreshes the token; this process never sees it.
 *
 * What it does: every email in one Gmail label (optionally narrowed by a Gmail
 * search) becomes a lead. Built for lead-portal and website-form notifications
 * (Zillow, Realtor.com, contact forms…): their "Name: / Email: / Phone:" lines
 * are read, and otherwise the sender is the lead. See gmail.mapping.ts.
 *
 * Endpoints (Gmail API v1, scope gmail.readonly; sending is GmailMailboxService's, scope gmail.send):
 *  - GET /gmail/v1/users/me/profile                       who the mailbox is
 *  - GET /gmail/v1/users/me/labels                        labels for the setup screen
 *  - GET /gmail/v1/users/me/messages?labelIds=&q=&pageToken=  message ids, newest first
 *  - GET /gmail/v1/users/me/messages/{id}?format=full     one message
 *
 * Incremental: the first run reads the last `lookbackDays`. Later runs read
 * only mail received since the previous complete run (with an hour of
 * overlap), using the engine's import checkpoint. Once a day a run re-reads
 * the whole window, so an older email labelled later is still picked up.
 * Messages are immutable, so a re-read message is "unchanged" and costs no write.
 *
 * Quota: messages.get costs 5 of the 250 units/second Gmail gives each user;
 * at most GET_CONCURRENCY requests run at once, and Nango retries 429s.
 *
 * Scopes: gmail.readonly (search, read, labels, profile) and gmail.send (the
 * assistant's approved sends). Nothing changes a message, a label or a draft,
 * so gmail.modify is not requested; mailboxes granted it before still work.
 * gmail.readonly is a RESTRICTED Google scope: outside your own Workspace,
 * Google requires app verification and a security assessment before customers
 * can connect. The import itself only reads; sending is the assistant's, after approval.
 */

interface GmailSettings {
  labelId: string;
  labelName: string;
  /** Extra Gmail search, e.g. `from:zillow.com OR subject:"new lead"`. Empty = the whole label. */
  query: string;
  lookbackDays: number;
}

interface Checkpoint {
  fingerprint: string;
  /** Unix seconds: when the last complete run started. */
  since: number;
  /** Unix seconds: when the whole lookback window was last read. */
  fullScanAt: number;
}

interface Cursor {
  pageToken: string;
  /** The label and Gmail search this run reads, fixed on its first page. */
  labelId: string;
  q: string;
  mailbox: string | null;
  checkpoint: Checkpoint;
}

const API = '/gmail/v1/users/me';
const LABEL_ID = /^[A-Za-z0-9_-]{1,100}$/;
const MESSAGE_ID = /^[A-Za-z0-9]{6,64}$/;
const MAX_QUERY = 300;
const DEFAULT_LOOKBACK_DAYS = 30;
const MAX_LOOKBACK_DAYS = 90;
const PAGE_SIZE = 100;
const GET_CONCURRENCY = 5;
const OVERLAP_SECONDS = 60 * 60;
const FULL_SCAN_EVERY_SECONDS = 24 * 60 * 60;
const PREVIEW_SIZE = 5;
const LABELS_TTL_MS = 5 * 60_000;

const status = (error: unknown) => (error instanceof NangoError && error.kind === 'REJECTED' ? error.status : null);
const nowSeconds = () => Math.floor(Date.now() / 1000);

function readSettings(settings: Record<string, unknown>): GmailSettings | null {
  const { labelId, labelName, query, lookbackDays } = settings as Partial<GmailSettings>;
  if (typeof labelId !== 'string' || !LABEL_ID.test(labelId)) return null;
  return {
    labelId,
    labelName: typeof labelName === 'string' && labelName.trim() ? labelName : labelId,
    query: typeof query === 'string' ? query.slice(0, MAX_QUERY) : '',
    lookbackDays: clampDays(lookbackDays),
  };
}

function clampDays(v: unknown): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isInteger(n) ? Math.min(Math.max(n, 1), MAX_LOOKBACK_DAYS) : DEFAULT_LOOKBACK_DAYS;
}

/** A Gmail search the owner typed: one line, bounded, without operators that would widen it past the label. */
function cleanQuery(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new AppError('VALIDATION_ERROR', 'The Gmail search must be text.');
  const q = v.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (q.length > MAX_QUERY) throw new AppError('VALIDATION_ERROR', `Keep the Gmail search under ${MAX_QUERY} characters.`);
  if (/\b(in|label):(anywhere|spam|trash)\b/i.test(q)) throw new AppError('VALIDATION_ERROR', 'Spam and Trash are never imported. Remove "in:spam", "in:trash" or "in:anywhere" from the search.');
  return q;
}

/** Identifies the choice a checkpoint belongs to: a new label or search starts from the full window again. */
const fingerprintOf = (s: GmailSettings) => createHash('sha256').update(JSON.stringify([s.labelId, s.query, s.lookbackDays])).digest('hex').slice(0, 24);

function readCheckpoint(settings: Record<string, unknown>, fingerprint: string): Checkpoint | null {
  const c = settings[IMPORT_CHECKPOINT_KEY] as Partial<Checkpoint> | undefined;
  if (!c || c.fingerprint !== fingerprint) return null;
  const now = nowSeconds();
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= now + 300;
  return ok(c.since) && ok(c.fullScanAt) ? { fingerprint, since: c.since, fullScanAt: c.fullScanAt } : null;
}

/** Runs `fn` over `items`, at most `limit` at a time, keeping order. */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

@Injectable()
export class GmailAdapter implements IntegrationAdapter {
  private readonly logger = new Logger(GmailAdapter.name);

  readonly provider = GMAIL_PROVIDER;
  readonly displayName = 'Gmail';
  readonly description = 'Let Ask RealtyVA read, search and send email from your Gmail, and turn lead emails into leads.';
  readonly features = [
    'Ask RealtyVA reads, searches, sends and replies to email',
    'Optional: emails in a label become leads',
    'Every email is approved by you before it is sent',
  ] as const;
  readonly capabilities = ['lead_import'] as const;
  readonly fallbackCategories = ['communication', 'productivity'] as const;
  /** Read and send only: nothing labels, archives, trashes, deletes or drafts. */
  readonly requiredScopes = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.send'] as const;
  /** Asked for before: broader than anything RealtyVA does with a mailbox. */
  readonly retiredScopes = ['https://www.googleapis.com/auth/gmail.modify'] as const;
  readonly leadSourceProvider = LeadSourceProvider.GMAIL;

  /** Labels per connection, so the setup screen and its save read them once. */
  private readonly labelCache = new Map<string, { at: number; labels: UsableLabel[] }>();

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    const me = await this.profile(ctx);
    return {
      accountName: me.emailAddress ?? null,
      accountEmail: me.emailAddress ?? null,
      externalAccountId: me.emailAddress ?? null,
      metadata: { messagesTotal: typeof me.messagesTotal === 'number' ? me.messagesTotal : null },
    };
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      await this.profile(ctx);
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly setup: AdapterSetup = {
    // labels: no parent. preview: parentId = JSON {labelId, query, lookbackDays}, the unsaved choice.
    resourceKinds: ['labels', 'preview'],

    // Lead import is optional: the mailbox works for the assistant without it.
    state: (settings): SetupState => {
      const s = readSettings(settings);
      if (!s) return { complete: true, missing: null, summary: 'Lead import off' };
      return { complete: true, missing: null, summary: s.query ? `${s.labelName} · ${s.query}` : s.labelName };
    },

    listResources: async (ctx, kind, parentId): Promise<SetupResource[]> => {
      if (kind === 'labels') {
        const labels = await this.labels(ctx, { fresh: true });
        return labels.map((l) => ({ id: l.id, name: l.name, detail: { system: l.system } }));
      }
      if (kind === 'preview') {
        let input: Record<string, unknown>;
        try {
          input = JSON.parse(parentId ?? '') as Record<string, unknown>;
        } catch {
          throw new AppError('VALIDATION_ERROR', 'Choose a label first.');
        }
        const s = await this.checkChoice(ctx, input);
        return this.preview(ctx, s);
      }
      throw new AppError('VALIDATION_ERROR', `Gmail has no "${kind}" to list.`);
    },

    saveSettings: async (ctx, input) => {
      // No label: lead import off. The mailbox stays connected for the assistant.
      if (input.labelId === null || input.labelId === undefined || input.labelId === '') return {};
      const s = await this.checkChoice(ctx, input);
      // Proves the search is valid and the mailbox readable before anything is stored.
      await this.list(ctx, s.labelId, this.search(s, nowSeconds() - s.lookbackDays * 86_400), null, 1);
      const settings: GmailSettings = s;
      return { ...settings };
    },
  };

  readonly import: AdapterImport<Cursor> = {
    sourceName: (settings) => {
      const s = readSettings(settings);
      return s ? `Gmail · ${s.labelName}` : 'Gmail';
    },

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const s = readSettings(ctx.settings);
      // Lead import is off: nothing to read, and no Gmail call is made.
      if (!s) return { records: [], next: null };

      let run: Omit<Cursor, 'pageToken'>;
      if (cursor) {
        run = cursor;
      } else {
        // The run's search is fixed here: mail arriving during the run is read by the next one.
        const startedAt = nowSeconds();
        const fingerprint = fingerprintOf(s);
        const prior = readCheckpoint(ctx.settings, fingerprint);
        const windowStart = startedAt - s.lookbackDays * 86_400;
        const full = !prior || startedAt - prior.fullScanAt >= FULL_SCAN_EVERY_SECONDS;
        const after = full ? windowStart : Math.max(windowStart, prior.since - OVERLAP_SECONDS);
        const me = await this.profile(ctx);
        run = {
          labelId: s.labelId,
          q: this.search(s, after),
          mailbox: me.emailAddress?.toLowerCase() ?? null,
          checkpoint: { fingerprint, since: startedAt, fullScanAt: full ? startedAt : prior.fullScanAt },
        };
      }

      const page = await this.list(ctx, run.labelId, run.q, cursor?.pageToken ?? null, PAGE_SIZE);
      const ids = (page.messages ?? []).map((m) => m?.id).filter((id): id is string => typeof id === 'string' && MESSAGE_ID.test(id));
      const messages = await mapLimit(ids, GET_CONCURRENCY, (id) => this.message(ctx, id));

      const records: ImportedRecord[] = [];
      for (const m of messages) {
        const decoded = m ? decodeMessage(m) : null;
        if (decoded) records.push(toImportedRecord(decoded, run.mailbox));
      }

      // The token must move, so a provider bug can never loop the run.
      const token = typeof page.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : null;
      return {
        records,
        next: token && token !== cursor?.pageToken ? { ...run, pageToken: token } : null,
        checkpoint: { ...run.checkpoint },
      };
    },
  };

  // ─── Gmail calls ───────────────────────────────────────────────────────────

  private async profile(ctx: AdapterContext): Promise<{ emailAddress?: string; messagesTotal?: number }> {
    try {
      return await ctx.client.get(`${API}/profile`);
    } catch (error) {
      throw this.explain(error);
    }
  }

  private async labels(ctx: AdapterContext, opts: { fresh?: boolean } = {}): Promise<UsableLabel[]> {
    const hit = this.labelCache.get(ctx.connectionId);
    if (!opts.fresh && hit && Date.now() - hit.at < LABELS_TTL_MS) return hit.labels;
    let res: { labels?: GmailLabel[] | null };
    try {
      res = await ctx.client.get(`${API}/labels`);
    } catch (error) {
      throw this.explain(error);
    }
    const labels = usableLabels(res.labels ?? []);
    this.labelCache.delete(ctx.connectionId);
    this.labelCache.set(ctx.connectionId, { at: Date.now(), labels });
    if (this.labelCache.size > 500) this.labelCache.delete(this.labelCache.keys().next().value!);
    return labels;
  }

  private async list(
    ctx: AdapterContext,
    labelId: string,
    q: string,
    pageToken: string | null,
    maxResults: number,
  ): Promise<{ messages?: { id?: string }[] | null; nextPageToken?: string | null }> {
    // By label id, not "label:" in the search: a search matches label NAMES, and an id never changes when a label is renamed.
    try {
      return await ctx.client.get(`${API}/messages`, { labelIds: labelId, q, maxResults, ...(pageToken ? { pageToken } : {}) });
    } catch (error) {
      throw this.explain(error);
    }
  }

  /** One message, or null when it was deleted between the listing and now. */
  private async message(ctx: AdapterContext, id: string): Promise<GmailMessage | null> {
    try {
      return await ctx.client.get<GmailMessage>(`${API}/messages/${encodeURIComponent(id)}`, { format: 'full' });
    } catch (error) {
      if (status(error) === 404) return null;
      throw this.explain(error);
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────

  /**
   * The Gmail search a run uses (the label goes separately, as labelIds): the
   * owner's search, mail since `after` (unix seconds), never the mailbox's own
   * sent mail or chats. Gmail excludes Spam and Trash from list results by default.
   */
  private search(s: GmailSettings, after: number): string {
    return [s.query ? `(${s.query})` : '', `after:${Math.max(0, Math.floor(after))}`, '-from:me', '-in:chats'].filter(Boolean).join(' ');
  }

  /** The owner's choice, checked against the mailbox: the label must exist; never trusted from the browser. */
  private async checkChoice(ctx: AdapterContext, input: Record<string, unknown>): Promise<GmailSettings> {
    const labelId = typeof input.labelId === 'string' ? input.labelId.trim() : '';
    if (!LABEL_ID.test(labelId)) throw new AppError('VALIDATION_ERROR', 'Choose the Gmail label your lead emails arrive in.');
    const label = (await this.labels(ctx, { fresh: true })).find((l) => l.id === labelId);
    if (!label) throw new AppError('VALIDATION_ERROR', 'That Gmail label no longer exists. Pick another one.');
    return { labelId: label.id, labelName: label.name, query: cleanQuery(input.query), lookbackDays: clampDays(input.lookbackDays) };
  }

  /** The newest few matching emails and the lead each would become, so the owner sees the result before saving. */
  private async preview(ctx: AdapterContext, s: GmailSettings): Promise<SetupResource[]> {
    const [me, page] = await Promise.all([this.profile(ctx), this.list(ctx, s.labelId, this.search(s, nowSeconds() - s.lookbackDays * 86_400), null, PREVIEW_SIZE)]);
    const mailbox = me.emailAddress?.toLowerCase() ?? null;
    const ids = (page.messages ?? []).map((m) => m?.id).filter((id): id is string => typeof id === 'string' && MESSAGE_ID.test(id));
    const messages = await mapLimit(ids, GET_CONCURRENCY, (id) => this.message(ctx, id));
    const out: SetupResource[] = [];
    for (const m of messages) {
      const decoded = m ? decodeMessage(m) : null;
      if (!decoded) continue;
      const lead = parseLead(decoded, mailbox);
      out.push({
        id: decoded.id,
        name: decoded.subject || '(no subject)',
        detail: {
          from: decoded.from?.email ?? null,
          receivedAt: decoded.receivedAt?.toISOString() ?? null,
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
    return out;
  }

  /** Gmail's refusals as something the owner can act on. */
  private explain(error: unknown): unknown {
    const code = status(error);
    if (code === 400) {
      return new AppError('VALIDATION_ERROR', 'Gmail did not accept that search. Check the search text (it works like the Gmail search box).');
    }
    if (code === 403 && /has not been used|is disabled|accessNotConfigured|SERVICE_DISABLED/i.test((error as NangoError).detail ?? '')) {
      return new AppError('CONFLICT', 'The Gmail API is not enabled for this app. An admin must enable it in Google Cloud, then try again.');
    }
    if (code === 403) {
      this.logger.warn(`Gmail refused a request (403): ${(error as NangoError).detail ?? 'no detail'}`);
      return new AppError(
        'CONFLICT',
        'Gmail refused access. Reconnect the account and allow RealtyVA to read your email; if it is a Google Workspace account, your admin may need to allow the app.',
      );
    }
    return error;
  }
}
