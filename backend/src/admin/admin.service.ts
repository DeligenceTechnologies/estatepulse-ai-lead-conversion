import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthContext } from '@/auth/auth.types';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { hashPassword } from '@/common/utils/password';
import { CreateAdminDto } from './dto/create-admin.dto';
import { PLATFORM_ADMIN_PERMISSION, PLATFORM_ADMIN_ROLE, PLATFORM_ORG_NAME } from './platform-admin';

const ADMIN_FIELDS = {
  id: true,
  email: true,
  firstName: true,
  lastName: true,
  status: true,
  lastLoginAt: true,
  createdAt: true,
} as const satisfies Prisma.UserSelect;

/** Users who hold the Admin role, wherever it is. */
const IS_ADMIN = {
  roles: { some: { role: { permissions: { has: PLATFORM_ADMIN_PERMISSION } } } },
} as const satisfies Prisma.UserWhereInput;

@Injectable()
export class AdminService {
  constructor(private readonly prisma: PrismaService) {}

  /** Who is signed in to the admin console. */
  async me(auth: AuthContext) {
    const user = await this.prisma.user.findFirst({
      where: { id: auth.userId, ...IS_ADMIN },
      select: ADMIN_FIELDS,
    });
    if (!user) throw new NotFoundException('Admin not found');
    return { ...user, role: 'admin' as const };
  }

  listAdmins() {
    return this.prisma.user.findMany({
      where: IS_ADMIN,
      select: ADMIN_FIELDS,
      orderBy: { createdAt: 'asc' },
    });
  }

  /**
   * Adds a RealtyVA staff member. A new account only: an address that already signs in to the app
   * (a customer's) is refused, never turned into an admin.
   */
  async createAdmin(dto: CreateAdminDto) {
    const taken = await this.prisma.user.findUnique({ where: { email: dto.email }, select: { id: true } });
    if (taken) throw new ConflictException('An account with that email already exists.');

    const password = await hashPassword(dto.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const { orgId, roleId } = await this.platformRole(tx);
        return tx.user.create({
          data: {
            orgId,
            email: dto.email,
            firstName: dto.firstName,
            lastName: dto.lastName,
            password,
            // Created by staff, not through sign-up: there is no confirmation email to wait for.
            emailVerifiedAt: new Date(),
            roles: { create: [{ roleId }] },
          },
          select: ADMIN_FIELDS,
        });
      });
    } catch (error) {
      rethrowPrismaError(error, 'User');
    }
  }

  /** The staff organization's Admin role, made with the organization the first time. */
  private async platformRole(tx: Prisma.TransactionClient): Promise<{ orgId: string; roleId: string }> {
    const existing = await tx.role.findFirst({
      where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } },
      select: { id: true, orgId: true },
      orderBy: { createdAt: 'asc' },
    });
    if (existing) return { orgId: existing.orgId, roleId: existing.id };

    const organization = await tx.organization.create({
      data: { name: PLATFORM_ORG_NAME, settings: { create: {} } },
    });
    const role = await tx.role.create({
      data: { ...PLATFORM_ADMIN_ROLE, permissions: [...PLATFORM_ADMIN_ROLE.permissions], orgId: organization.id },
    });
    return { orgId: organization.id, roleId: role.id };
  }
}
