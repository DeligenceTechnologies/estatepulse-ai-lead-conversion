import { Controller, Get, Post, Body, Patch, Param, Delete, ParseUUIDPipe, Query } from '@nestjs/common';
import { UserService } from './user.service';
import { MemberStatusService } from './member-status.service';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import type { ListQuery } from '@/common/pagination/pagination.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import type { AuthContext } from '@/auth/auth.types';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

@Controller('user')
export class UserController {
  constructor(
    private readonly userService: UserService,
    private readonly memberStatus: MemberStatusService,
  ) {}

  @Post()
  @RequirePermissions(PERMISSIONS.USER_CREATE)
  create(@Body() createUserDto: CreateUserDto, @CurrentAuth() auth: AuthContext) {
    return this.userService.create({ ...createUserDto, orgId: auth.organizationId }, auth);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.USER_VIEW)
  findAll(@Query() query: ListQuery, @CurrentAuth() auth: AuthContext) {
    return this.userService.findAll(query, auth);
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.USER_VIEW)
  findOne(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.userService.findOne(id, auth.organizationId);
  }

  /** What deleting them would leave unassigned; refused as the delete itself would be. */
  @Get(':id/removal')
  @RequirePermissions(PERMISSIONS.USER_DELETE)
  removalImpact(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.userService.removalImpact(id, auth.organizationId, auth);
  }

  /** What deactivating them would leave waiting, and whether a calendar can still book them. */
  @Get(':id/deactivation')
  @RequirePermissions(PERMISSIONS.USER_EDIT)
  deactivationImpact(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.memberStatus.deactivationImpact(id, auth);
  }

  /** Switches the member off: they cannot sign in and get no new leads or transfers; everything of theirs stays. */
  @Post(':id/deactivate')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.USER_EDIT)
  deactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.memberStatus.deactivate(id, auth);
  }

  /** The welcome email again, with a new link, for a member who has not set up their account yet. */
  @Post(':id/invite')
  @RequirePermissions(PERMISSIONS.USER_EDIT)
  resendInvite(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.userService.resendInvite(id, auth.organizationId, auth);
  }

  @Post(':id/reactivate')
  @RequirePermissions(PERMISSIONS.USER_EDIT)
  reactivate(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.memberStatus.reactivate(id, auth);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.USER_EDIT)
  update(@Param('id', ParseUUIDPipe) id: string, @Body() updateUserDto: UpdateUserDto, @CurrentAuth() auth: AuthContext) {
    return this.userService.update(id, auth.organizationId, updateUserDto, auth);
  }

  @Delete(':id')
  @AllowWithoutAccess()
  @RequirePermissions(PERMISSIONS.USER_DELETE)
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() auth: AuthContext) {
    return this.memberStatus.remove(id, auth);
  }
}
