import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { TENANT_PRISMA, type GuardedPrisma } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { paginate } from '@/common/pagination/paginate';
import type { ListQuery } from '@/common/pagination/pagination.types';
import type { AuthContext } from '@/auth/auth.types';
import { CreateRoleDto } from './dto/create-role.dto';
import { UpdateRoleDto } from './dto/update-role.dto';
import { DEFAULT_ROLES, PERMISSION_GROUPS, withBasePermissions } from './permissions';
import { assertCanEditRole, assertCanGrant, type Actor } from './privilege';

const WITH_USER_COUNT = { _count: { select: { users: true } } } as const;

/** Lead assignment finds the Agent role by its name (AGENT_ROLE_WHERE), so that name is fixed. */
const isAgentName = (name: string) => name.trim().toLowerCase() === DEFAULT_ROLES.AGENT.name.toLowerCase();

/** Roles of the caller's organization; the tenancy guard scopes every query. */
@Injectable()
export class RoleService {
  constructor(@Inject(TENANT_PRISMA) private readonly prisma: GuardedPrisma) {}

  listPermissions() {
    return PERMISSION_GROUPS;
  }

  /** `search` matches name and description. */
  findAll(query: ListQuery) {
    return paginate(query, {
      where: {} as Prisma.RoleWhereInput,
      searchFields: ['name', 'description'],
      filters: {
        isSystem: { type: 'boolean' },
        createdAt: { type: 'dateRange' },
      },
      sortableFields: ['name', 'createdAt'] as const,
      defaultSort: [{ isSystem: 'desc' }, { name: 'asc' }],
      findMany: (args) => this.prisma.role.findMany({ ...args, include: WITH_USER_COUNT }),
      count: (args) => this.prisma.role.count(args),
    });
  }

  async findOne(id: string) {
    const role = await this.prisma.role.findUnique({ where: { id }, include: WITH_USER_COUNT });
    if (!role) throw new NotFoundException('Role not found');
    return role;
  }

  async create(dto: CreateRoleDto, auth: AuthContext) {
    const permissions = withBasePermissions(dto.permissions);
    assertCanGrant(await this.actor(auth), [{ isSystem: false, permissions }]);
    await this.assertNameFree(dto.name);
    try {
      return await this.prisma.role.create({
        data: { ...dto, permissions, orgId: auth.organizationId, isSystem: false },
        include: WITH_USER_COUNT,
      });
    } catch (error) {
      rethrowRoleError(error);
    }
  }

  async update(id: string, dto: UpdateRoleDto, auth: AuthContext) {
    const role = await this.findEditable(id);
    const actor = await this.actor(auth);
    assertCanEditRole(actor, role);
    const permissions = dto.permissions ? withBasePermissions(dto.permissions) : undefined;
    if (permissions) assertCanGrant(actor, [{ isSystem: false, permissions }]);
    if (dto.name !== undefined && dto.name !== role.name) {
      if (isAgentName(role.name) && !isAgentName(dto.name)) {
        throw new ForbiddenException('The Agent role keeps its name: lead assignment finds agents by it. You can still change its permissions.');
      }
      await this.assertNameFree(dto.name, id);
    }
    try {
      return await this.prisma.role.update({ where: { id }, data: { ...dto, ...(permissions ? { permissions } : {}) }, include: WITH_USER_COUNT });
    } catch (error) {
      rethrowRoleError(error);
    }
  }

  async remove(id: string, auth: AuthContext) {
    const role = await this.findEditable(id);
    assertCanEditRole(await this.actor(auth), role);
    if (isAgentName(role.name)) {
      throw new ForbiddenException('The Agent role cannot be deleted: lead assignment needs it.');
    }
    if (role._count.users > 0) {
      throw new ConflictException(
        `This role is assigned to ${role._count.users} user(s). Remove it from them first.`,
      );
    }
    try {
      return await this.prisma.role.delete({ where: { id } });
    } catch (error) {
      rethrowRoleError(error);
    }
  }

  /** Role names are unique per organization whatever their case ("Agent" and "agent" would both look like the Agent role). */
  private async assertNameFree(name: string, exceptId?: string) {
    const taken = await this.prisma.role.findFirst({
      where: { name: { equals: name.trim(), mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (taken) throw new ConflictException('A role with this name already exists');
  }

  /** The caller's permissions, and whether they hold the Owner role. */
  private async actor(auth: AuthContext): Promise<Actor> {
    const owner = await this.prisma.role.count({ where: { id: { in: auth.roleIds }, isSystem: true } });
    return { permissions: auth.permissions, isOwner: owner > 0 };
  }

  private async findEditable(id: string) {
    const role = await this.findOne(id);
    if (role.isSystem) {
      throw new ForbiddenException('The Owner role cannot be modified or deleted');
    }
    return role;
  }
}

function rethrowRoleError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === 'P2002') throw new ConflictException('A role with this name already exists');
    // FK violation: users were assigned between the count and the delete.
    if (error.code === 'P2003') throw new ConflictException('This role is still assigned to users');
  }
  rethrowPrismaError(error, 'Role');
}
