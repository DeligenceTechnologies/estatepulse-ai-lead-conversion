import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Put } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { RequirePermissions } from '@/role/decorators/require-permissions.decorator';
import { PERMISSIONS } from '@/role/permissions';
import { AssistantService } from './assistant.service';
import { KnowledgeDto } from './dto/telnyx.dto';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeSuggestionsService } from './knowledge-suggestions.service';
import { ASSISTANT_NOT_UPDATED } from './portal.controller';

/**
 * The business facts the AI answers a lead's questions from, on calls and in
 * texts. The organization comes from the caller's credential; it is never read
 * from the body.
 */
@Controller('knowledge')
export class KnowledgeController {
  constructor(
    private readonly knowledge: KnowledgeService,
    private readonly assistants: AssistantService,
    private readonly suggestions: KnowledgeSuggestionsService,
  ) {}

  /** Facts team members suggested through Ask RealtyVA, waiting for an owner. */
  @Get('suggestions')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  pending(@CurrentAuth() auth: AuthContext) {
    return this.suggestions.pending(auth.organizationId);
  }

  /** Adds the suggested fact to the list (or updates the one with its title) and writes it into the AI's prompt. */
  @Post('suggestions/:id/approve')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  approve(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.suggestions.approve(auth, id);
  }

  @Post('suggestions/:id/decline')
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  @HttpCode(HttpStatus.NO_CONTENT)
  async decline(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    await this.suggestions.decline(auth, id);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_VIEW)
  status(@CurrentAuth() auth: AuthContext) {
    return this.knowledge.status(auth.organizationId);
  }

  /**
   * Saves the facts, then writes them into the assistant's prompt. A provider
   * that cannot be reached is a warning, not a failure: the save stands, and
   * `ensureCallSetup` writes the section before the next call.
   */
  @Put()
  @RequirePermissions(PERMISSIONS.CALL_ASSISTANT_EDIT)
  async save(@CurrentAuth() auth: AuthContext, @Body() body: KnowledgeDto) {
    const orgId = auth.organizationId;
    const status = await this.knowledge.set(orgId, body.entries);
    let warning: string | null = null;
    // syncKnowledge logs the failure itself, with timings; here it only decides
    // what the owner is told.
    await this.assistants.syncKnowledge(orgId).catch(() => {
      warning = ASSISTANT_NOT_UPDATED;
    });
    return { ...status, warning };
  }
}
