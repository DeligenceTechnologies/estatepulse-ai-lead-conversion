import { Injectable } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "@/common/prisma/prisma.service";
import { PLATFORM_ADMIN_PERMISSION } from "./platform-admin";

const PER_GROUP = 5;
export const SEARCH_MIN = 2;
export const SEARCH_MAX = 100;

const contains = (value: string) => ({
  contains: value,
  mode: "insensitive" as const,
});

/**
 * The admin console's search box: customer organizations and their members. RealtyVA Staff is
 * left out. Every word typed must match (a name or an email), so "sarah harbor" finds Sarah at
 * Harbor Point. Leads are never searched: the console does not show customers' leads.
 */
@Injectable()
export class AdminSearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(raw: string) {
    const q = raw.trim().replace(/\s+/g, " ");
    if (q.length < SEARCH_MIN)
      return { query: q, organizations: [], users: [] };

    const words = q.split(" ").slice(0, 5);
    const staff = await this.staffOrgIds();
    const notStaff = staff.length ? { notIn: staff } : undefined;

    const orgWhere: Prisma.OrganizationWhereInput = {
      id: notStaff,
      AND: words.map((w) => ({
        OR: [
          { name: contains(w) },
          { users: { some: { email: contains(w) } } },
        ],
      })),
    };
    const userWhere: Prisma.UserWhereInput = {
      orgId: notStaff,
      AND: words.map((w) => ({
        OR: [
          { firstName: contains(w) },
          { lastName: contains(w) },
          { email: contains(w) },
          { organization: { name: contains(w) } },
        ],
      })),
    };

    const [organizations, users] = await Promise.all([
      this.prisma.organization.findMany({
        where: orgWhere,
        take: PER_GROUP,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          status: true,
          createdAt: true,
          _count: { select: { users: true } },
          users: {
            where: { roles: { some: { role: { isSystem: true } } } },
            orderBy: { createdAt: "asc" },
            take: 1,
            select: { firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.prisma.user.findMany({
        where: userWhere,
        take: PER_GROUP,
        orderBy: [
          { lastLoginAt: { sort: "desc", nulls: "last" } },
          { createdAt: "desc" },
        ],
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          status: true,
          createdAt: true,
          lastLoginAt: true,
          emailVerifiedAt: true,
          organization: { select: { id: true, name: true } },
          roles: {
            select: { role: { select: { name: true } } },
            orderBy: { createdAt: "asc" },
          },
        },
      }),
    ]);

    return {
      query: q,
      organizations: organizations.map((o) => {
        const owner = o.users[0];
        return {
          id: o.id,
          name: o.name,
          status: o.status,
          createdAt: o.createdAt.toISOString(),
          members: o._count.users,
          ownerName: owner
            ? `${owner.firstName} ${owner.lastName}`.trim()
            : null,
          ownerEmail: owner?.email ?? null,
        };
      }),
      users: users.map((u) => ({
        id: u.id,
        name: `${u.firstName} ${u.lastName}`.trim(),
        email: u.email,
        status: u.status,
        createdAt: u.createdAt.toISOString(),
        lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
        emailVerified: !!u.emailVerifiedAt,
        organizationId: u.organization.id,
        organizationName: u.organization.name,
        roles: u.roles.map((r) => r.role.name),
      })),
    };
  }

  private async staffOrgIds(): Promise<string[]> {
    const roles = await this.prisma.role.findMany({
      where: { permissions: { has: PLATFORM_ADMIN_PERMISSION } },
      select: { orgId: true },
    });
    return [...new Set(roles.map((r) => r.orgId))];
  }
}
