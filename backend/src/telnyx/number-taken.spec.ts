import { Prisma } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { NUMBER_TAKEN, TelnyxCredentialsService } from './telnyx-credentials.service';

/**
 * QA M-1: a phone number serves one office. Connecting a number another office already uses
 * answered 500 "Internal server error" (the unique index), and the form looked dead.
 */
describe('a phone number another office already uses', () => {
  const make = (otherOfficeHasIt: boolean) => {
    const tx = { integration: { updateMany: vi.fn(async () => ({ count: 0 })), update: vi.fn(), create: vi.fn(async (a: any) => ({ id: a.data.id, ...a.data })) } };
    const prisma = {
      integration: {
        // The first lookup with a `NOT: { orgId }` filter is the "is it taken" question.
        findFirst: vi.fn(async (a: any) => (a?.where?.NOT?.orgId ? (otherOfficeHasIt ? { id: 'their-row' } : null) : null)),
      },
      $transaction: vi.fn(async (fn: any) => fn(tx)),
    };
    const service = new TelnyxCredentialsService(prisma as any, { seal: () => 'sealed', open: () => 'KEY' } as any, {} as any);
    (service as any).fromRow = vi.fn(() => ({ apiKey: 'KEY', fromNumber: '+12895550100' }));
    return { service, prisma, tx };
  };

  it('is refused with a clear message, before anything is saved', async () => {
    const { service, prisma } = make(true);
    await expect(service.saveCreds('org-1', { apiKey: 'KEY', fromNumber: '+1 (289) 555-0100' })).rejects.toMatchObject({ code: 'CONFLICT', message: NUMBER_TAKEN });
    await expect(service.createAccount('org-1', { apiKey: 'KEY', fromNumber: '+12895550100' })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('asks about the normalized number, only among active lines of other offices', async () => {
    const { service, prisma } = make(true);
    await expect(service.assertNumberFree('org-1', '+1 (289) 555-0100')).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(prisma.integration.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ phoneNumber: '+12895550100', status: 'active', NOT: { orgId: 'org-1' } }) }),
    );
  });

  it('the message never names the other office', () => {
    expect(NUMBER_TAKEN).toBe('This phone number is already connected to another RealtyVA office. Pick a different number, or disconnect it from the other office first.');
  });

  it('a free number, and no number at all, are saved as before', async () => {
    const { service, prisma } = make(false);
    await expect(service.assertNumberFree('org-1', '+12895550100')).resolves.toBeUndefined();
    await expect(service.assertNumberFree('org-1', '')).resolves.toBeUndefined();
    await service.createAccount('org-1', { apiKey: 'KEY', fromNumber: '+12895550100' });
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it('two offices saving the same number at the same moment: the database refusal reads the same, not a 500', async () => {
    const { service, prisma } = make(false);
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'x', meta: { target: 'integrations_telnyx_number_active' } }),
    );
    await expect(service.createAccount('org-1', { apiKey: 'KEY', fromNumber: '+12895550100' })).rejects.toMatchObject({ code: 'CONFLICT', message: NUMBER_TAKEN });
  });

  it('any other database error is not dressed up as "number taken"', async () => {
    const { service, prisma } = make(false);
    prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'x', meta: { target: 'integrations_one_active_telnyx' } }),
    );
    await expect(service.createAccount('org-1', { apiKey: 'KEY', fromNumber: '+12895550100' })).rejects.toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  });
});

describe('connecting a number another office uses (the Connect button)', () => {
  it('stops before Telnyx is changed and before anything is saved', async () => {
    const { TelnyxController } = await import('./telnyx.controller');
    const { AppError } = await import('@/common/errors/app-error');
    const resolveMessagingProfile = vi.fn();
    const applyMessagingProfile = vi.fn();
    const saveCreds = vi.fn();
    const controller = new TelnyxController(
      {
        getCreds: async () => ({ apiKey: 'KEY', publicKey: 'PUB', fromNumber: '', connectionId: 'app-1' }),
        assertNumberFree: async () => {
          throw new AppError('CONFLICT', NUMBER_TAKEN);
        },
        findCallControlApp: async () => 'app-1',
        resolveMessagingProfile,
        applyMessagingProfile,
        saveCreds,
        publicStatus: async () => ({}),
      } as any,
      {} as any,
      { ownsNumber: async () => true } as any,
      { pushToTelnyx: async () => undefined } as any,
      {} as any,
    );
    await expect(controller.saveCredentials({ organizationId: 'org-1' } as any, { fromNumber: '+12895550100' } as any)).rejects.toMatchObject({ message: NUMBER_TAKEN });
    expect(resolveMessagingProfile).not.toHaveBeenCalled();
    expect(applyMessagingProfile).not.toHaveBeenCalled();
    expect(saveCreds).not.toHaveBeenCalled();
  });
});
