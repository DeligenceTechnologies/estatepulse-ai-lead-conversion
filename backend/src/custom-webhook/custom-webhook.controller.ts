import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import type { ZodType } from 'zod';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { CUSTOM_WEBHOOK_ROUTE } from './constants';
import { CustomWebhookService, type Identity } from './custom-webhook.service';
import { createSchema, saveMappingSchema, testSchema, updateSchema } from './schemas';
import { AllowWithoutAccess } from '@/trial/allow-without-access.decorator';

/**
 * Custom webhooks: /api/v1/custom-webhooks. Reading needs integration.read;
 * creating, mapping, switching on and deleting need integration.update. The
 * organization always comes from the session, never from the request.
 */
@Controller(CUSTOM_WEBHOOK_ROUTE)
export class CustomWebhookController {
  constructor(private readonly service: CustomWebhookService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  list(@CurrentAuth() auth: AuthContext) {
    return this.service.list(auth.organizationId);
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  create(@CurrentAuth() auth: AuthContext, @Body() body: unknown) {
    return this.service.create(who(auth), parse(createSchema, body, 'Invalid webhook'));
  }

  @Get(':id')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  get(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(auth.organizationId, id);
  }

  @Patch(':id')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  update(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.update(who(auth), id, parse(updateSchema, body, 'Invalid webhook settings'));
  }

  @Delete(':id')
  @AllowWithoutAccess()
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.INTEGRATION_DISCONNECT)
  async remove(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.service.remove(who(auth), id);
  }

  @Get(':id/sample')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  sample(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.sample(auth.organizationId, id);
  }

  @Get(':id/deliveries')
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  deliveries(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.deliveries(auth.organizationId, id);
  }

  @Put(':id/mapping')
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  saveMapping(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.saveMapping(who(auth), id, parse(saveMappingSchema, body, 'Invalid mapping'));
  }

  /** A dry run; writes nothing, so reading is enough. */
  @Post(':id/test')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATION_VIEW)
  test(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.service.test(auth.organizationId, id, parse(testSchema, body ?? {}, 'Invalid mapping'));
  }

  @Post(':id/activate')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  activate(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.activate(who(auth), id);
  }

  @Post(':id/pause')
  @AllowWithoutAccess()
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  pause(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.pause(who(auth), id);
  }

  @Post(':id/resume')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  resume(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.resume(who(auth), id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @RequirePermissions(PERMISSIONS.INTEGRATION_CONNECT)
  retry(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.retry(who(auth), id);
  }
}

const who = (auth: AuthContext): Identity => ({ organizationId: auth.organizationId, userId: auth.userId });

/** Validates a body against its schema, answering 400 with the field errors the UI points at. */
function parse<T>(schema: ZodType<T>, body: unknown, message: string): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  throw new AppError(
    'VALIDATION_ERROR',
    message,
    result.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
  );
}
