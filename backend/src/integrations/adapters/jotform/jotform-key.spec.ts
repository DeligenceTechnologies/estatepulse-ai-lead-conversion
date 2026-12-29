import { describe, expect, it, vi } from 'vitest';
import { ConnectionRefused } from '../adapter.interface';
import { NangoError } from '../../nango/nango.service';
import { JOTFORM_KEY_REJECTED, JotformAdapter } from './jotform.adapter';

/** QA M-4: a wrong Jotform API key ended in "did not accept the new connection", which does not say what is wrong. */
describe('connecting Jotform with a wrong API key', () => {
  const ctx = (get: (...args: unknown[]) => Promise<unknown>) => ({ connectionId: 'conn-1', settings: {}, client: { get } }) as never;

  it('is refused in words that name the key, on every Jotform host', async () => {
    const get = vi.fn(async () => ({ responseCode: 401, message: 'Invalid API key' }));
    const error = await new JotformAdapter().identify(ctx(get)).catch((e) => e);
    expect(error).toBeInstanceOf(ConnectionRefused);
    expect(error.code).toBe('INTEGRATION_KEY_REJECTED');
    expect(error.message).toBe(JOTFORM_KEY_REJECTED);
    expect(error.message).toContain('did not accept this API key');
    // Every region was asked before giving up: a key can belong to the EU or HIPAA host.
    expect(get.mock.calls.length).toBeGreaterThan(1);
  });

  it('a Jotform outage is not reported as a wrong key', async () => {
    const get = vi.fn(async () => {
      throw new NangoError('UNAVAILABLE', 'Jotform is down', 503);
    });
    const error = await new JotformAdapter().identify(ctx(get)).catch((e) => e);
    expect(error).not.toBeInstanceOf(ConnectionRefused);
  });

  it('a good key connects and is named after its account', async () => {
    const get = vi.fn(async () => ({ responseCode: 200, content: { username: 'oakline', email: 'office@oakline.test' } }));
    expect(await new JotformAdapter().identify(ctx(get))).toMatchObject({ accountName: 'office@oakline.test', externalAccountId: 'oakline' });
  });
});
