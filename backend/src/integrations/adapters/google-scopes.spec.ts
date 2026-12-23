import { describe, expect, it, vi } from 'vitest';
import { NangoEnvCredentialsSync } from '../nango/env-credentials-sync.service';
import { NangoError } from '../nango/nango.service';
import { GmailAdapter } from './gmail/gmail.adapter';
import { GoogleFormsAdapter } from './google-forms/google-forms.adapter';
import { GoogleSheetsAdapter } from './google-sheets/google-sheets.adapter';

/** What Google's OAuth verification was given (docs/GOOGLE_OAUTH_VERIFICATION.md). A new scope needs a new review. */
const g = (s: string) => `https://www.googleapis.com/auth/${s}`;
const SHEET_ID = 'sheet-0123456789-0123456789';
const FORM_ID = 'form-0123456789-0123456789';

const ctx = (get: (endpoint: string) => unknown, settings: Record<string, unknown> = {}) =>
  ({ connectionId: 'c-1', orgId: 'o-1', settings, actorId: null, client: { get: vi.fn(async (e: string) => get(e)) } }) as any;

describe('Google scopes', () => {
  it('asks only for what was declared to Google', () => {
    expect([...new GoogleSheetsAdapter().requiredScopes]).toEqual([g('drive.file'), 'openid', 'email']);
    expect([...new GoogleFormsAdapter().requiredScopes]).toEqual([g('drive.file'), 'openid', 'email']);
    expect([...new GmailAdapter().requiredScopes]).toEqual([g('gmail.readonly'), g('gmail.send')]);
  });

  it.each([
    [new GoogleSheetsAdapter(), [g('spreadsheets.readonly'), 'openid', 'email']],
    [new GoogleSheetsAdapter(), [g('spreadsheets'), 'openid', 'email']],
    [new GoogleFormsAdapter(), [g('forms.body.readonly'), g('forms.responses.readonly'), 'openid', 'email']],
  ])('replaces the old scopes in an existing Nango integration', async (adapter, stored) => {
    const updateIntegration = vi.fn();
    const nango = {
      listConfigured: async () => [{ provider: adapter.provider, unique_key: adapter.provider }],
      getIntegration: async () => ({ credentials: { client_id: '1-a.apps.googleusercontent.com', client_secret: 's', scopes: stored.join(',') } }),
      updateIntegration,
    };
    const env = { for: () => ({ clientId: '1-a.apps.googleusercontent.com', clientSecret: 's', scopes: null, source: 'GOOGLE' }) };
    const sync = new NangoEnvCredentialsSync(nango as any, { get: () => adapter } as any, env as any);
    expect(await sync.sync(adapter.provider, { auth_mode: 'OAUTH2', authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth' } as any)).toBe('updated');
    expect(updateIntegration.mock.calls[0][1].credentials.scopes.split(',').sort()).toEqual(['email', g('drive.file'), 'openid']);
  });
});

describe('a file RealtyVA was not given access to', () => {
  const refused = (status: number) => () => {
    throw new NangoError('REJECTED', 'no', status);
  };

  it.each([404, 403])('tells the owner to choose it again (HTTP %i)', async (status) => {
    await expect(new GoogleSheetsAdapter().setup.listResources(ctx(refused(status)), 'tabs', SHEET_ID)).rejects.toThrow('Choose it again from Google Drive');
    await expect(new GoogleFormsAdapter().setup.listResources(ctx(refused(status)), 'form', FORM_ID)).rejects.toThrow(/Choose (it|the form) again from Google Drive/);
  });
});

describe('importing what was picked', () => {
  it('reads a sheet from the picked id to leads', async () => {
    const adapter = new GoogleSheetsAdapter();
    const c = ctx((e) =>
      !e.includes('/values/')
        ? { properties: { title: 'Buyers' }, sheets: [{ properties: { sheetId: 0, title: 'Leads', gridProperties: { rowCount: 3 } } }] }
        : e.endsWith(encodeURIComponent('!1:1'))
          ? { values: [['Name', 'Email', 'Phone']] }
          : { values: [['Ann Lee', 'ann@example.com', '+15550001111'], ['Nobody', '', '']] },
    );
    c.settings = await adapter.setup.saveSettings(c, { spreadsheetId: SHEET_ID, sheetId: 0 });
    expect(c.settings).toMatchObject({ spreadsheetId: SHEET_ID, spreadsheetName: 'Buyers', fieldMap: { email: 'Email', phone: 'Phone' } });
    const page = await adapter.import.fetchPage(c, null);
    expect(page.records.filter((r) => r.externalId === 'email:ann@example.com')).toHaveLength(1);
    expect(page.next).toBeNull();
  });

  it('refuses something that is not a file id', async () => {
    const c = ctx(() => ({}));
    await expect(new GoogleFormsAdapter().setup.saveSettings(c, { formId: 'https://docs.google.com/forms/d/x/edit' })).rejects.toThrow('Choose a Google Form');
    await expect(new GoogleSheetsAdapter().setup.saveSettings(c, { spreadsheetId: '../x', sheetId: 0 })).rejects.toThrow('Choose a Google Sheet');
    expect(c.client.get).not.toHaveBeenCalled();
  });
});
