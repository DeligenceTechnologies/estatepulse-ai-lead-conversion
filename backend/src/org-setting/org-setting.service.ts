import { BadRequestException, ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { toWorkingHoursJson } from '@/common/utils/working-hours';
import { LEAD_TAKER_ROLE_WHERE } from '@/lead/lead-scope';
import { DEFAULT_CALL_LIMIT } from '@/telnyx/calls/call.types';
import { contactCountry } from '@/telnyx/destinations';
import { UpdateOrgSettingDto } from './dto/update-org-setting.dto';

const PUBLIC_FIELDS = {
  id: true,
  timezone: true,
  workingHours: true,
  reservedCallSlots: true,
  contactCountries: true,
  dailySummaryEnabled: true,
  dailySummaryTime: true,
  updatedAt: true,
} as const;

@Injectable()
export class OrgSettingService {
  constructor(private readonly prisma: PrismaService) {}

  async find(orgId: string) {
    const existing = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: PUBLIC_FIELDS });
    if (existing) return existing;
    try {
      return await this.prisma.organizationSetting.create({ data: { orgId }, select: PUBLIC_FIELDS });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return this.prisma.organizationSetting.findUniqueOrThrow({ where: { orgId }, select: PUBLIC_FIELDS });
      }
      rethrowPrismaError(error, 'Organization settings');
    }
  }

  async update(orgId: string, { workingHours, contactCountries, ...dto }: UpdateOrgSettingDto) {
    if (dto.reservedCallSlots !== undefined) {
      const limit = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { maxConcurrentCalls: true } });
      const max = limit?.maxConcurrentCalls ?? DEFAULT_CALL_LIMIT;
      if (dto.reservedCallSlots >= max) {
        throw new BadRequestException(`Keep fewer slots free than your concurrent call limit (${max}), so batches can still call.`);
      }
    }
    let countries: string[] | undefined;
    if (contactCountries) {
      const unknown = contactCountries.filter((c) => !contactCountry(c));
      if (unknown.length) throw new BadRequestException(`Not a country the AI can contact: ${unknown.join(', ')}.`);
      countries = [...new Set(contactCountries.map((c) => contactCountry(c)!))];
    }
    const data = {
      ...dto,
      ...(workingHours ? { workingHours: toWorkingHoursJson(workingHours) } : {}),
      ...(countries ? { contactCountries: countries } : {}),
    };
    try {
      return await this.prisma.organizationSetting.upsert({
        where: { orgId },
        create: { orgId, ...data },
        update: data,
        select: PUBLIC_FIELDS,
      });
    } catch (error) {
      rethrowPrismaError(error, 'Organization settings');
    }
  }

  /**
   * An owner takes leads by also holding a role other than Owner (LEAD_TAKER_ROLE_WHERE): the Agent
   * role when there is one, else the first such role. Turning it off takes every such role from them.
   */
  async setLeadAssignment(orgId: string, userId: string, assignToMe: boolean) {
    const [owner, takerRoles] = await Promise.all([
      this.prisma.user.findFirst({
        where: { id: userId, orgId, roles: { some: { role: { isSystem: true } } } },
        select: { id: true },
      }),
      this.prisma.role.findMany({ where: { orgId, ...LEAD_TAKER_ROLE_WHERE }, select: { id: true, name: true }, orderBy: { createdAt: 'asc' } }),
    ]);
    if (!owner) {
      throw new ForbiddenException('Only an owner can take leads from this setting');
    }

    if (assignToMe) {
      const role = takerRoles.find((r) => r.name.trim().toLowerCase() === 'agent') ?? takerRoles[0];
      if (!role) {
        throw new ConflictException('There is no team role yet. Add a role under Roles & Permissions, then try again.');
      }
      await this.prisma.userRole.createMany({ data: [{ userId, roleId: role.id }], skipDuplicates: true });
    } else {
      await this.prisma.userRole.deleteMany({ where: { userId, roleId: { in: takerRoles.map((r) => r.id) } } });
    }
    return { assignToMe };
  }
}
