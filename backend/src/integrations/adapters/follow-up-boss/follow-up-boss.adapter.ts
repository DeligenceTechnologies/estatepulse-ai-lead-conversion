import { Injectable, Logger } from '@nestjs/common';
import type {
  AccountIdentity,
  AdapterContext,
  AdapterImport,
  AdapterWriteBack,
  ImportPage,
  IntegrationAdapter,
} from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import { WriteRefused, type SyncField, type SyncValue } from '../../sync/two-way';
import { personToRecord, replacePoint, SKIPPED_STAGES, type FubPerson } from './follow-up-boss.mapping';

/**
 * Follow Up Boss through Nango. Nango's "followupboss" provider (OAuth 2)
 * proxies to https://api.followupboss.com.
 *
 * Endpoints (FUB API v1):
 *  - GET /v1/identity                              the account and the signed-in user
 *  - GET /v1/people?limit=&next=&fields=allFields  people, paged by FUB's `next` token
 *  - GET /v1/people/{id}?fields=allFields          one person, before a write-back
 *  - PUT /v1/people/{id}                           two-way write-back
 *
 * The record mapping lives in follow-up-boss.mapping.ts (pure, no HTTP).
 * People in the "Trash" stage are never imported.
 */

export const FOLLOW_UP_BOSS_PROVIDER = 'followupboss';

const PAGE_SIZE = 100;

interface Cursor {
  next: string;
}

interface FubIdentity {
  account?: { id?: number | string; name?: string | null; domain?: string | null } | null;
  user?: { id?: number | string; name?: string | null; email?: string | null } | null;
}

interface FubPeoplePage {
  people?: FubPerson[];
  _metadata?: { next?: string | null; total?: number };
}

const PERSON_ID = /^\d{1,20}$/;

@Injectable()
export class FollowUpBossAdapter implements IntegrationAdapter {
  private readonly logger = new Logger(FollowUpBossAdapter.name);

  readonly provider = FOLLOW_UP_BOSS_PROVIDER;
  readonly displayName = 'Follow Up Boss';
  readonly description =
    'Sync Follow Up Boss people with your leads, both ways. New people are imported as leads and changes made in EstatePulse are written back.';
  readonly features = [
    'Imports people with name, email, phone (mobile first) and address',
    'Stage, source, assigned agent, tags and custom fields are kept on the lead',
    'Background, timeframe and price come in as motivation, timeline and budget',
    'Two-way sync: name, email, phone, background and price are written back to Follow Up Boss',
    'People in the Trash stage are skipped',
    'Unchanged people are skipped on every re-sync; a person already in EstatePulse is never duplicated',
  ] as const;
  readonly capabilities = ['lead_import', 'contacts'] as const;
  readonly fallbackCategories = ['crm'] as const;
  /** Follow Up Boss OAuth apps get full API access; there are no scopes to request. */
  readonly requiredScopes: readonly string[] = [];
  /** No Follow Up Boss value in the lead_source_provider enum yet: leads are attributed by the source's name. */
  readonly leadSourceProvider = null;

  async identify(ctx: AdapterContext): Promise<AccountIdentity> {
    try {
      const me = await ctx.client.get<FubIdentity>('/v1/identity');
      const accountId = me.account?.id !== undefined && me.account?.id !== null ? String(me.account.id) : null;
      return {
        accountName: me.account?.name ?? me.user?.name ?? null,
        accountEmail: me.user?.email ?? null,
        externalAccountId: accountId,
        metadata: { accountId, domain: me.account?.domain ?? null, user: me.user?.name ?? null },
      };
    } catch (error) {
      // A dead grant must fail the connect; anything else only costs us the label.
      if (error instanceof NangoError && error.kind === 'REAUTH') throw error;
      this.logger.warn(`Could not read the Follow Up Boss identity: ${(error as Error).message}`);
      return { accountName: null, accountEmail: null, externalAccountId: null };
    }
  }

  async validateConnection(ctx: AdapterContext): Promise<boolean> {
    try {
      await ctx.client.get('/v1/people', { limit: 1 });
      return true;
    } catch (error) {
      if (error instanceof NangoError && error.kind === 'REAUTH') return false;
      throw error;
    }
  }

  readonly import: AdapterImport<Cursor> = {
    sourceName: () => 'Follow Up Boss people',

    fetchPage: async (ctx, cursor): Promise<ImportPage<Cursor>> => {
      const page = await ctx.client.get<FubPeoplePage>('/v1/people', {
        limit: PAGE_SIZE,
        fields: 'allFields',
        sort: 'id',
        ...(cursor ? { next: cursor.next } : {}),
      });
      const people = (page.people ?? []).filter((p) => !SKIPPED_STAGES.has((p.stage ?? '').trim().toLowerCase()));
      const next = page._metadata?.next;
      return { records: people.map(personToRecord), next: next ? { next } : null };
    },
  };

  readonly writeBack: AdapterWriteBack = {
    writeScopes: [],

    // Location is read from the address list; FUB has no single field to write it to.
    fields: () => ['firstName', 'lastName', 'email', 'phone', 'location', 'timeline', 'motivation', 'maxBudget'],

    writableFields: async () => ['firstName', 'lastName', 'email', 'phone', 'motivation', 'maxBudget'],

    push: async (ctx, target, changes) => {
      if (target.objectType !== 'followupboss:person') throw new WriteRefused('Only Follow Up Boss people are written back.');
      if (!PERSON_ID.test(target.externalId)) throw new WriteRefused('This Follow Up Boss person id is not valid.');

      const body: Record<string, unknown> = {};
      let person: FubPerson | null = null;
      // FUB replaces the whole email / phone list on PUT, so read the current one first.
      const current = async () => (person ??= await ctx.client.get<FubPerson>(`/v1/people/${target.externalId}`, { fields: 'allFields' }));

      for (const [field, value] of Object.entries(changes) as [SyncField, SyncValue][]) {
        switch (field) {
          case 'firstName':
          case 'lastName':
            body[field] = value === null ? '' : String(value);
            break;
          case 'motivation':
            body.background = value === null ? '' : String(value);
            break;
          case 'maxBudget':
            body.price = value === null ? 0 : Number(value);
            break;
          case 'email':
          case 'phone': {
            if (value === null || value === '') continue; // Never wipe a contact point from FUB.
            const list = field === 'email' ? (await current()).emails : (await current()).phones;
            body[field === 'email' ? 'emails' : 'phones'] = replacePoint(list, target.meta[field], String(value), field);
            break;
          }
          default:
            break;
        }
      }
      if (!Object.keys(body).length) return;
      await ctx.client.put(`/v1/people/${target.externalId}`, body);
    },
  };
}
