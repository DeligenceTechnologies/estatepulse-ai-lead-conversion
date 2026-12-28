import { randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { SequenceStatus } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '@/common/prisma/prisma.service';
import { FollowupService } from './followup.service';

/**
 * One name, one sequence, against the real database (backend/.env): a second sequence cannot take a
 * name another one has (letter case and outer spaces aside), by creating or by renaming; a sequence
 * keeps its own name; a deleted (archived) sequence frees its name. Drafts only, so nothing is sent.
 * The office is removed at the end.
 * Run: npx vitest run -c vitest.integration.config.ts src/followup/sequence-name.int.ts
 */

const prisma = new PrismaService({ get: () => undefined } as unknown as ConfigService);
const svc = new FollowupService(prisma, {} as never, {} as never);
let orgId: string;
const draft = (name: string) => svc.createSequence(orgId, { name, status: SequenceStatus.inactive, steps: [] });
const TAKEN = /You already have a sequence named “Cold nurture”\. Give this one a different name\./;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `sequence-name-int ${randomUUID().slice(0, 8)}` } })).id;
});

afterAll(async () => {
  await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
  await prisma.$disconnect();
});

describe('sequence names are unique in an office', () => {
  it('a second sequence cannot be created with a name already used', async () => {
    await draft('Cold nurture');
    await expect(draft('Cold nurture')).rejects.toThrow(TAKEN);
    await expect(draft('  cold NURTURE ')).rejects.toThrow(TAKEN);
    expect(await prisma.sequence.count({ where: { orgId } })).toBe(1);
  });

  it('a rename to a used name is refused; its own name, or another case of it, is fine', async () => {
    const other = await draft('Warm check-in');
    await expect(svc.updateSequence(orgId, other.id, { name: 'COLD nurture' })).rejects.toThrow(TAKEN);
    await svc.updateSequence(orgId, other.id, { name: 'Warm check-in', closeOutHours: 72 });
    await svc.updateSequence(orgId, other.id, { name: 'Warm Check-In' });
    expect((await prisma.sequence.findUniqueOrThrow({ where: { id: other.id } })).name).toBe('Warm Check-In');
  });

  it('a deleted sequence frees its name', async () => {
    const cold = await prisma.sequence.findFirstOrThrow({ where: { orgId, name: 'Cold nurture' } });
    await prisma.sequence.update({ where: { id: cold.id }, data: { status: SequenceStatus.archived } });
    await expect(draft('Cold nurture')).resolves.toMatchObject({ name: 'Cold nurture' });
  });
});
