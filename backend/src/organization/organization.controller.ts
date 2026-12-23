import { Controller, Get, Body, Patch, Param, Delete, ParseUUIDPipe, NotFoundException } from '@nestjs/common';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { OrganizationService } from './organization.service';
import { UpdateOrganizationDto } from './dto/update-organization.dto';
import { DeleteOrganizationDto } from './dto/delete-organization.dto';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

@Controller('organization')
export class OrganizationController {
  constructor(private readonly organizationService: OrganizationService) {}

  @Get(':id')
  @RequirePermissions(PERMISSIONS.ORGANIZATION_VIEW)
  findOne(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.organizationService.findOne(this.ownOrgId(auth, id));
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.ORGANIZATION_EDIT)
  update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() updateOrganizationDto: UpdateOrganizationDto,
  ) {
    return this.organizationService.update(this.ownOrgId(auth, id), updateOrganizationDto);
  }

  /** Deletes the whole organization (every lead, call and member): organization.delete, with their password. */
  @Delete(':id')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.ORGANIZATION_DELETE)
  remove(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteOrganizationDto) {
    return this.organizationService.remove(this.ownOrgId(auth, id), auth.userId, dto.password);
  }

  /** Another org's id gets a 404, so callers can't tell whether it exists. */
  private ownOrgId(auth: AuthContext, id: string): string {
    if (id !== auth.organizationId) throw new NotFoundException('Organization not found');
    return id;
  }
}
