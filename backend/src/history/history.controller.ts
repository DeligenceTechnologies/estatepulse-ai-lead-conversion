import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { AppError } from '@/common/errors/app-error';
import { PERMISSIONS, type Permission } from '@/role/permissions';
import { CallFiltersQuery, ConversationsQuery, LeadMessagesQuery } from './dto/history.query';
import { HistoryService } from './history.service';

/**
 * Call History needs call.view and Chat History conversation.view. One lead's calls and texts, for
 * its lead window, need lead.view instead (or the page's own permission). The service limits every
 * answer to the caller's own leads unless they see the whole office (call.view_all,
 * conversation.view_all or lead.view_all). The two lists answer a bare array as they always
 * have, or one page ({ data, meta }, plus the call figures) when `page` is given.
 */
function assertMay(auth: AuthContext, page: Permission, forOneLead: boolean): void {
  if (auth.permissions.includes(page)) return;
  if (forOneLead && auth.permissions.includes(PERMISSIONS.LEAD_VIEW)) return;
  throw new AppError('FORBIDDEN', 'You do not have permission to perform this action.');
}

@Controller('v1')
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  @Get('calls')
  listCalls(@CurrentAuth() auth: AuthContext, @Query() query: CallFiltersQuery) {
    assertMay(auth, PERMISSIONS.CALL_VIEW, Boolean(query.leadId));
    return query.page ? this.history.pageCalls(auth, query) : this.history.listCalls(auth, query);
  }

  @Get('calls/:id')
  getCall(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    assertMay(auth, PERMISSIONS.CALL_VIEW, true);
    return this.history.getCall(auth, id);
  }

  @Get('conversations')
  listConversations(@CurrentAuth() auth: AuthContext, @Query() query: ConversationsQuery) {
    assertMay(auth, PERMISSIONS.CONVERSATION_VIEW, Boolean(query.leadId));
    if (query.page) return this.history.pageConversations(auth, query);
    return this.history.listConversations(auth, query.limit, query.leadId, { q: query.q?.trim() || undefined });
  }

  @Get('conversations/:id/messages')
  listMessages(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    assertMay(auth, PERMISSIONS.CONVERSATION_VIEW, true);
    return this.history.listMessages(auth, id);
  }

  @Get('messages')
  listLeadMessages(@CurrentAuth() auth: AuthContext, @Query() query: LeadMessagesQuery) {
    assertMay(auth, PERMISSIONS.CONVERSATION_VIEW, true);
    return this.history.listMessages(auth, query.leadId);
  }
}
