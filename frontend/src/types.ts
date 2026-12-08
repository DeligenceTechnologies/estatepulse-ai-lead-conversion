/** Shared front-end data models: the shapes the views and the demo store use. */

import type { LeadTimezone } from './api/client';

export type LeadTemperature = 'hot' | 'warm' | 'cold';

/** The 9 statuses of leads_status_check, in lifecycle order (lib/leadStatus.ts). */
export type LeadStatus =
  | 'new'
  | 'contacting'
  | 'engaged'
  | 'follow_up'
  | 'interested'
  | 'appointment_requested'
  | 'appointment_booked'
  | 'not_interested'
  | 'unresponsive'
  | 'closed'
  | 'invalid';

/** Why a follow_up lead is parked (leads.follow_up_reason). Only set for follow_up. */
export type FollowUpReason =
  | 'no_answer'
  | 'not_ready'
  | 'callback_requested'
  | 'needs_time'
  | 'other'
  | 'appointment_canceled'
  | 'no_show';

export type LeadSource = 
  | 'website'
  | 'facebook'
  | 'google'
  | 'zillow'
  | 'manual'
  // A form we connected through the provider's own API, as opposed to a
  // webhook URL the customer pasted somewhere we cannot see.
  | 'tally'
  | 'typeform'
  | 'jotform'
  // Imported from a connected Google spreadsheet (provider GOOGLE_SHEETS).
  | 'google sheets'
  // Imported from a connected Google Form (provider GOOGLE_FORMS).
  | 'google forms'
  // Imported from an uploaded CSV / XLSX (provider FILE_UPLOAD).
  | 'file upload'
  // Imported from a connected HubSpot account (provider HUBSPOT).
  | 'hubspot'
  // Imported from a connected BoldTrail account (provider BOLDTRAIL).
  | 'boldtrail'
  | 'webhook';

export type Channel = 'voice' | 'sms' | 'email' | 'web_chat';

export type CallOutcome = 
  | 'ANSWERED'
  | 'NO_ANSWER'
  | 'BUSY'
  | 'VOICEMAIL'
  | 'WRONG_NUMBER'
  | 'CALLBACK_REQUESTED'
  | 'QUALIFIED'
  | 'NOT_INTERESTED'
  | 'APPOINTMENT_BOOKED'
  | 'HUMAN_HANDOFF'
  | 'FAILED';

export interface LeadScoreRuleApplied {
  rule: string;
  points: number;
  description: string;
}

export interface LeadScoreBreakdown {
  score: number; // 0 - 100
  temperature: LeadTemperature;
  rulesApplied: LeadScoreRuleApplied[];
  reasoningSummary: string;
  calculatedAt: string;
}

export interface QualificationData {
  intent: 'buyer' | 'seller' | 'investor' | 'undecided';
  timeline: 'under_30_days' | '1_to_3_months' | '3_to_6_months' | 'over_6_months' | 'undecided';
  budgetMin: number;
  budgetMax: number;
  preferredLocations: string[];
  propertyType: 'single_family' | 'condo' | 'townhouse' | 'multi_family' | 'any';
  bedrooms?: number;
  financingStatus: 'pre_approved' | 'cash_buyer' | 'needs_lender' | 'not_preapproved' | 'unknown';
  preapprovalLender?: string;
  motivation?: string;
  appointmentRequested: boolean;
  handoffRequired: boolean;
  confidence: number; // 0 to 1
  qualificationStatus: 'complete' | 'partial' | 'in_progress' | 'unqualified';
}

export interface Lead {
  id: string;
  organizationId: string;
  assignedAgentId: string;
  /** Live leads only: the assigned agent's name, which the demo store resolves by id instead. */
  assignedAgentName?: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  source: LeadSource;
  sourceId?: string;
  status: LeadStatus;
  followUpReason?: FollowUpReason | null;
  leadType: 'buyer' | 'seller';
  preferredLocation: string;
  budgetMin: number;
  budgetMax: number;
  propertyType: string;
  bedrooms: number;
  timeline: string;
  financingStatus: string;
  preapprovalStatus: boolean;
  score: number;
  temperature: LeadTemperature;
  scoreBreakdown?: LeadScoreBreakdown;
  qualification?: QualificationData;
  lastContactedAt?: string;
  nextFollowupAt?: string;
  consentStatus: 'granted' | 'revoked' | 'pending';
  dncStatus: boolean;
  createdAt: string;
  updatedAt: string;
  notes?: string;
  automationPaused?: boolean;
  /** Live leads only: why the lead is held for a person to look at; nothing automated contacts it until approved. */
  needsReview?: boolean;
  reviewReasons?: string[];
  /** Live leads only: the lead's own time zone as the API worked it out; calls and texts keep to it. */
  timezone?: LeadTimezone;
  /**
   * Answers the prospect gave that no canonical field covers, kept verbatim.
   *
   * Deliberately absent from the pipeline table — that shows only the fields we
   * act on. This is where the rest stays visible so nothing a prospect told us
   * is lost just because we did not have a column for it.
   */
  customFields?: Record<string, string>;
}

export interface Message {
  id: string;
  conversationId: string;
  leadId: string;
  direction: 'inbound' | 'outbound';
  channel: Channel;
  sender: 'ai' | 'lead' | 'agent';
  senderName: string;
  recipient: string;
  content: string;
  status: 'sent' | 'delivered' | 'read' | 'failed';
  createdAt: string;
  metadata?: Record<string, any>;
}

export interface Conversation {
  id: string;
  organizationId: string;
  leadId: string;
  channel: Channel;
  status: 'active' | 'completed' | 'paused' | 'transferred_to_agent';
  startedAt: string;
  endedAt?: string;
  summary: string;
  intent: string;
  sentiment: 'positive' | 'neutral' | 'skeptical' | 'negative';
  messages: Message[];
  unreadCount?: number;
}

export interface TranscriptTurn {
  speaker: 'AI (Alex)' | 'Lead' | 'Agent';
  text: string;
  timestamp: string;
}

export interface CallRecord {
  id: string;
  organizationId: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  agentId: string;
  provider: 'retell' | 'vapi' | 'twilio';
  providerCallId: string;
  direction: 'inbound' | 'outbound';
  status: 'completed' | 'in_progress' | 'failed';
  outcome: CallOutcome;
  durationSeconds: number;
  recordingUrl?: string;
  transcript: TranscriptTurn[];
  summary: string;
  startedAt: string;
  endedAt: string;
  extractedData?: Partial<QualificationData>;
  scoreResult?: number;
}

export interface Agent {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  phone: string;
  avatarUrl: string;
  calendarUrl: string;
  workingHours: string;
  timezone: string;
  status: 'available' | 'in_call' | 'busy' | 'offline';
  assignedLeadsCount: number;
  conversionRate: number;
  role: 'owner' | 'agent';
}

export interface Appointment {
  id: string;
  organizationId: string;
  leadId: string;
  leadName: string;
  agentId: string;
  agentName: string;
  provider: 'calendly' | 'google_calendar';
  externalEventId?: string;
  startTime: string;
  endTime: string;
  status: 'scheduled' | 'completed' | 'cancelled' | 'rescheduled';
  appointmentType: 'Discovery Call' | 'Property Consultation' | 'Showing' | 'Buyer Consultation';
  locationOrLink: string;
  notes?: string;
  createdAt: string;
}

export interface FollowupTask {
  id: string;
  sequenceId: string;
  step: number;
  channel: Channel;
  delayHours: number;
  scheduledAt: string;
  status: 'pending' | 'sent' | 'skipped' | 'stopped';
  messageTemplate: string;
}

export interface FollowupSequence {
  id: string;
  organizationId: string;
  name: string;
  status: 'active' | 'paused' | 'draft';
  trigger: 'NO_ANSWER' | 'WARM_NURTURE' | 'COLD_REACTIVATION' | 'POST_CONSULTATION';
  description: string;
  enrolledLeadsCount: number;
  steps: {
    step: number;
    delay: string;
    channel: Channel;
    actionDescription: string;
  }[];
  createdAt: string;
}

export interface IntegrationStatus {
  id: string;
  provider: 'follow_up_boss' | 'gohighlevel' | 'retell' | 'twilio' | 'calendly';
  name: string;
  category: 'CRM' | 'Voice AI' | 'Telephony' | 'Calendar';
  iconName: string;
  status: 'connected' | 'error' | 'disconnected';
  lastSyncAt: string;
  description: string;
  config: {
    apiKeySet: boolean;
    webhookUrl: string;
    accountReference?: string;
  };
}

export interface AuditLog {
  id: string;
  timestamp: string;
  action: string;
  entityType: 'lead' | 'call' | 'appointment' | 'crm' | 'followup' | 'system';
  entityId: string;
  description: string;
  actor: 'AI (Alex)' | 'System (n8n)' | 'Agent' | 'Webhook';
  metadata?: Record<string, any>;
}

export interface OrganizationSettings {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  industry: string;
  businessHours: {
    days: string;
    start: string;
    end: string;
  };
  aiAgentName: string;
  aiTone: 'Conversational' | 'Professional' | 'Friendly' | 'Concise';
  aiSystemPrompt: string;
  serviceAreas: string[];
  autoCallOnLeadArrival: boolean;
  maxCallsPerDay: number;
  dncEnforcement: boolean;
  communicationStrategy: 'Strategy B (Voice -> SMS if unanswered)' | 'Strategy A (SMS -> Voice)' | 'Strategy C (SMS -> Voice -> Follow-up)';
  leadRoutingMethod: 'round_robin' | 'geographic' | 'availability' | 'source_based';
}
