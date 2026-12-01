import { Injectable, Logger } from '@nestjs/common';
import { LeadSourceProvider } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import type {
  AccountIdentity,
  AdapterContext,
  AdapterImport,
  AdapterSetup,
  ImportPage,
  ImportedRecord,
  IntegrationAdapter,
  SetupResource,
  SetupState,
} from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import {
  MAPPABLE,
  RESPONDENT_EMAIL,
  collectsEmail,
  compatible,
  flattenForm,
  formTitle,
  isUsableResponse,
  suggestFieldMap,
  toImportedRecord,
  type FieldMap,
  type FormsQuestion,
  type GoogleFormDefinition,
  type GoogleFormResponse,
  type MappableField,
} from './google-forms.mapping';

/**
 * Google Forms through Nango. Nango's "google-forms" provider (OAuth 2)
 * proxies to https://forms.googleapis.com and refreshes the token; this
 * process never sees it.
 *
 * Endpoints (Forms API v1):
 *  - GET /v1/forms/{formId}                                  title, settings, questions
 *  - GET /v1/forms/{formId}/responses?pageSize=&pageToken=   responses (max 5000 per page)
 *  - GET https://www.googleapis.com/oauth2/v3/userinfo       who granted access (best effort)
 *
 * No Drive scope: listing a user's forms needs a restricted Drive scope and a
 * Google security review. The owner pastes the form's EDIT link instead (the
 * id in /forms/d/<id>/edit). The public /forms/d/e/<id>/viewform link carries
 * a different, responder-only id the API rejects, so it is refused with a hint.
 *
 * Google only returns responses to the form's owner and editors: the
 * connected account must be one of them.
 *
 * Every run reads all responses (Google has no ordering guarantee and an
 * edited response keeps its id); the importer skips unchanged ones without a
 * write. Read-only: nothing is written back to the form.
 */

interface FormsSettings {
  formId: string;
  formName: string;
  fieldMap: FieldMap;
}

interface Cursor {
  pageToken: string;
}

/** Forms API form ids: the long base64url id of the edit link. */
const FORM_ID = /^[A-Za-z0-9_-]{20,100}$/;
const QUESTION_ID = /^(respondent:email|[A-Za-z0-9_-]{1,64})$/;
const RESPONSE_PAGE_SIZE = 5000;
const FORM_TTL_MS = 5 * 60_000;
const USERINFO_BASE = 'https://www.googleapis.com';

const RESPONDER_LINK =
  'That is the link people fill the form in with. Open the form in Google Forms (the editor) and paste the link from the address bar: it looks like https://docs.google.com/forms/d/…/edit';

/**
 * A pasted edit link or a bare id -> the form id. Throws a readable error for
 * the responder link (/d/e/…, forms.gle) since that is the most common paste.
 */
export function formIdFrom(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) throw new AppError('VALIDATION_ERROR', 'Paste the link of your Google Form.');
  if (/forms\.gle\//i.test(trimmed) || /\/forms\/(u\/\d+\/)?d\/e\//.test(trimmed)) throw new AppError('VALIDATION_ERROR', RESPONDER_LINK);
  const fromUrl = /\/forms\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]+)/.exec(trimmed)?.[1];
  const id = fromUrl ?? trimmed;
  if (!FORM_ID.test(id)) {
    throw new AppError('VALIDATION_ERROR', 'That does not look like a Google Forms link. Copy it from the address bar while the form is open in the editor.');
  }
  return id;
}

function readSettings(settings: Record<string, unknown>): FormsSettings | null {
  const { formId, formName, fieldMap } = settings as Partial<FormsSettings>;
  if (typeof formId !== 'string' || !FORM_ID.test(formId)) return null;
  if (!fieldMap || typeof fieldMap !== 'object' || Array.isArray(fieldMap)) return null;
  const clean: FieldMap = {};
  for (const target of MAPPABLE) {
    const id = (fieldMap as Record<string, unknown>)[target];
    if (typeof id === 'string' && QUESTION_ID.test(id)) clean[target] = id;
  }
  return { formId, formName: typeof formName === 'string' && formName.trim() ? formName : formId, fieldMap: clean };
}

const status = (error: unknown) => (error instanceof NangoError && error.kind === 'REJECTED' ? error.status : null);

interface FormEntry {
  at: number;
  title: string;
  questions: FormsQuestion[];
  collectsEmail: boolean;
  responderUri: string | null;
}

@Injectable()
export class GoogleFormsAdapter implements IntegrationAdapter {
  private readonly logger = new Logger(GoogleFormsAdapter.name);

  readonly provider = 'google-forms';
  readonly displayName = 'Google Forms';
  readonly description =
    'Turn Google Forms responses into leads. Paste the form link, check which question holds the name, email, phone and budget, and every response arrives as a lead.';
  readonly features = [
    'Sign in with Google; connect several Google accounts',
    'Works with any form the account owns or can edit: paste its link',
    'Automatic question mapping you can adjust (name, email, phone, budget, bedrooms…), including the email Google collects',
    'Answers to the other questions are kept on the lead as custom fields',
    'Renaming a question keeps its mapping; edited responses update the lead',
    'Re-syncs skip responses already imported; a person already in EstatePulse is never duplicated',
  ] as const;
  readonly capabilities = ['lead_import'] as const;
  readonly fallbackCategories = ['productivity', 'surveys'] as const;
  readonly requiredScopes = [
    'https://www.googleapis.com/auth/forms.body.readonly',
    'https://www.googleapis.com/auth/forms.responses.readonly',
    'openid',
    'email',
  ] as const;
  readonly leadSourceProvider = LeadSourceProvider.GOOGLE_FORMS;

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    try {
      const me = await ctx.client.get<{ sub?: string; email?: string; name?: string }>('/oauth2/v3/userinfo', undefined, {
        baseUrlOverride: USERINFO_BASE,
      });
      return {
        accountName: me.email ?? me.name ?? null,
        accountEmail: me.email ?? null,
        externalAccountId: me.sub ?? null,
        metadata: { name: me.name ?? null },
      };
    } catch (error) {
      // A dead grant must fail the connect; a missing email scope only costs us the label.
      if (error instanceof NangoError && error.kind === 'REAUTH') throw error;
      this.logger.warn(`Could not read the Google account: ${(error as Error).message}`);
      return { accountName: null, accountEmail: null, externalAccountId: null };
    }
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    const s = readSettings(ctx.settings);
    try {
      if (s) await this.formFor(ctx, s.formId, { fresh: true });
      else await ctx.client.get('/oauth2/v3/userinfo', undefined, { baseUrlOverride: USERINFO_BASE });
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly setup: AdapterSetup = {
    // form: parentId = the form id (the browser takes it from the pasted link). questions: parentId = form id.
    resourceKinds: ['form', 'questions'],

    state: (settings): SetupState => {
      const s = readSettings(settings);
      if (!s) return { complete: false, missing: 'Paste the link of the Google Form your leads fill in.', summary: null };
      if (!s.fieldMap.email && !s.fieldMap.phone) {
        return { complete: false, missing: 'Map the email or phone question so leads can be contacted.', summary: s.formName };
      }
      return { complete: true, missing: null, summary: s.formName };
    },

    listResources: async (ctx, kind, parentId): Promise<SetupResource[]> => {
      if (kind === 'form') {
        const formId = formIdFrom(parentId ?? '');
        const form = await this.formFor(ctx, formId, { fresh: true });
        return [
          {
            id: formId,
            name: form.title,
            detail: { questions: form.questions.length, collectsEmail: form.collectsEmail, responderUri: form.responderUri },
          },
        ];
      }
      if (kind === 'questions') {
        if (!parentId || !FORM_ID.test(parentId)) throw new AppError('VALIDATION_ERROR', 'Paste the form link first.');
        const { questions } = await this.formFor(ctx, parentId, { fresh: true });
        const suggested = suggestFieldMap(questions);
        const suggestedFor = new Map(Object.entries(suggested).map(([target, id]) => [id, target]));
        return questions.map((q) => ({
          id: q.id,
          name: q.title,
          // Same shape as Tally's and Typeform's questions, so the mapping grid reads all three.
          detail: { type: q.type, targets: MAPPABLE.filter((t) => compatible(q.type, t)), suggested: suggestedFor.get(q.id) ?? null },
        }));
      }
      throw new AppError('VALIDATION_ERROR', `Google Forms has no "${kind}" to list.`);
    },

    saveSettings: async (ctx, input) => {
      const formId = formIdFrom(typeof input.formId === 'string' ? input.formId : '');

      // Re-read from Google: the form must be one this account can edit, never trusted from the browser.
      const { title, questions } = await this.formFor(ctx, formId, { fresh: true });
      if (!questions.length) throw new AppError('VALIDATION_ERROR', `"${title}" has no questions yet. Add the name, email and phone questions first.`);

      const rawMap = input.fieldMap;
      const requested =
        rawMap && typeof rawMap === 'object' && !Array.isArray(rawMap) ? (rawMap as Record<string, unknown>) : suggestFieldMap(questions);
      const fieldMap: FieldMap = {};
      const used = new Map<string, string>();
      for (const [target, questionId] of Object.entries(requested)) {
        if (questionId === null || questionId === undefined || questionId === '') continue;
        if (!(MAPPABLE as readonly string[]).includes(target)) throw new AppError('VALIDATION_ERROR', `Unknown lead field "${target}".`);
        const question = typeof questionId === 'string' ? questions.find((q) => q.id === questionId) : undefined;
        if (!question) {
          throw new AppError(
            'VALIDATION_ERROR',
            questionId === RESPONDENT_EMAIL
              ? `"${title}" no longer collects email addresses. Map an email question instead.`
              : `The question mapped to ${target} is not in "${title}" any more.`,
          );
        }
        if (!compatible(question.type, target as MappableField)) throw new AppError('VALIDATION_ERROR', `"${question.title}" cannot be used as ${target}.`);
        const other = used.get(question.id);
        if (other) throw new AppError('VALIDATION_ERROR', `"${question.title}" is mapped to both ${other} and ${target}. Use each question once.`);
        used.set(question.id, target);
        fieldMap[target as MappableField] = question.id;
      }
      if (!fieldMap.email && !fieldMap.phone) throw new AppError('VALIDATION_ERROR', 'Map the email or phone question so leads can be contacted.');

      const settings: FormsSettings = { formId, formName: title, fieldMap };
      return { ...settings };
    },
  };

  readonly import: AdapterImport<Cursor> = {
    sourceName: (settings) => {
      const s = readSettings(settings);
      return s ? `Google Forms · ${s.formName}` : 'Google Forms';
    },

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const s = readSettings(ctx.settings);
      if (!s) throw new AppError('CONFLICT', 'Finish the Google Forms setup (form and question mapping) before syncing.');

      // The form is read fresh on a run's first page (questions may have changed) and reused for the rest.
      const { questions } = await this.formFor(ctx, s.formId, { fresh: !cursor });
      if (!cursor) {
        const live = new Set(questions.map((q) => q.id));
        const gone = Object.entries(s.fieldMap).filter(([, id]) => !live.has(id!));
        if (gone.length) {
          this.logger.warn(
            `Google Form ${s.formId} (connection ${ctx.connectionId}): mapped question(s) for ${gone.map(([t]) => t).join(', ')} no longer exist`,
          );
        }
        if (!live.has(s.fieldMap.email ?? '') && !live.has(s.fieldMap.phone ?? '')) {
          throw new AppError('CONFLICT', `The email and phone questions of "${s.formName}" were deleted. Check the question mapping.`);
        }
      }

      let res: { responses?: GoogleFormResponse[] | null; nextPageToken?: string | null };
      try {
        res = await ctx.client.get(`/v1/forms/${encodeURIComponent(s.formId)}/responses`, {
          pageSize: RESPONSE_PAGE_SIZE,
          ...(cursor?.pageToken ? { pageToken: cursor.pageToken } : {}),
        });
      } catch (error) {
        throw this.explain(error);
      }

      const records: ImportedRecord[] = (res.responses ?? [])
        .filter(isUsableResponse)
        .map((r) => toImportedRecord(r, s.formId, questions, s.fieldMap));

      // The token must move, so a provider bug can never loop the run.
      const token = typeof res.nextPageToken === 'string' && res.nextPageToken ? res.nextPageToken : null;
      return { records, next: token && token !== cursor?.pageToken ? { pageToken: token } : null };
    },
  };

  /** Short-lived cache: the form is read once for a setup screen and its save, and once per sync run, not per page. */
  private readonly formCache = new Map<string, FormEntry>();

  private async formFor(ctx: AdapterContext, formId: string, opts: { fresh?: boolean } = {}): Promise<FormEntry> {
    const key = `${ctx.connectionId}:${formId}`;
    const hit = this.formCache.get(key);
    if (!opts.fresh && hit && Date.now() - hit.at < FORM_TTL_MS) return hit;
    let form: GoogleFormDefinition;
    try {
      form = await ctx.client.get<GoogleFormDefinition>(`/v1/forms/${encodeURIComponent(formId)}`);
    } catch (error) {
      throw this.explain(error);
    }
    const entry: FormEntry = {
      at: Date.now(),
      title: formTitle(form),
      questions: flattenForm(form),
      collectsEmail: collectsEmail(form),
      responderUri: typeof form.responderUri === 'string' ? form.responderUri : null,
    };
    this.formCache.delete(key);
    this.formCache.set(key, entry);
    if (this.formCache.size > 500) this.formCache.delete(this.formCache.keys().next().value!);
    return entry;
  }

  /** Google's 400/403/404 on a form as something the owner can act on. */
  private explain(error: unknown): unknown {
    const code = status(error);
    if (code === 404 || code === 400) {
      return new AppError('CONFLICT', 'That Google Form was not found. Check the link (use the editor link, ending in /edit), or the form was deleted.');
    }
    if (code === 403) {
      return new AppError(
        'CONFLICT',
        'This Google account cannot read that form’s responses. Google only shares them with the form’s owner and editors: add this account as an editor, or connect the account that owns the form.',
      );
    }
    return error;
  }
}
