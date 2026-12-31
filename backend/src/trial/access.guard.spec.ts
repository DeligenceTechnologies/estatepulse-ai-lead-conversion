import 'reflect-metadata';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { Reflector } from '@nestjs/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetOrgStatus } from '@/common/utils/org-suspension';
import { AccessGuard } from './access.guard';
import { AllowWithoutAccess } from './allow-without-access.decorator';

class Leads {
  create() {}
  @AllowWithoutAccess()
  pause() {}
}
@AllowWithoutAccess()
class Support {
  create() {}
}

const ORG = 'org-guard';
const setup = (ended = true) => {
  const prisma = {
    organization: { findUnique: async () => ({ status: 'active' }) },
    organizationTrial: { findUnique: async () => ({ endsAt: new Date(Date.now() + (ended ? -1000 : 86_400_000)), grantedAt: null }) },
    subscription: { findUnique: async () => null },
  } as any;
  const guard = new AccessGuard(new Reflector(), prisma);
  const call = (method: string, cls: any = Leads, handler = 'create', auth: object | null = { organizationId: ORG, permissions: ['lead.create'] }) =>
    guard.canActivate({ getType: () => 'http', getHandler: () => cls.prototype[handler], getClass: () => cls, switchToHttp: () => ({ getRequest: () => ({ method, auth }) }) } as any);
  return { guard, call };
};

beforeEach(() => {
  forgetOrgStatus(ORG);
  process.env.TRIAL_MODE = 'enforce';
});
afterEach(() => {
  delete process.env.TRIAL_MODE;
});

describe('AccessGuard', () => {
  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND'])('refuses a %s nobody marked', async (method) => {
    await expect(setup().call(method)).rejects.toMatchObject({ status: 403, response: { error: { code: 'ACCESS_ENDED' } } });
  });

  it('leaves reading open', async () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(await setup().call(method)).toBe(true);
  });

  it('lets marked routes and controllers through', async () => {
    expect(await setup().call('POST', Leads, 'pause')).toBe(true);
    expect(await setup().call('POST', Support)).toBe(true);
  });

  it('leaves public routes (webhooks) and RealtyVA staff alone', async () => {
    expect(await setup().call('POST', Leads, 'create', null)).toBe(true);
    expect(await setup().call('POST', Leads, 'create', { organizationId: ORG, permissions: ['platform.admin'] })).toBe(true);
  });

  it('does nothing while there is time left', async () => {
    expect(await setup(false).call('POST')).toBe(true);
  });

  it('observe only logs, once an hour per organization', async () => {
    process.env.TRIAL_MODE = 'observe';
    const { guard, call } = setup();
    const warn = vi.spyOn((guard as any).logger, 'warn').mockImplementation(() => undefined);
    expect(await call('POST')).toBe(true);
    expect(await call('POST')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

/** Every opening in the lock, on purpose: a new one has to be added here too. */
describe('the routes that work without access', () => {
  it('are exactly these', () => {
    const src = path.resolve(__dirname, '..');
    const found: string[] = [];
    for (const file of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!file.endsWith('.controller.ts')) continue;
      const lines = readFileSync(path.join(src, file), 'utf8').split('\n');
      const base = lines.find((l) => l.startsWith('@Controller('));
      lines.forEach((line, i) => {
        if (line.trim() === '@AllowWithoutAccess()') found.push(`${path.basename(file, '.controller.ts')} ${lines[i - 1].trim() === base ? 'ALL' : lines[i - 1].trim()}`);
      });
    }
    expect(found.sort()).toEqual(
      [
        "ai-settings @Delete('api-key')",
        "assistant @Delete('threads/:id')",
        "assistant @Post('actions/:id/stop')",
        "assistant @Post('threads/:id/stop')",
        'auth ALL',
        'billing ALL',
        'calendar-connection @Delete()',
        "connections @Post('connections/:id/disconnect')",
        "custom-webhook @Delete(':id')",
        "custom-webhook @Post(':id/pause')",
        "followup @Delete(':id')",
        "followup @Post('enrollments/:id/stop')",
        "in-call-booking @Post('disable')",
        "organization @Delete(':id')",
        "outreach @Post('batches/:id/cancel')",
        "outreach-control @Post(':id/outreach/pause')",
        'primary-sync @Delete()',
        "slack-link @Delete('me/link')",
        "slack-link @Delete('members/:userId')",
        "sms-conversation @Post('disable')",
        'support ALL',
        "telnyx @Delete('accounts/:id')",
        "telnyx @Delete('credentials')",
        "telnyx @Post('numbers/unassign')",
        'trial ALL',
        "user @Delete(':id')",
        "user @Post(':id/deactivate')",
      ].sort(),
    );
  });
});
