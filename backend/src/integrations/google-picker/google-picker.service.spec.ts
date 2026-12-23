import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NangoError } from '../nango/nango.service';
import { DRIVE_FILE_SCOPE, GooglePickerService } from './google-picker.service';

const CONNECTION = { providerConfigKey: 'google-sheet', nangoConnectionId: 'n-1', connectedById: 'u-1' };
const MIME = 'application/vnd.google-apps.spreadsheet';
const EMAIL = 'https://www.googleapis.com/auth/userinfo.email';

const answer = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body }) as Response;
const info = (scope: string, aud = '123456-abc.apps.googleusercontent.com') => answer(200, { scope, aud });

function setup(opts: { apiKey?: string; tagUser?: string | null; credentials?: unknown } = {}) {
  const nango = {
    configured: true,
    getConnection: vi.fn(async (_k: string, _c: string, force: boolean) => ({
      credentials: opts.credentials ?? { type: 'OAUTH2', access_token: force ? 'fresh' : 'token', refresh_token: 'refresh-secret' },
    })),
    ownerOf: () => ({ organizationId: 'org-1', userId: opts.tagUser === undefined ? 'u-1' : opts.tagUser }),
  };
  const config = { get: () => opts.apiKey ?? 'key' };
  return { nango, service: new GooglePickerService(config as any, nango as any) };
}

const codeOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as any).getResponse?.().error.code ?? (e as NangoError).kind;
  }
  return 'no error';
};

describe('GooglePickerService', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('hands out a drive.file token, the key and the project number, and never the refresh token', async () => {
    fetchMock.mockResolvedValue(info(`openid ${EMAIL} ${DRIVE_FILE_SCOPE}`));
    const s = setup();
    const session = await s.service.open('u-1', CONNECTION, MIME, 'Google Sheets');
    expect(session).toEqual({ accessToken: 'token', apiKey: 'key', appId: '123456', mimeType: MIME });
    // The token goes in the body: a URL ends up in logs.
    expect(fetchMock.mock.calls[0][0]).not.toContain('token=');
  });

  it.each([
    ['an account connected with the old scope', `openid ${EMAIL} https://www.googleapis.com/auth/spreadsheets.readonly`],
    ['a token that can also read Gmail', `${DRIVE_FILE_SCOPE} https://www.googleapis.com/auth/gmail.readonly`],
    ['a consent where Drive was unticked', `openid ${EMAIL}`],
  ])('asks to reconnect: %s', async (_name, scope) => {
    fetchMock.mockResolvedValue(info(scope));
    expect(await codeOf(setup().service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('GOOGLE_PICKER_RECONNECT');
  });

  it("does not open a colleague's Drive", async () => {
    expect(await codeOf(setup().service.open('u-2', CONNECTION, MIME, 'Google Sheets'))).toBe('GOOGLE_PICKER_NOT_YOURS');
    // Reconnected by someone else since: it is their Google account now.
    expect(await codeOf(setup({ tagUser: 'u-2' }).service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('GOOGLE_PICKER_NOT_YOURS');
    // No tag: whoever connected it.
    expect(await codeOf(setup({ tagUser: null }).service.open('u-2', CONNECTION, MIME, 'Google Sheets'))).toBe('GOOGLE_PICKER_NOT_YOURS');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gets a new token once when Google refuses the stored one', async () => {
    fetchMock.mockResolvedValueOnce(answer(400, { error: 'invalid_token' })).mockResolvedValueOnce(info(DRIVE_FILE_SCOPE));
    const s = setup();
    expect((await s.service.open('u-1', CONNECTION, MIME, 'Google Sheets')).accessToken).toBe('fresh');
    fetchMock.mockResolvedValue(answer(400, { error: 'invalid_token' }));
    expect(await codeOf(s.service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('REAUTH');
  });

  it('never calls a Google outage a dead grant', async () => {
    fetchMock.mockResolvedValueOnce(answer(503, null));
    expect(await codeOf(setup().service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('INTEGRATION_UNAVAILABLE');
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    expect(await codeOf(setup().service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('INTEGRATION_UNAVAILABLE');
  });

  it('says so when the server has no API key, or the connection no token', async () => {
    expect(await codeOf(setup({ apiKey: ' ' }).service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('INTEGRATION_NOT_CONFIGURED');
    expect(await codeOf(setup({ credentials: { type: 'API_KEY', apiKey: 'x' } }).service.open('u-1', CONNECTION, MIME, 'Google Sheets'))).toBe('REAUTH');
  });
});
