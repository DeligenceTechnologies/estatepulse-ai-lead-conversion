import { ConflictException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '@/common/prisma/prisma.service';
import { rethrowPrismaError } from '@/common/prisma/prisma-errors';
import { verifyPassword } from '@/common/utils/password';
import { UpdateOrganizationDto } from './dto/update-organization.dto';

@Injectable()
export class OrganizationService {
  constructor(private readonly prisma: PrismaService) {}

  async findOne(id: string) {
    try {
      return await this.prisma.organization.findUniqueOrThrow({ where: { id } });
    } catch (error) {
      rethrowPrismaError(error, 'Organization');
    }
  }

  async update(id: string, dto: UpdateOrganizationDto) {
    try {
      return await this.prisma.organization.update({ where: { id }, data: dto });
    } catch (error) {
      rethrowPrismaError(error, 'Organization');
    }
  }

  /**
   * Everything in the organization goes with it, so it is its own permission (organization.delete,
   * checked on the route; the Owner role has it, anyone else only when given it) and the caller must
   * type their password again.
   */
  async remove(id: string, userId: string, password: string) {
    const owner = await this.prisma.user.findFirst({
      where: { id: userId, orgId: id },
      select: { password: true },
    });
    if (!owner) throw new ForbiddenException('You can only delete your own organization.');
    if (!(await verifyPassword(password, owner.password))) {
      throw new ForbiddenException('That password is not right. The organization was not deleted.');
    }
    // Deleting the organization would not stop Stripe charging it.
    const subscription = await this.prisma.subscription.findUnique({ where: { orgId: id }, select: { stripeSubscriptionId: true, status: true } });
    if (subscription?.stripeSubscriptionId && !['canceled', 'incomplete_expired'].includes(subscription.status)) {
      throw new ConflictException('Cancel the subscription in Billing before deleting the organization.');
    }
    try {
      return await this.prisma.organization.delete({ where: { id } });
    } catch (error) {
      rethrowPrismaError(error, 'Organization');
    }
  }
}
