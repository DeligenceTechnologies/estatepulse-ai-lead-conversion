import { Injectable, Logger } from '@nestjs/common';
import { LeadSourceProvider } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type {
  AccountIdentity,
  AdapterContext,
  AdapterImport,
  AdapterSetup,
  ImportPage,
  IntegrationAdapter,
  SetupResource,
  SetupState,
} from '../adapter.interface';
import { ConnectionRefused } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import {
  MAPPABLE,
  compatible,
  isImportable,
  questionsOf,
  suggestFieldMap,
  toImportedRecord,
  type FieldMap,
  type JotformQuestion,
  type JotformQuestionDef,
  type JotformSubmission,
  type MappableField,
} from './jotform.mapping';

/**
 * Jotform through Nango. Nango's "jotform" provider is API-key auth: the
 * customer pastes their key (jotform.com → Settings → API) into Nango's
 * Connect UI, and Nango adds it as the `APIKEY` header; this process never sees it.
 *
 * Endpoints (api.jotform.com/docs):
 *  - GET /user                                         who the key belongs to
 *  - GET /user/forms?limit=&offset=&orderby=           the account's forms
 *  - GET /form/{id}/questions                          the form's questions, keyed by qid
 *  - GET /form/{id}/submissions?limit=&offset=&orderby=  submissions, 1000 per page
 *
 * Every answer is wrapped as `{ responseCode, message, content, resultSet?, "limit-left"? }`.
 *
 * Regions. Nango's provider always calls api.jotform.com, but an account on
 * Jotform's EU or HIPAA servers only answers at eu-api / hipaa-api. So the
 * host is detected (the first one whose /user accepts the key), kept in memory
 * per connection, and stored with the settings on save; later calls go to that
 * host through Nango's `baseUrlOverride` with the same key.
 *
 * Quota. Jotform caps API calls per account per DAY by plan (1,000 on Starter).
 * A sync run costs 2 calls + 1 per 1000 submissions; the remaining quota
 * (`limit-left`) is logged when it runs low. Keep INTEGRATION_SYNC_INTERVAL_SECONDS
 * sensible (≥ 600) for free accounts.
 *
 * Read-only: a submission is a record of what the person sent; nothing is
 * written back. Submissions in the trash (DELETED) are not imported.
 */

type Region = 'us' | 'eu' | 'hipaa';
const HOSTS: Record<Region, string> = {
  us: 'https://api.jotform.com',
  eu: 'https://eu-api.jotform.com',
  hipaa: 'https://hipaa-api.jotform.com',
};
const REGIONS = Object.keys(HOSTS) as Region[];

interface JotformSettings {
  formId: string;
  formName: string;
  region: Region | null;
  fieldMap: FieldMap;
}

interface JotformEnvelope<T> {
  responseCode?: number;
  message?: string;
  content?: T;
  resultSet?: { offset?: number; limit?: number; count?: number };
  'limit-left'?: number | string;
}

interface JotformUser {
  username?: string;
  name?: string;
  email?: string;
  account_type?: string;
  status?: string;
}

interface JotformForm {
  id?: string;
  title?: string;
  status?: string;
  count?: string | number;
  new?: string | number;
  updated_at?: string | null;
  created_at?: string | null;
}

interface Cursor {
  offset: number;
}

/** Jotform form ids are long integers ("241234567890123"). */
const FORM_ID = /^\d{5,25}$/;
const QUESTION_ID = /^\d{1,6}$/;
const PAGE_SIZE = 1000;
const FORM_PAGE_SIZE = 1000;
const MAX_FORM_PAGES = 10;
/** A stuck offset can never loop a run forever: 200 pages = 200,000 submissions, above the sync's own cap. */
const MAX_OFFSET = 200 * PAGE_SIZE;
const FORM_TTL_MS = 5 * 60_000;
const REGION_TTL_MS = 60 * 60_000;
const LOW_QUOTA = 100;

function readSettings(settings: Record<string, unknown>): JotformSettings | null {
  const { formId, formName, region, fieldMap } = settings as Partial<JotformSettings>;
  if (typeof formId !== 'string' || !FORM_ID.test(formId)) return null;
  if (!fieldMap || typeof fieldMap !== 'object' || Array.isArray(fieldMap)) return null;
  const clean: FieldMap = {};
  for (const target of MAPPABLE) {
    const id = (fieldMap as Record<string, unknown>)[target];
    if (typeof id === 'string' && QUESTION_ID.test(id)) clean[target] = id;
  }
  return {
    formId,
    formName: typeof formName === 'string' && formName.trim() ? formName : formId,
    region: typeof region === 'string' && region in HOSTS ? (region as Region) : null,
    fieldMap: clean,
  };
}

const statusOf = (error: unknown) => (error instanceof NangoError ? error.status : null);
/** Errors that mean "not this host / not this key", worth trying the next region on. */
const isRefusal = (error: unknown) => error instanceof NangoError && (error.kind === 'REAUTH' || error.kind === 'REJECTED');

/** Said when Jotform refuses the API key a person pasted on connect. */
export const JOTFORM_KEY_REJECTED =
  'Jotform did not accept this API key, so nothing was connected. Copy the key again from Jotform → Settings → API, then connect again.';

@Injectable()
export class JotformAdapter implements IntegrationAdapter {
  private readonly logger = new Logger(JotformAdapter.name);

  readonly provider = 'jotform';
  readonly displayName = 'Jotform';
  readonly description =
    'Turn Jotform submissions into leads. Connect with your Jotform API key, pick a form, check which field holds the name, email, phone and budget, and every submission arrives as a lead.';
  readonly features = [
    'Connect with a Jotform API key; connect several accounts',
    'Works with accounts on Jotform’s US, EU and HIPAA servers (detected automatically)',
    'Choose the form your leads fill in',
    'Automatic field mapping you can adjust, including Full Name, Phone and Address blocks',
    'Answers to the other fields are kept on the lead as custom fields',
    'Re-syncs skip submissions already imported; a person already in RealtyVA is never duplicated',
  ] as const;
  readonly capabilities = ['lead_import'] as const;
  readonly fallbackCategories = ['surveys'] as const;
  /** API-key auth: nothing to request. The key needs read access (Jotform "Read Access" keys are enough). */
  readonly requiredScopes = [] as const;
  readonly leadSourceProvider = LeadSourceProvider.JOTFORM;

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    // Detecting the region is the identity call: /user on the host that accepts the key.
    const { region, user } = await this.detect(ctx).catch((error: unknown) => {
      // No Jotform host took the key. Said in those words, and the unusable connection is removed (QA M-4:
      // the person was told "did not accept the new connection", which does not say the key is wrong).
      if (error instanceof NangoError && error.kind === 'REAUTH') throw new ConnectionRefused('INTEGRATION_KEY_REJECTED', JOTFORM_KEY_REJECTED);
      throw error;
    });
    return {
      accountName: user.email || user.username || user.name || null,
      accountEmail: user.email ?? null,
      externalAccountId: user.username ?? null,
      metadata: { region, plan: user.account_type ?? null, username: user.username ?? null },
    };
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      const region = await this.regionFor(ctx);
      await this.call<JotformUser>(ctx, region, '/user');
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly setup: AdapterSetup = {
    resourceKinds: ['forms', 'questions'],

    state: (settings): SetupState => {
      const s = readSettings(settings);
      if (!s) return { complete: false, missing: 'Choose the Jotform form your leads fill in.', summary: null };
      if (!s.fieldMap.email && !s.fieldMap.phone) {
        return { complete: false, missing: 'Map the email or phone field so leads can be contacted.', summary: s.formName };
      }
      return { complete: true, missing: null, summary: s.formName };
    },

    listResources: async (ctx, kind, parentId): Promise<SetupResource[]> => {
      if (kind === 'forms') {
        const forms = await this.listForms(ctx);
        return forms
          .map((f) => ({
            id: f.id!,
            name: f.title?.trim() || 'Untitled form',
            detail: {
              // Same shape as Tally's, so the shared form setup screen reads it.
              status: null,
              submissions: Number.isFinite(Number(f.count)) ? Number(f.count) : null,
              closed: String(f.status ?? '').toUpperCase() === 'DISABLED',
              updatedAt: f.updated_at ?? f.created_at ?? null,
            },
          }))
          .sort((a, b) => String(b.detail.updatedAt ?? '').localeCompare(String(a.detail.updatedAt ?? '')));
      }
      if (kind === 'questions') {
        if (!parentId || !FORM_ID.test(parentId)) throw new AppError('VALIDATION_ERROR', 'Choose a form first.');
        const { questions } = await this.formFor(ctx, parentId, { fresh: true });
        const suggested = suggestFieldMap(questions);
        const suggestedFor = new Map(Object.entries(suggested).map(([target, id]) => [id, target]));
        return questions.map((q) => ({
          id: q.id,
          name: q.title,
          detail: { type: q.type, targets: MAPPABLE.filter((t) => compatible(q.type, t)), suggested: suggestedFor.get(q.id) ?? null },
        }));
      }
      throw new AppError('VALIDATION_ERROR', `Jotform has no "${kind}" to list.`);
    },

    saveSettings: async (ctx, input) => {
      const formId = typeof input.formId === 'string' ? input.formId.trim() : '';
      if (!FORM_ID.test(formId)) throw new AppError('VALIDATION_ERROR', 'Choose a form.');

      // Re-read from Jotform: the form must be one this key can see, never trusted from the browser.
      const region = await this.regionFor(ctx);
      const forms = await this.listForms(ctx);
      const form = forms.find((f) => f.id === formId);
      if (!form) throw new AppError('VALIDATION_ERROR', 'That form is not in this Jotform account (or it is in the trash).');
      const { questions } = await this.formFor(ctx, formId, { fresh: true });
      if (!questions.length) throw new AppError('VALIDATION_ERROR', 'This form has no fields yet. Add the name, email and phone fields first.');
      const title = form.title?.trim() || 'Untitled form';

      const rawMap = input.fieldMap;
      const requested = rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? (rawMap as Record<string, unknown>) : suggestFieldMap(questions);
      const fieldMap: FieldMap = {};
      const used = new Map<string, string>();
      for (const [target, questionId] of Object.entries(requested)) {
        if (questionId === null || questionId === undefined || questionId === '') continue;
        if (!(MAPPABLE as readonly string[]).includes(target)) throw new AppError('VALIDATION_ERROR', `Unknown lead field "${target}".`);
        const question = typeof questionId === 'string' ? questions.find((q) => q.id === questionId) : undefined;
        if (!question) throw new AppError('VALIDATION_ERROR', `The field mapped to ${target} is not in "${title}" any more.`);
        if (!compatible(question.type, target as MappableField)) throw new AppError('VALIDATION_ERROR', `"${question.title}" cannot be used as ${target}.`);
        const other = used.get(question.id);
        // A Full Name block may fill both first and last name; any other field is used once.
        const nameSplit = question.type === 'control_fullname' && ['firstName', 'lastName'].includes(other ?? '') && ['firstName', 'lastName'].includes(target);
        if (other && !nameSplit) throw new AppError('VALIDATION_ERROR', `"${question.title}" is mapped to both ${other} and ${target}. Use each field once.`);
        used.set(question.id, target);
        fieldMap[target as MappableField] = question.id;
      }
      if (!fieldMap.email && !fieldMap.phone) throw new AppError('VALIDATION_ERROR', 'Map the email or phone field so leads can be contacted.');

      const settings: JotformSettings = { formId, formName: title, region, fieldMap };
      return { ...settings };
    },
  };

  readonly import: AdapterImport<Cursor> = {
    sourceName: (settings) => {
      const s = readSettings(settings);
      return s ? `Jotform · ${s.formName}` : 'Jotform';
    },

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const s = readSettings(ctx.settings);
      if (!s) throw new AppError('CONFLICT', 'Finish the Jotform setup (form and field mapping) before syncing.');
      const region = await this.regionFor(ctx);

      const { questions } = await this.formFor(ctx, s.formId, { fresh: !cursor });
      if (!cursor) {
        const live = new Set(questions.map((q) => q.id));
        const gone = Object.entries(s.fieldMap).filter(([, id]) => !live.has(id!));
        if (gone.length) {
          this.logger.warn(`Jotform form ${s.formId} (connection ${ctx.connectionId}): mapped field(s) for ${gone.map(([t]) => t).join(', ')} no longer exist`);
        }
        if (!live.has(s.fieldMap.email ?? '') && !live.has(s.fieldMap.phone ?? '')) {
          throw new AppError('CONFLICT', `The email and phone fields of "${s.formName}" were deleted. Check the field mapping.`);
        }
      }

      const offset = cursor?.offset ?? 0;
      let res: JotformEnvelope<JotformSubmission[]>;
      try {
        res = await this.call<JotformSubmission[]>(ctx, region, `/form/${encodeURIComponent(s.formId)}/submissions`, {
          limit: PAGE_SIZE,
          offset,
          orderby: 'created_at',
        });
      } catch (error) {
        if (statusOf(error) === 404) throw new AppError('CONFLICT', `The Jotform form "${s.formName}" was deleted, or this key can no longer see it. Choose another form.`);
        throw error;
      }

      const items = Array.isArray(res.content) ? res.content : [];
      const records = items.filter(isImportable).map((sub) => toImportedRecord(sub, s.formId, questions, s.fieldMap));
      // Newest first: a submission arriving mid-run shifts the pages by one, so one may be read twice (harmless, idempotent), none skipped.
      const next = items.length >= PAGE_SIZE && offset + PAGE_SIZE < MAX_OFFSET ? { offset: offset + PAGE_SIZE } : null;
      return { records, next };
    },
  };

  // ---- region ---------------------------------------------------------------

  private readonly regionCache = new Map<string, { at: number; region: Region }>();

  /** The host this key lives on: stored with the settings, else remembered, else detected. */
  private async regionFor(ctx: AdapterContext): Promise<Region> {
    const stored = readSettings(ctx.settings)?.region;
    if (stored) return stored;
    const hit = this.regionCache.get(ctx.connectionId);
    if (hit && Date.now() - hit.at < REGION_TTL_MS) return hit.region;
    return (await this.detect(ctx)).region;
  }

  /** Tries /user on US, then EU, then HIPAA. A transient failure stops the search (it says nothing about the region). */
  private async detect(ctx: AdapterContext): Promise<{ region: Region; user: JotformUser }> {
    let firstError: unknown = null;
    for (const region of REGIONS) {
      try {
        const res = await this.call<JotformUser>(ctx, region, '/user');
        const user = res.content && typeof res.content === 'object' ? res.content : {};
        this.regionCache.set(ctx.connectionId, { at: Date.now(), region });
        if (this.regionCache.size > 2000) this.regionCache.delete(this.regionCache.keys().next().value!);
        return { region, user };
      } catch (error) {
        if (!isRefusal(error)) throw error;
        firstError ??= error;
      }
    }
    // No host accepted the key: it is wrong or revoked. The US answer is the one to report.
    throw firstError instanceof NangoError ? new NangoError('REAUTH', firstError.message, firstError.status) : firstError;
  }

  // ---- calls ----------------------------------------------------------------

  /**
   * One Jotform call. Jotform sometimes answers HTTP 200 with an error in
   * `responseCode`; that is turned into the NangoError the HTTP status would have given.
   */
  private async call<T>(ctx: AdapterContext, region: Region, endpoint: string, params?: Record<string, string | number>): Promise<JotformEnvelope<T>> {
    const res = await ctx.client.get<JotformEnvelope<T>>(endpoint, params, region === 'us' ? {} : { baseUrlOverride: HOSTS[region] });
    const code = Number(res?.responseCode ?? 200);
    if (code === 401 || code === 403) throw new NangoError('REAUTH', `Jotform refused the API key (${code})`, code);
    if (code === 429) throw new NangoError('RATE_LIMITED', 'Jotform daily API limit reached', 429);
    if (code === 404) throw new NangoError('REJECTED', `Jotform: not found (${endpoint.split('/')[1]})`, 404);
    if (code >= 500) throw new NangoError('UNAVAILABLE', `Jotform error ${code}`, code);
    if (code >= 300) throw new NangoError('REJECTED', `Jotform refused the request (${code})`, code);

    const left = Number(res?.['limit-left']);
    if (Number.isFinite(left) && left < LOW_QUOTA) {
      this.logger.warn(`Jotform connection ${ctx.connectionId}: only ${left} API calls left today on this account`);
    }
    return res ?? {};
  }

  private readonly formCache = new Map<string, { at: number; questions: JotformQuestion[] }>();

  private async formFor(ctx: AdapterContext, formId: string, opts: { fresh?: boolean } = {}): Promise<{ questions: JotformQuestion[] }> {
    const key = `${ctx.connectionId}:${formId}`;
    const hit = this.formCache.get(key);
    if (!opts.fresh && hit && Date.now() - hit.at < FORM_TTL_MS) return hit;
    const region = await this.regionFor(ctx);
    let res: JotformEnvelope<Record<string, JotformQuestionDef>>;
    try {
      res = await this.call(ctx, region, `/form/${encodeURIComponent(formId)}/questions`);
    } catch (error) {
      if (statusOf(error) === 404) throw new AppError('CONFLICT', 'That Jotform form was deleted, or this API key can no longer see it.');
      throw error;
    }
    const entry = { at: Date.now(), questions: questionsOf(res.content) };
    this.formCache.delete(key);
    this.formCache.set(key, entry);
    if (this.formCache.size > 500) this.formCache.delete(this.formCache.keys().next().value!);
    return entry;
  }

  private async listForms(ctx: AdapterContext): Promise<JotformForm[]> {
    const region = await this.regionFor(ctx);
    const forms: JotformForm[] = [];
    for (let page = 0; page < MAX_FORM_PAGES; page++) {
      const res = await this.call<JotformForm[]>(ctx, region, '/user/forms', { limit: FORM_PAGE_SIZE, offset: page * FORM_PAGE_SIZE, orderby: 'updated_at' });
      const items = (Array.isArray(res.content) ? res.content : []).filter((f) => f && typeof f.id === 'string' && FORM_ID.test(f.id));
      forms.push(...items.filter((f) => String(f.status ?? '').toUpperCase() !== 'DELETED'));
      if (items.length < FORM_PAGE_SIZE) break;
    }
    return forms;
  }
}
