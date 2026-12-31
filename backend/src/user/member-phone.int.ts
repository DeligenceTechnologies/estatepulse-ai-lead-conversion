import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserService } from './user.service';

/**
 * A member's phone is optional, and live transfers need one: against the real database (backend/.env).
 * Only edits are made (no welcome email, nothing is dialed). Fictional numbers. The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/user/member-phone.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const users = new UserService(prisma, fake(), fake(), fake(), new AuditService(prisma), { get: () => undefined } as any, fake());

let orgId: string;
let ownerId: string;
let ownerRoleId: string;
let memberId: string;
const owner = () => ({ organizationId: orgId, userId: ownerId, sessionId: randomUUID(), roleIds: [ownerRoleId], permissions: [] }) as any;
const edit = (dto: Record<string, unknown>) => users.update(memberId, orgId, dto as UpdateUserDto, owner());
const stored = () => prisma.user.findUniqueOrThrow({ where: { id: memberId }, select: { phone: true, acceptsLiveTransfers: true } });
const person = (firstName: string, extra: Record<string, unknown> = {}) =>
  prisma.user.create({ data: { orgId, firstName, lastName: 'Test', email: `member-phone-${randomUUID()}@example.test`, password: 'not-a-real-hash', serviceAreas: ['78704'], ...extra } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `member-phone-int ${randomUUID().slice(0, 8)}` } })).id;
  ownerRoleId = (await prisma.role.create({ data: { orgId, name: 'Owner', isSystem: true } })).id;
  ownerId = (await person('Owner', { roles: { create: { roleId: ownerRoleId } } })).id;
  memberId = (await person('Member')).id;
});

afterAll(async () => {
  await prisma.userRole.deleteMany({ where: { user: { orgId } } }).catch(() => undefined);
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('what the server accepts for a phone', () => {
  const base = { firstName: 'Asha', lastName: 'Rao', email: 'asha@example.test', serviceAreas: ['78704'], roleIds: [randomUUID()] };
  const problems = async (phone: unknown) => (await validate(plainToInstance(CreateUserDto, { ...base, phone }))).map((e) => e.property).filter((p) => p === 'phone');

  it('none, an empty one, or a full number; never a number without its country code', async () => {
    expect(await problems(undefined)).toEqual([]);
    expect(await problems(null)).toEqual([]);
    expect(await problems('  ')).toEqual([]);
    expect(await problems('+1 512-555-0100')).toEqual([]);
    expect(await problems('98765 43210')).toEqual(['phone']);
    expect(plainToInstance(CreateUserDto, { ...base, phone: '' }).phone).toBeNull();
    expect(plainToInstance(UpdateUserDto, { phone: '+1 512-555-0100' }).phone).toBe('+15125550100');
  });
});

describe('working hours', () => {
  const week = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({ dayOfWeek, isAvailable: dayOfWeek === 2, startTime: '10:00', endTime: '15:00' }));
  const hoursOf = async (id: string) => JSON.stringify((await prisma.user.findUniqueOrThrow({ where: { id }, select: { workingHours: true } })).workingHours);

  it('change for a member made in RealtyVA', async () => {
    const before = await hoursOf(memberId);
    await edit({ workingHours: week });
    expect(await hoursOf(memberId)).not.toBe(before);
    expect(await hoursOf(memberId)).toContain('10:00');
  });

  it('never change in RealtyVA for a member who came from a calendar, even by the owner', async () => {
    const synced = (await person('Synced', { source: 'calendly' })).id;
    const before = await hoursOf(synced);
    await expect(users.update(synced, orgId, { workingHours: week } as UpdateUserDto, owner())).rejects.toThrow('come from Calendly and cannot be changed in RealtyVA');
    expect(await hoursOf(synced)).toBe(before);
    // Their other details still save.
    await users.update(synced, orgId, { firstName: 'Still' } as UpdateUserDto, owner());
    expect((await prisma.user.findUniqueOrThrow({ where: { id: synced } })).firstName).toBe('Still');
  });
});

describe('editing a member', () => {
  it('saves other details for a member with no phone', async () => {
    await edit({ firstName: 'Renamed' });
    expect(await stored()).toEqual({ phone: null, acceptsLiveTransfers: false });
  });

  it('refuses live transfers while there is no phone, and changes nothing', async () => {
    await expect(edit({ acceptsLiveTransfers: true })).rejects.toThrow('Add a phone number to take live transfers');
    await expect(edit({ acceptsLiveTransfers: true, phone: null })).rejects.toThrow('Add a phone number to take live transfers');
    expect(await stored()).toEqual({ phone: null, acceptsLiveTransfers: false });
  });

  it('turns live transfers on together with a phone', async () => {
    await edit({ phone: '+1 512-555-0100', acceptsLiveTransfers: true });
    expect(await stored()).toEqual({ phone: '+15125550100', acceptsLiveTransfers: true });
  });

  it('refuses to clear the phone of someone who takes live transfers', async () => {
    await expect(edit({ phone: null })).rejects.toThrow('Add a phone number to take live transfers');
    expect(await stored()).toEqual({ phone: '+15125550100', acceptsLiveTransfers: true });
  });

  it('clears the phone once live transfers are turned off with it', async () => {
    await edit({ phone: null, acceptsLiveTransfers: false });
    expect(await stored()).toEqual({ phone: null, acceptsLiveTransfers: false });
  });

  it('still refuses a number that cannot be dialed, and one another member has', async () => {
    await expect(edit({ phone: '98765 43210' })).rejects.toThrow('Add a phone number with its country code');
    await person('Other', { phone: '+15125550111' });
    await expect(edit({ phone: '+15125550111' })).rejects.toThrow('already used by another member');
    // Two members without a phone are fine.
    await person('NoPhone');
    expect(await stored()).toEqual({ phone: null, acceptsLiveTransfers: false });
  });
});
