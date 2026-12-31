import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AuditService } from '@/audit/audit.service';
import { PrismaService } from '@/common/prisma/prisma.service';
import type { UpdateUserDto } from './dto/update-user.dto';
import { UserService } from './user.service';

/**
 * Team Members search (name, email, phone) and the audit record of who changed whose access:
 * against the real database (backend/.env). Its own two offices, removed at the end; fictional numbers.
 * Run: npx vitest run -c vitest.integration.config.ts src/user/member-search-audit.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const fake = () => new Proxy({}, { get: () => vi.fn(async () => ({})) }) as any;
const users = new UserService(prisma, fake(), fake(), fake(), new AuditService(prisma), { get: () => undefined } as any, fake());

let orgId: string;
let otherOrgId: string;
let ownerId: string;
let ownerRoleId: string;
let agentRoleId: string;
let managerRoleId: string;
const tag = randomUUID().slice(0, 6);

const as = (userId: string, roleIds: string[], permissions: string[] = []) =>
  ({ organizationId: orgId, userId, sessionId: randomUUID(), roleIds, permissions }) as any;
const owner = () => as(ownerId, [ownerRoleId]);
const person = (firstName: string, lastName: string, extra: Record<string, unknown> = {}, org = orgId, roleId: string | null = agentRoleId) =>
  prisma.user.create({
    data: {
      orgId: org,
      firstName,
      lastName,
      email: `${firstName}.${lastName}.${tag}.${randomUUID().slice(0, 4)}@example.test`.toLowerCase(),
      password: 'not-a-real-hash',
      serviceAreas: ['78704'],
      ...(roleId && org === orgId ? { roles: { create: { roleId } } } : {}),
      ...extra,
    } as any,
  });
/** First names the search finds, in A-Z order. */
const find = async (search: string, extra: Record<string, string> = {}) =>
  (await users.findAll({ search, limit: '100', ...extra } as any, owner())).data.map((u: any) => u.firstName).sort();
const edit = (id: string, dto: Record<string, unknown>, actor = owner()) => users.update(id, orgId, dto as UpdateUserDto, actor);
const audits = (id: string, action: string) =>
  prisma.auditLog.findMany({ where: { orgId, entityId: id, action }, orderBy: { createdAt: 'asc' }, select: { actorId: true, payload: true } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `member-search-int ${tag}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `member-search-int other ${tag}` } })).id;
  ownerRoleId = (await prisma.role.create({ data: { orgId, name: 'Owner', isSystem: true } })).id;
  agentRoleId = (await prisma.role.create({ data: { orgId, name: 'Agent', permissions: ['lead.view'] } })).id;
  managerRoleId = (await prisma.role.create({ data: { orgId, name: 'Manager', permissions: ['lead.view', 'user.view'] } })).id;
  ownerId = (await person('Olivia', 'Owner', {}, orgId, ownerRoleId)).id;
  await person('Ram', 'Singh', { phone: '+15125550100' });
  await person('Ramesh', 'Kumar', { phone: '+919876543210' });
  await person('Sita', 'Singh', { phone: null });
  // A phone saved before numbers were normalised, kept as it was typed.
  await person('Legacy', 'Format', { phone: '512-555-0177' });
  await person('Bond', 'Agent', { email: `agent007.${tag}@example.test` });
  // Same name and number in another office: never this office's to find.
  await person('Ram', 'Singh', { phone: '+15125550100' }, otherOrgId);
});

afterAll(async () => {
  for (const id of [orgId, otherOrgId]) {
    if (!id) continue;
    await prisma.userRole.deleteMany({ where: { user: { orgId: id } } }).catch(() => undefined);
    await prisma.organization.delete({ where: { id } }).catch(() => undefined);
  }
  await prisma.$disconnect();
});

describe('searching the team', () => {
  it('by phone, however the number is typed', async () => {
    for (const typed of ['+15125550100', '+1 512-555-0100', '(512) 555-0100', '512 555 0100', '512.555.0100', '5125550100', '555-0100']) {
      expect(await find(typed), typed).toEqual(['Ram']);
    }
    // A national number with its leading zero, stored with the country code.
    expect(await find('098765 43210')).toEqual(['Ramesh']);
    expect(await find('98765')).toEqual(['Ramesh']);
  });

  it('finds an old phone that was saved as typed', async () => {
    expect(await find('512-555-0177')).toEqual(['Legacy']);
  });

  it('by part of a phone, finding everyone who shares it', async () => {
    expect(await find('512')).toEqual(['Legacy', 'Ram']);
    expect(await find('0000000')).toEqual([]);
  });

  it('by full name, in either order, whatever the case', async () => {
    expect(await find('Ram Singh')).toEqual(['Ram']);
    expect(await find('singh ram')).toEqual(['Ram']);
    expect(await find('  SITA   singh ')).toEqual(['Sita']);
    expect(await find('singh')).toEqual(['Ram', 'Sita']);
    expect(await find('ram')).toEqual(['Ram', 'Ramesh']);
    expect(await find('Ram Kumar')).toEqual(['Ramesh']);
    expect(await find('Ram Nobody')).toEqual([]);
  });

  it('by email, digits in an email included', async () => {
    expect(await find(`agent007.${tag}`)).toEqual(['Bond']);
    expect(await find('007')).toEqual(['Bond']);
    expect(await find('@example.test')).toHaveLength(6);
  });

  it('together with the filters, and with nothing typed', async () => {
    expect(await find('singh', { roleId: agentRoleId })).toEqual(['Ram', 'Sita']);
    expect(await find('singh', { roleId: ownerRoleId })).toEqual([]);
    expect(await find('singh', { status: 'inactive' })).toEqual([]);
    expect(await find('')).toHaveLength(6);
    expect(await find('   ')).toHaveLength(6);
  });

  it('takes characters that mean something to a database as plain text', async () => {
    for (const odd of ["%", '_', "' OR 1=1 --", '\\', '(((', '+']) expect(await find(odd), odd).toEqual([]);
    // An underscore is an underscore, not "any one character".
    const underscored = await person('Under', 'Score', { email: `under_score.${tag}@example.test` });
    expect(await find('under_score')).toEqual(['Under']);
    expect(await find('under_scoreX')).toEqual([]);
    expect(await find('Unde_')).toEqual([]);
    await prisma.userRole.deleteMany({ where: { userId: underscored.id } });
    await prisma.user.delete({ where: { id: underscored.id } });
    // 500 characters: cut, not an error.
    expect(await find('x'.repeat(500))).toEqual([]);
  });

  it('pages a search like any list', async () => {
    const page = await users.findAll({ search: '@example.test', limit: '4', page: '2' } as any, owner());
    expect(page.meta).toMatchObject({ total: 6, page: 2, count: 2, totalPages: 2 });
  });
});

describe('the audit record of a change of access', () => {
  it('records who gave which roles, by name, and that an Owner was made', async () => {
    const member = await person('Promoted', 'Person');

    await edit(member.id, { roleIds: [agentRoleId, managerRoleId] });
    await edit(member.id, { roleIds: [ownerRoleId] });
    await edit(member.id, { roleIds: [agentRoleId] });

    const log = await audits(member.id, 'user.roles_changed');
    expect(log.map((l) => l.actorId)).toEqual([ownerId, ownerId, ownerId]);
    expect(log[0].payload).toMatchObject({ from: ['Agent'], added: ['Manager'], removed: [], ownerGiven: false, ownerRemoved: false });
    expect((log[0].payload as any).to.sort()).toEqual(['Agent', 'Manager']);
    expect(log[1].payload).toMatchObject({ to: ['Owner'], added: ['Owner'], ownerGiven: true, ownerRemoved: false });
    expect(log[2].payload).toMatchObject({ from: ['Owner'], to: ['Agent'], added: ['Agent'], removed: ['Owner'], ownerGiven: false, ownerRemoved: true });
  });

  it('records nothing when the roles sent are the ones they have, or the edit is about something else', async () => {
    const member = await person('Same', 'Roles');
    await edit(member.id, { roleIds: [agentRoleId] });
    await edit(member.id, { firstName: 'Renamed', maxActiveLeads: 5 });
    expect(await audits(member.id, 'user.roles_changed')).toEqual([]);
    expect(await audits(member.id, 'user.permissions_changed')).toEqual([]);
  });

  it('records nothing for a change that was refused', async () => {
    const member = await person('Refused', 'Change');
    const manager = await person('Mgr', 'Person', {}, orgId, managerRoleId);
    await expect(edit(member.id, { roleIds: [ownerRoleId] }, as(manager.id, [managerRoleId], ['lead.view', 'user.view', 'user.edit']))).rejects.toThrow(
      'Only an Owner can give someone the Owner role',
    );
    expect(await audits(member.id, 'user.roles_changed')).toEqual([]);
    expect((await prisma.userRole.findMany({ where: { userId: member.id } })).map((r) => r.roleId)).toEqual([agentRoleId]);
  });

  it('records permissions given to one member alone, and taken away', async () => {
    const member = await person('Extra', 'Access');
    await edit(member.id, { extraPermissions: ['followup.view'] });
    await edit(member.id, { extraPermissions: ['followup.view'] });
    await edit(member.id, { extraPermissions: [] });
    const log = await audits(member.id, 'user.permissions_changed');
    expect(log.map((l) => l.payload)).toEqual([
      { added: ['followup.view'], removed: [] },
      { added: [], removed: ['followup.view'] },
    ]);
  });
});
