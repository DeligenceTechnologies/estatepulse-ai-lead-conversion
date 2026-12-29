import { Module, forwardRef } from '@nestjs/common';
import { FollowupModule } from '@/followup/followup.module';
import { ActivityService } from './activity.service';
import { AssistantService } from './assistant.service';
import { VoiceCatalogService } from './voices/voice-catalog.service';
import { CallCapacityService } from './calls/call-capacity.service';
import { CallSlots } from './calls/call-slots';
import { CallQueue } from './calls/call.queue';
import { CallWorker } from './calls/call.worker';
import { EngineService } from './engine.service';
import { InboundSmsService } from './inbound-sms.service';
import { OptOutService } from './opt-out.service';
import { BusinessDetailsService } from './sms/business-details.service';
import { LeadInsightsService } from './lead-insights.service';
import { KnowledgeController } from './knowledge.controller';
import { KnowledgeSourcesController } from './knowledge-sources.controller';
import { KnowledgeSourcesService } from './knowledge-sources.service';
import { KnowledgeService } from './knowledge.service';
import { KnowledgeSuggestionsService } from './knowledge-suggestions.service';
import { ChatOutcomeService } from './chat-outcome.service';
import { LeadMemoryService } from './lead-memory.service';
import { LeadScoringService } from './lead-scoring.service';
import { LeadWatcherService } from './lead-watcher.service';
import { NumbersService } from './numbers.service';
import { AssistantController, LeadScoringController, PortalLeadsController, QualificationQuestionsController, StrategyController } from './portal.controller';
import { QualificationQuestionsService } from './qualification-questions.service';
import { SmsService } from './sms.service';
import { ChatTakeoverService } from './sms/chat-takeover.service';
import { SmsConversationController } from './sms/sms-conversation.controller';
import { SmsConversationService } from './sms/sms-conversation.service';
import { SmsIntentService } from './sms/sms-intent.service';
import { StrategyStoreService } from './strategy-store.service';
import { MessagingWebhookService } from './messaging-webhook.service';
import { TelnyxCredentialsService } from './telnyx-credentials.service';
import { TelnyxWebhookController } from './telnyx-webhook.controller';
import { WebhookInboxService } from './webhook-inbox.service';
import { TelnyxController } from './telnyx.controller';
import { VoiceService } from './voice.service';
import { TransferLegs } from './transfer-legs';
import { AssistantToolAuth } from './tools/assistant-tool-auth.service';
import { CallOutcomeToolController, CallToolsSettingsController } from './tools/call-tools.controller';
import { CallToolsService } from './tools/call-tools.service';
import { CallbackService } from './tools/callback.service';
import { MeetingToolService } from './tools/meeting-tool.service';
import { OutcomeService } from './tools/outcome.service';
import { TextBackService } from './tools/text-back.service';
import { OutreachControlController } from './outreach-control.controller';
import { OutreachControlService } from './outreach-control.service';
import { TextBackWorker } from './tools/text-back.worker';
import { VoicemailController } from './voicemail/voicemail.controller';
import { VoicemailService } from './voicemail/voicemail.service';

@Module({
  imports: [forwardRef(() => FollowupModule)],
  controllers: [
    TelnyxController,
    AssistantController,
    StrategyController,
    LeadScoringController,
    QualificationQuestionsController,
    PortalLeadsController,
    OutreachControlController,
    TelnyxWebhookController,
    SmsConversationController,
    VoicemailController,
    KnowledgeController,
    KnowledgeSourcesController,
    CallOutcomeToolController,
    CallToolsSettingsController,
  ],
  providers: [
    WebhookInboxService,
    OutreachControlService,
    VoiceCatalogService,
    MessagingWebhookService,
    TelnyxCredentialsService,
    ActivityService,
    AssistantService,
    CallCapacityService,
    CallQueue,
    CallSlots,
    CallWorker,
    EngineService,
    InboundSmsService,
    OptOutService,
    BusinessDetailsService,
    LeadInsightsService,
    LeadMemoryService,
    ChatOutcomeService,
    LeadScoringService,
    LeadWatcherService,
    NumbersService,
    QualificationQuestionsService,
    SmsService,
    SmsConversationService,
    ChatTakeoverService,
    SmsIntentService,
    StrategyStoreService,
    VoiceService,
    VoicemailService,
    KnowledgeService,
    KnowledgeSuggestionsService,
    KnowledgeSourcesService,
    AssistantToolAuth,
    CallToolsService,
    CallbackService,
    MeetingToolService,
    OutcomeService,
    TextBackService,
    TextBackWorker,
    TransferLegs,
  ],
  exports: [
    OutreachControlService,
    CallQueue,
    OptOutService,
    CallSlots,
    EngineService,
    TelnyxCredentialsService,
    SmsService,
    ActivityService,
    StrategyStoreService,
    AssistantService,
    AssistantToolAuth,
    SmsConversationService,
    ChatTakeoverService,
    VoiceService,
    CallToolsService,
    TransferLegs,
    KnowledgeService,
    KnowledgeSuggestionsService,
  ],
})
export class TelnyxModule {}
