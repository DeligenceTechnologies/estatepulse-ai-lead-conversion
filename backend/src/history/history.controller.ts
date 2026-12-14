import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import type { AuthContext } from '@/auth/auth.types';
import { CurrentAuth } from '@/auth/decorators/current-auth.decorator';
import { CallFiltersQuery, ConversationsQuery, LeadMessagesQuery } from './dto/history.query';
import { HistoryService } from './history.service';

/**
 * Open to every signed-in user; the service limits what each one sees. The two lists answer a bare
 * array as they always have, or one page ({ data, meta }, plus the call figures) when `page` is given.
 */
@Controller('v1')
export class HistoryController {
  constructor(private readonly history: HistoryService) {}

  @Get('calls')
  listCalls(@CurrentAuth() auth: AuthContext, @Query() query: CallFiltersQuery) {
    return query.page ? this.history.pageCalls(auth, query) : this.history.listCalls(auth, query);
  }

  @Get('calls/:id')
  getCall(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.history.getCall(auth, id);
  }

  @Get('conversations')
  listConversations(@CurrentAuth() auth: AuthContext, @Query() query: ConversationsQuery) {
    if (query.page) return this.history.pageConversations(auth, query);
    return this.history.listConversations(auth, query.limit, query.leadId, 'visible', { q: query.q?.trim() || undefined });
  }

  @Get('conversations/:id/messages')
  listMessages(@CurrentAuth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.history.listMessages(auth, id);
  }

  @Get('messages')
  listLeadMessages(@CurrentAuth() auth: AuthContext, @Query() query: LeadMessagesQuery) {
    return this.history.listMessages(auth, query.leadId);
  }
}
