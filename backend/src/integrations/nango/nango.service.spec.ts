import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { NangoEnv } from '@/common/utils/interface';
import { NangoService } from './nango.service';

const serviceWith = (env: Partial<NangoEnv>) =>
  new NangoService({ get: (key: keyof NangoEnv) => env[key] } as unknown as ConfigService<NangoEnv, true>);

describe('NangoService.oauthCallbackUrl', () => {
  it('is Nango Cloud’s callback when no host is set', () => {
    expect(serviceWith({}).oauthCallbackUrl).toBe('https://api.nango.dev/oauth/callback');
  });

  it('is <NANGO_HOST>/oauth/callback for a self-hosted Nango', () => {
    expect(serviceWith({ NANGO_HOST: 'https://nango.realtyva.ai/' }).oauthCallbackUrl).toBe('https://nango.realtyva.ai/oauth/callback');
  });

  it('is NANGO_CALLBACK_URL when the environment has its own callback (local Docker Nango)', () => {
    const nango = serviceWith({ NANGO_HOST: 'http://localhost:3003', NANGO_CALLBACK_URL: 'https://localhost:3443/oauth/callback' });
    expect(nango.oauthCallbackUrl).toBe('https://localhost:3443/oauth/callback');
  });
});
