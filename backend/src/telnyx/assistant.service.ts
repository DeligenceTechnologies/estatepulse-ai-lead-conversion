import { Injectable, Logger } from '@nestjs/common';
import { withBookingSection, withoutBookingSection } from '@/calendar/booking/booking-prompt';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { knowledgeEntries, withKnowledgeSection } from './knowledge';
import { NO_TEAM_NOTES } from '@/lead/lead-notes';
import { memoryVariables, qualificationSection, withQualificationSection } from './qualification';
import { QualificationQuestionsService } from './qualification-questions.service';
import { SmsConversationService } from './sms/sms-conversation.service';
import { RECORDING_NOTICE } from './recording-notice';
import { missingIdentity } from './call-disclosure';
import { fillTemplate } from './template';
import { withSmsSection, withoutSmsSection } from './sms/sms-prompt';
import { TelnyxCredentialsService, type TelnyxCreds } from './telnyx-credentials.service';
import { callToolsSettings, transferTriggersOf, withCallToolsSection } from './tools/call-tools';
import { DEFAULT_VOICE_ID } from './voices/voice-catalog';
import { phoneE164 } from '@/common/validation/contact-rules';

/**
 * Where a call goes when the agent fails: a SIP address, or a number with its country code (kept
 * as E.164). Blank turns it off. Anything else would only surface as a dropped live call.
 */
function fallbackDestination(raw: unknown): string | null {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  if (/^sip:[^\s@]+@[^\s@]+$/i.test(text)) return text;
  const e164 = phoneE164(text);
  if (!e164) {
    throw new AppError('VALIDATION_ERROR', 'Enter the fallback number with its country code (e.g. +1 512 555 0147), a SIP address, or leave it blank.');
  }
  return e164;
}

const BASE = 'https://api.telnyx.com/v2/ai/assistants';

const authHeaders = (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` });

/** How many matching passages a new knowledge base hands the assistant per question; Telnyx's own default. */
const RETRIEVAL_RESULTS = 3;

/** The assistant's knowledge base tool, if it has one. Telnyx allows one per assistant. */
const retrievalTool = (assistant: any): any | undefined =>
  ((assistant?.tools ?? []) as any[]).find((t) => t?.type === 'retrieval' && t?.retrieval?.bucket_ids?.length);

function shape(a: any) {
  const vs = a.voice_settings ?? {};
  const ts = a.telephony_settings ?? {};
  const is = a.interruption_settings ?? {};
  const tr = a.transcription ?? {};
  const trs = tr.settings ?? {};
  const ms = a.messaging_settings ?? {};
  return {
    id: a.id,
    name: a.name,
    model: a.model,
    description: a.description ?? '',
    instructions: a.instructions ?? '',
    greeting: a.greeting ?? '',
    voice: vs.voice ?? '',
    voice_speed: vs.voice_speed ?? 1,
    background_audio: vs.background_audio?.value ?? 'silence',
    similarity_boost: vs.similarity_boost ?? 0.5,
    style: vs.style ?? 0,
    use_speaker_boost: vs.use_speaker_boost !== false,
    expressive_mode: vs.expressive_mode !== false,
    language_boost: vs.language_boost ?? 'English',
    stt_model: tr.model ?? '',
    stt_language: tr.language ?? '',
    eot_threshold: trs.eot_threshold ?? 0.8,
    eot_timeout_ms: trs.eot_timeout_ms ?? 5000,
    allow_interruptions: is.enable !== false,

    disable_greeting_interruption: !!is.disable_greeting_interruption,

    interrupt_prediction_threshold:
      is.interrupt_prediction_threshold == null ? null : Number(is.interrupt_prediction_threshold),
    record_calls: !!ts.recording_settings?.enabled,
    max_call_secs: ts.time_limit_secs ?? 1800,
    user_idle_timeout_secs: ts.user_idle_timeout_secs ?? 0,
    user_idle_reply_secs: ts.user_idle_reply_secs ?? 10,
    disable_dtmf: !!ts.disable_dtmf,
    noise_suppression: ts.noise_suppression ?? 'disabled',

    fallback_destination: ts.fallback_destination ?? '',

    post_call_processing: !!a.post_conversation_settings?.enabled,

    enabled_features: a.enabled_features ?? ['telephony'],
    messaging_profile_id: ms.default_messaging_profile_id ?? '',
    messaging_inactivity_minutes: ms.conversation_inactivity_minutes ?? 0,
    data_retention: a.privacy_settings?.data_retention !== false,
    dynamic_variables: a.dynamic_variables ?? {},
    dynamic_variables_webhook_url: a.dynamic_variables_webhook_url ?? '',
    tools: a.tools ?? [],
  };
}

/**
 * Names the brokerage and says up front that this is an AI, as callers are owed. {{firstName}} and
 * {{brokerage}} are filled by Telnyx from the call's dynamic variables (the organization's name).
 */
export const DEFAULT_GREETING =
  'Hi {{firstName}}, this is an AI assistant calling on behalf of {{brokerage}} about your recent home inquiry. Are you looking to buy a home sometime soon?';
const DEFAULT_ROLE =
  '# Role\nYou are a warm, professional AI assistant calling on behalf of {{brokerage}}, a real estate brokerage. You are calling a home-buyer lead who recently inquired, to qualify them over the phone. You placed this call, so never thank them for calling in. You are an AI: never claim or imply to be a person. If asked, say plainly that you are an AI assistant for {{brokerage}}, and offer to have a human agent follow up.';

/** The defaults assistants were created with before, which ensureCallSetup moves onto the ones above. */
const LEGACY_GREETING = 'Hi, this is your home-buying assistant, calling about your recent enquiry. Are you looking to buy a home sometime soon?';
const LEGACY_ROLE =
  '# Role\nYou are a warm, professional AI assistant for a real estate brokerage. You are calling a home-buyer lead who recently enquired, to qualify them over the phone. You placed this call, so never thank them for calling in.';

export const DEFAULT_TEMPLATE = {
  name: 'RealtyVA Agent',
  greeting: DEFAULT_GREETING,
  instructions:
    DEFAULT_ROLE +
    '\n\n# Goal\nConfirm they are looking to buy, then work through the qualification questions below, one at a time. Acknowledge each answer briefly. Keep replies short and human.\n\n# Wrap up\nIf ready, offer to book a consultation with a human agent. Never give legal advice, never guarantee mortgage approval, and escalate to a human whenever uncertain.\n\n# Ending the call\nOnce the details are collected, or the caller is not interested or asks to stop, thank them, say a short goodbye, then use the hangup tool. Never stay silent on the line after saying goodbye.',
};

/**
 * The recording notice is played by the call itself, before the recording starts (ActivityService),
 * so it is never part of the assistant's greeting: one saved there before, or typed back in, is dropped.
 */
export function withoutRecordingNotice(greeting: string): string {
  let g = greeting.trim();
  while (g.startsWith(RECORDING_NOTICE)) g = g.slice(RECORDING_NOTICE.length).trim();
  return g;
}

/**
 * An assistant still on the old default greeting or role (one nobody edited) moves to the
 * ones that name the brokerage and disclose the AI, and a recording notice saved in front of
 * any greeting is taken out. Null when there is nothing to change.
 */
export function legacyDefaultsReplaced(a: { greeting?: string | null; instructions?: string | null }): { greeting?: string; instructions?: string } | null {
  const patch: { greeting?: string; instructions?: string } = {};
  const saved = a.greeting ?? '';
  const greeting = withoutRecordingNotice(saved);
  if (greeting === LEGACY_GREETING) patch.greeting = DEFAULT_GREETING;
  else if (greeting !== saved.trim()) patch.greeting = greeting;
  if (a.instructions?.includes(LEGACY_ROLE)) patch.instructions = a.instructions.replace(LEGACY_ROLE, DEFAULT_ROLE);
  return Object.keys(patch).length ? patch : null;
}

export const HANGUP_TOOL = {
  type: 'hangup',
  hangup: {
    description:
      'End the call. Use it right after saying goodbye — once the conversation is complete, ' +
      'the caller is not interested, or the caller asks to end the call.',
  },
};

const VOICE_CACHE_MS = 10 * 60 * 1000;

export const ASSISTANT_MODELS = [
  'meta-llama/Llama-3.3-70B-Instruct',
  'moonshotai/Kimi-K2.6',
  'meta-llama/Meta-Llama-3.1-70B-Instruct',
  'Qwen/Qwen3-235B-A22B',
];

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  private readonly hangupReady = new Set<string>();
  private readonly hangupInflight = new Map<string, Promise<void>>();
  /** Assistants whose knowledge section is already level, so a busy chat does not re-read the prompt from Telnyx per message. */
  private readonly knowledgeReady = new Set<string>();
  private readonly knowledgeInflight = new Map<string, Promise<void>>();
  /** The assistant's voice and greeting, read once per VOICE_CACHE_MS; a form save clears it. */
  private readonly voices = new Map<string, { voice: string | null; greeting: string | null; until: number }>();

  constructor(
    private readonly creds: TelnyxCredentialsService,
    private readonly prisma: PrismaService,
    private readonly conversations: SmsConversationService,
    private readonly questions: QualificationQuestionsService,
  ) {}

  /** The greeting with the recording notice in front of it, when the organization announces recording. */
  async greetingFor(orgId: string, base: string): Promise<string> {
    const settings = await this.prisma.organizationSetting
      .findUnique({ where: { orgId }, select: { callRecordingEnabled: true, callRecordingAnnounce: true } })
      .catch(() => null);
    const announce = Boolean(settings?.callRecordingEnabled && settings.callRecordingAnnounce);
    return announce ? `${RECORDING_NOTICE} ${base}` : base;
  }

  private async requireCreds(orgId: string): Promise<TelnyxCreds> {
    const c = await this.creds.getCreds(orgId);
    if (!c || !c.apiKey) throw new AppError('CONFLICT', 'No AI provider connected — add your credentials first.');
    return c;
  }

  /** The assistant's own voice, so a voicemail sounds like the AI that would have talked. Null when it cannot be read. */
  async voiceFor(orgId: string): Promise<string | null> {
    return (await this.profile(orgId)).voice;
  }

  /** The assistant's own greeting as saved on Telnyx, placeholders unfilled. Null when it cannot be read. */
  async greetingOf(orgId: string): Promise<string | null> {
    return (await this.profile(orgId)).greeting;
  }

  private async profile(orgId: string): Promise<{ voice: string | null; greeting: string | null }> {
    const hit = this.voices.get(orgId);
    if (hit && hit.until > Date.now()) return hit;
    const a = await this.fetchRaw(orgId).catch(() => null);
    const entry = {
      voice: (typeof a?.voice_settings?.voice === 'string' && a.voice_settings.voice) || null,
      greeting: typeof a?.greeting === 'string' && a.greeting.trim() ? a.greeting : null,
      until: Date.now() + VOICE_CACHE_MS,
    };
    this.voices.set(orgId, entry);
    return entry;
  }

  /**
   * A Telnyx refusal as a person should read it: what failed, and Telnyx's own one-line reason when it
   * gave one (errors[0].detail), never the raw response. The raw response goes to the log.
   */
  private async refused(action: string, res: Response, body?: string): Promise<AppError> {
    const text = body ?? (await res.text().catch(() => ''));
    this.logger.warn(`Telnyx refused (${action}): ${res.status} ${text.slice(0, 2000)}`);
    return new AppError('UPSTREAM_ERROR', `${action}. ${telnyxReason(text) ?? 'Please try again in a minute.'}`);
  }

  private async fetchRaw(orgId: string): Promise<any> {
    const c = await this.requireCreds(orgId);
    if (!c.assistantId) throw new AppError('CONFLICT', 'No AI assistant yet — create one or paste an existing assistant id.');
    const res = await fetch(`${BASE}/${c.assistantId}`, { headers: authHeaders(c.apiKey) });
    if (!res.ok) throw await this.refused("Couldn't load your AI agent from Telnyx", res);
    const j = (await res.json()) as any;
    return j.data ?? j;
  }

  /**
   * While the call-outcome tools are on the assistant, a form save keeps their prompt section,
   * with the live-transfer lines the transfer tool was put on with: without them the tool is
   * still on the assistant and nothing tells it when to transfer.
   */
  private async keepCallToolsSection(orgId: string, instructions: string): Promise<string> {
    const row = await this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { callTools: true } }).catch(() => null);
    const tools = callToolsSettings(row?.callTools);
    return tools.telnyx ? withCallToolsSection(instructions, tools.enabled, transferTriggersOf(tools.telnyx.transfer)) : instructions;
  }

  /**
   * The org's business facts, written into the prompt. A settings row that
   * cannot be read leaves the prompt exactly as it is: treating an unreadable
   * row as "no knowledge" would silently delete the section the owner saved.
   * A row that reads back as absent or empty does mean no knowledge, and the
   * section is removed.
   */
  private async keepKnowledgeSection(orgId: string, instructions: string, documents = false): Promise<string> {
    const row = await this.prisma.organizationSetting
      .findUnique({ where: { orgId }, select: { knowledge: true } })
      .catch(() => undefined);
    if (row === undefined) return instructions;
    return withKnowledgeSection(String(instructions), knowledgeEntries(row?.knowledge ?? null), { documents });
  }

  /**
   * The assistant's knowledge base: the Telnyx bucket its `retrieval` tool
   * searches. One made in the Telnyx portal is read the same way. `shared`
   * marks one attached from the Telnyx tools library, which only Telnyx's own
   * portal can change.
   */
  async retrieval(orgId: string): Promise<{ bucket: string; shared: boolean } | null> {
    const tool = retrievalTool(await this.fetchRaw(orgId));
    return tool ? { bucket: String(tool.retrieval.bucket_ids[0]), shared: Boolean(tool.shared) } : null;
  }

  /**
   * Points the assistant at a knowledge base, replacing the one it has. Every
   * other tool is sent back as it was, a result count set in the Telnyx portal
   * is kept, and the prompt's knowledge section is rewritten so the assistant
   * is told to search.
   */
  async setRetrieval(orgId: string, bucket: string): Promise<void> {
    const cur = await this.fetchRaw(orgId);
    const existing = retrievalTool(cur);
    const kept = Number(existing?.retrieval?.max_num_results);
    const maxResults = Number.isFinite(kept) && kept > 0 ? kept : RETRIEVAL_RESULTS;
    if (existing?.shared) {
      throw new AppError('CONFLICT', 'This assistant\'s knowledge base is a shared Telnyx tool. Change it in the Telnyx portal.');
    }
    const others = ((cur.tools ?? []) as any[]).filter((t) => !t?.shared && t?.type !== 'retrieval');
    await this.setTools(orgId, [...others, { type: 'retrieval', retrieval: { bucket_ids: [bucket], max_num_results: maxResults } }]);
    // The save stands if the prompt cannot be written now: syncKnowledge has
    // cleared the memos, so the next call or text writes it.
    await this.syncKnowledge(orgId).catch(() => undefined);
  }

  /**
   * The booking section follows the In-call booking switch both ways. A form
   * save sends back the prompt the page loaded, so with booking off since then
   * it would otherwise put the removed section back. When the setting cannot
   * be read, the prompt is left as sent rather than guessed at.
   */
  private async keepBookingSection(orgId: string, instructions: string): Promise<string> {
    const settings = await this.prisma.organizationSetting
      .findUnique({ where: { orgId }, select: { inCallBooking: true } })
      .catch(() => undefined);
    if (settings === undefined) return instructions;
    const cfg = (settings?.inCallBooking ?? null) as { eventTypeName?: string; durationMinutes?: number } | null;
    if (!cfg?.eventTypeName || !cfg.durationMinutes) return withoutBookingSection(String(instructions));
    return withBookingSection(String(instructions), cfg.eventTypeName, cfg.durationMinutes);
  }

  /**
   * "Record calls" is the organization's switch: the call records itself (dual
   * channel, transcribed) and the assistant never records on its own as well.
   */
  private async recordsCalls(orgId: string): Promise<boolean> {
    const settings = await this.prisma.organizationSetting
      .findUnique({ where: { orgId }, select: { callRecordingEnabled: true } })
      .catch(() => null);
    return settings?.callRecordingEnabled ?? true;
  }

  async getAssistant(orgId: string) {
    const c = await this.creds.getCreds(orgId);
    if (!c || !c.apiKey || !c.assistantId) return null;
    const a = shape(await this.fetchRaw(orgId));
    return { ...a, record_calls: await this.recordsCalls(orgId), ...(await this.disclosureOf(orgId, a.greeting)) };
  }

  /**
   * The office's call notices (org settings, not Telnyx), and whether its greeting leaves out saying it
   * is an AI for the business, in which case every call opens with that sentence in front (call-disclosure.ts).
   */
  private async disclosureOf(
    orgId: string,
    greeting: string | null | undefined,
  ): Promise<{ opt_out_notice?: boolean; number_notice?: boolean; greeting_identity_added?: boolean }> {
    // Only a hint for the form: a failed read leaves the fields out rather than failing the save.
    try {
      const [settings, org] = await Promise.all([
        this.prisma.organizationSetting.findUnique({ where: { orgId }, select: { callOptOutNotice: true, callNumberNotice: true } }),
        this.prisma.organization.findUnique({ where: { id: orgId }, select: { name: true } }),
      ]);
      const brokerage = org?.name ?? '';
      const missing = missingIdentity(fillTemplate(greeting || DEFAULT_GREETING, { brokerage, firstName: 'there' }), brokerage);
      return {
        opt_out_notice: settings?.callOptOutNotice ?? false,
        number_notice: settings?.callNumberNotice ?? false,
        greeting_identity_added: missing.ai || missing.business,
      };
    } catch (error) {
      this.logger.warn(`call notices for org ${orgId}: ${(error as Error).message}`);
      return {};
    }
  }

  async updateAssistant(orgId: string, patch: any) {
    this.voices.delete(orgId);
    const c = await this.requireCreds(orgId);
    const cur = await this.fetchRaw(orgId);
    // While the AI answers texts, the pieces that switch it on are managed by SmsConversationService; a form save keeps them.
    const texting = await this.conversations.isEnabled(orgId);
    const body: any = {};
    if (patch.instructions != null) {
      const withKnowledge = await this.keepKnowledgeSection(orgId, String(patch.instructions), Boolean(retrievalTool(cur)));
      const withBooking = await this.keepBookingSection(orgId, withQualificationSection(withKnowledge));
      // Both ways, like booking: with texting off, a save must not bring back its section (and the internal URL in it).
      const withTexting = texting ? withSmsSection(withBooking) : withoutSmsSection(withBooking);
      body.instructions = await this.keepCallToolsSection(orgId, withTexting);
    }
    if (patch.greeting != null) body.greeting = withoutRecordingNotice(patch.greeting);
    if (patch.model != null) body.model = patch.model;
    if (patch.description != null) body.description = patch.description;
    if (patch.dynamic_variables != null) {
      body.dynamic_variables = { ...patch.dynamic_variables, ...(await this.memoryDefaults(orgId)) };
    }
    if (patch.dynamic_variables_webhook_url != null && !texting) {
      body.dynamic_variables_webhook_url = patch.dynamic_variables_webhook_url || null;
    }
    if (patch.enabled_features != null) {
      body.enabled_features = texting ? [...new Set<string>([...patch.enabled_features, 'messaging'])] : patch.enabled_features;
    }
    if (patch.data_retention != null) {
      body.privacy_settings = { ...(cur.privacy_settings ?? {}), data_retention: !!patch.data_retention };
    }
    if (patch.messaging_profile_id != null || patch.messaging_inactivity_minutes != null) {
      const ms: any = { ...(cur.messaging_settings ?? {}) };
      if (patch.messaging_profile_id != null) {
        ms.default_messaging_profile_id = patch.messaging_profile_id || null;
      }
      if (patch.messaging_inactivity_minutes != null) {
        const mins = Number(patch.messaging_inactivity_minutes);
        ms.conversation_inactivity_minutes = mins > 0 ? mins : null;
      }
      body.messaging_settings = ms;
    }

    if (patch.tools != null) body.tools = patch.tools;
    if (patch.post_call_processing != null) {
      body.post_conversation_settings = { ...(cur.post_conversation_settings ?? {}), enabled: !!patch.post_call_processing };
    }

    const voiceKeys = ['voice', 'voice_speed', 'background_audio', 'similarity_boost', 'style', 'use_speaker_boost', 'expressive_mode', 'language_boost'];
    if (voiceKeys.some((k) => patch[k] != null)) {
      const vs: any = { ...(cur.voice_settings ?? {}) };
      if (patch.voice != null) vs.voice = patch.voice;
      if (patch.voice_speed != null) vs.voice_speed = Number(patch.voice_speed);
      if (patch.background_audio != null) vs.background_audio = { type: 'predefined_media', value: patch.background_audio, volume: cur.voice_settings?.background_audio?.volume ?? 0.5 };
      if (patch.similarity_boost != null) vs.similarity_boost = Number(patch.similarity_boost);
      if (patch.style != null) vs.style = Number(patch.style);
      if (patch.use_speaker_boost != null) vs.use_speaker_boost = !!patch.use_speaker_boost;
      if (patch.expressive_mode != null) vs.expressive_mode = !!patch.expressive_mode;
      if (patch.language_boost != null) vs.language_boost = patch.language_boost;
      body.voice_settings = vs;
    }
    if (patch.stt_model != null || patch.stt_language != null || patch.eot_threshold != null || patch.eot_timeout_ms != null) {
      const tr: any = { ...(cur.transcription ?? {}) };
      if (patch.stt_model != null) tr.model = patch.stt_model;
      if (patch.stt_language != null) tr.language = patch.stt_language;
      tr.settings = { ...(tr.settings ?? {}) };
      if (patch.eot_threshold != null) {
        tr.settings.eot_threshold = Number(patch.eot_threshold);
        // Telnyx rejects an eager end-of-turn threshold above the main one (400).
        if (tr.settings.eager_eot_threshold != null && tr.settings.eager_eot_threshold > tr.settings.eot_threshold) {
          tr.settings.eager_eot_threshold = tr.settings.eot_threshold;
        }
      }
      if (patch.eot_timeout_ms != null) tr.settings.eot_timeout_ms = Number(patch.eot_timeout_ms);
      body.transcription = tr;
    }
    if (
      patch.allow_interruptions != null ||
      patch.disable_greeting_interruption != null ||
      patch.interrupt_prediction_threshold !== undefined
    ) {
      const is: any = { ...(cur.interruption_settings ?? {}) };
      if (patch.allow_interruptions != null) is.enable = !!patch.allow_interruptions;
      if (patch.disable_greeting_interruption != null) {
        is.disable_greeting_interruption = !!patch.disable_greeting_interruption;
      }

      if (patch.interrupt_prediction_threshold !== undefined) {
        is.interrupt_prediction_threshold =
          patch.interrupt_prediction_threshold == null
            ? null
            : Number(patch.interrupt_prediction_threshold);
      }
      body.interruption_settings = is;
    }
    const telephonyKeys = [
      'record_calls',
      'max_call_secs',
      'user_idle_timeout_secs',
      'user_idle_reply_secs',
      'disable_dtmf',
      'noise_suppression',
      'fallback_destination',
    ];
    if (telephonyKeys.some((k) => patch[k] != null)) {
      const ts: any = { ...(cur.telephony_settings ?? {}) };
      if (patch.max_call_secs != null) ts.time_limit_secs = Number(patch.max_call_secs);
      if (patch.user_idle_timeout_secs != null) ts.user_idle_timeout_secs = patch.user_idle_timeout_secs ? Number(patch.user_idle_timeout_secs) : null;
      if (patch.user_idle_reply_secs != null) ts.user_idle_reply_secs = Number(patch.user_idle_reply_secs);
      if (patch.disable_dtmf != null) ts.disable_dtmf = !!patch.disable_dtmf;
      if (patch.noise_suppression != null) ts.noise_suppression = patch.noise_suppression;
      if (patch.fallback_destination != null) ts.fallback_destination = fallbackDestination(patch.fallback_destination);
      if (patch.record_calls != null) ts.recording_settings = { ...(ts.recording_settings ?? {}), enabled: false };
      body.telephony_settings = ts;
    }

    const res = await fetch(`${BASE}/${c.assistantId}`, { method: 'PATCH', headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) throw await this.refused("Couldn't save your AI agent settings to Telnyx", res);
    const j = (await res.json()) as any;
    if (patch.record_calls != null) {
      await this.prisma.organizationSetting.updateMany({ where: { orgId }, data: { callRecordingEnabled: !!patch.record_calls } });
    }
    const notices = {
      ...(patch.opt_out_notice != null ? { callOptOutNotice: !!patch.opt_out_notice } : {}),
      ...(patch.number_notice != null ? { callNumberNotice: !!patch.number_notice } : {}),
    };
    if (Object.keys(notices).length) await this.prisma.organizationSetting.updateMany({ where: { orgId }, data: notices });
    const saved = shape(j.data ?? j);
    return { ...saved, record_calls: await this.recordsCalls(orgId), ...(await this.disclosureOf(orgId, saved.greeting)) };
  }

  async setTools(orgId: string, owned: any[]) {
    const c = await this.requireCreds(orgId);
    const cur = await this.fetchRaw(orgId);
    // Telnyx lists an assistant's tools by `tool_id`; a shared one is re-attached by it, never copied inline.
    const sharedIds: string[] = ((cur.tools ?? []) as any[])
      .filter((t) => t?.shared && (t?.tool_id ?? t?.id))
      .map((t) => t.tool_id ?? t.id);

    const tools = (owned ?? []).map(({ id: _id, tool_id: _toolId, shared: _shared, ...rest }: any) => rest);

    this.hangupReady.delete(`${orgId}:${c.assistantId}`);

    const res = await fetch(`${BASE}/${c.assistantId}`, {
      method: 'PATCH',
      headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({ tools }),
    });
    if (!res.ok) throw await this.refused("Couldn't save the tool to your AI agent", res);

    for (const toolId of sharedIds) {
      await fetch(`${BASE}/${c.assistantId}/tools/${toolId}`, {
        method: 'PUT',
        headers: authHeaders(c.apiKey),
      }).catch(() => undefined);
    }

    return shape(await this.fetchRaw(orgId));
  }

  /**
   * Once per assistant: the hangup tool is attached, the assistant does not
   * record on top of the call's own recording, and it does not act on voicemail
   * by itself: the organization's Voicemail setting decides that for every call.
   */
  async ensureCallSetup(orgId: string): Promise<void> {
    const c = await this.creds.getCreds(orgId).catch(() => null);
    if (!c?.apiKey || !c.assistantId) return;

    const key = `${orgId}:${c.assistantId}`;
    if (this.hangupReady.has(key)) return;
    const running = this.hangupInflight.get(key);
    if (running) return running;

    const run = (async () => {
      const cur = await this.fetchRaw(orgId);
      const tools = (cur.tools ?? []) as any[];
      if (!tools.some((t) => t?.type === 'hangup')) {
        await this.setTools(orgId, [...tools.filter((t) => !t?.shared), HANGUP_TOOL]);
        this.logger.log(`hangup tool added to assistant ${c.assistantId}`);
      }
      const disclosure = legacyDefaultsReplaced(cur);
      if (disclosure) {
        const res = await fetch(`${BASE}/${c.assistantId}`, {
          method: 'PATCH',
          headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
          body: JSON.stringify(disclosure),
        });
        if (!res.ok) throw new Error(`updating the default greeting failed ${res.status}: ${await res.text()}`);
        this.logger.log(`assistant ${c.assistantId} now names the brokerage and says it is an AI`);
      }
      await this.syncQualification(orgId, cur);
      // No `cur` here on purpose: syncQualification may have just rewritten the
      // prompt, so the copy fetched above is stale and writing from it would
      // drop the qualification section again. A knowledge sync that fails is
      // logged and stepped over: turning the assistant's own recording and
      // voicemail handling off below matters more than a prompt section, and
      // the next call will try again.
      // syncKnowledge logs its own outcome, with timings.
      let knowledgeSynced = true;
      await this.syncKnowledge(orgId).catch(() => {
        knowledgeSynced = false;
      });
      const ts = cur.telephony_settings ?? {};
      if (ts.recording_settings?.enabled || ts.voicemail_detection) {
        const res = await fetch(`${BASE}/${c.assistantId}`, {
          method: 'PATCH',
          headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            telephony_settings: {
              ...ts,
              ...(ts.recording_settings?.enabled ? { recording_settings: { ...ts.recording_settings, enabled: false } } : {}),
              ...(ts.voicemail_detection ? { voicemail_detection: null } : {}),
            },
          }),
        });
        if (!res.ok) throw new Error(`turning off the assistant's own recording or voicemail handling failed ${res.status}: ${await res.text()}`);
        this.logger.log(`assistant ${c.assistantId} no longer records or handles voicemail on its own; the call's settings cover both`);
      }
      // ponytail: setup is only memoized once the knowledge section is level
      // too, so a failed sync is retried on the next call. While Telnyx is
      // failing that repeats the (idempotent) setup checks once per call; if
      // that ever costs too much, memoize the other steps separately.
      if (knowledgeSynced) this.hangupReady.add(key);
    })()
      .catch((e) => this.logger.warn(`assistant call setup for org ${orgId}: ${(e as Error).message}`))
      .finally(() => this.hangupInflight.delete(key));
    this.hangupInflight.set(key, run);
    return run;
  }

  /**
   * The managed qualification section is in the prompt, and the assistant's
   * default memory variables cover a conversation the server could not match
   * to a lead; every call and chat with a known lead overrides them.
   */
  async syncQualification(orgId: string, current?: any): Promise<void> {
    const c = await this.creds.getCreds(orgId).catch(() => null);
    if (!c?.apiKey || !c.assistantId) return;
    const cur = current ?? (await this.fetchRaw(orgId));
    const body: any = {};
    const instructions = String(cur.instructions ?? '');
    // Missing, or written by an older release: a newer wording reaches every assistant at its next call.
    if (!instructions.includes(qualificationSection())) body.instructions = withQualificationSection(instructions);
    const defaults = await this.memoryDefaults(orgId);
    const vars = cur.dynamic_variables ?? {};
    if (Object.entries(defaults).some(([k, v]) => vars[k] !== v)) body.dynamic_variables = { ...vars, ...defaults };
    if (!Object.keys(body).length) return;
    const res = await fetch(`${BASE}/${c.assistantId}`, {
      method: 'PATCH',
      headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`qualification prompt update failed ${res.status}: ${await res.text()}`);
    this.logger.log(`qualification questions synced to assistant ${c.assistantId}`);
  }

  /**
   * Knowledge brought level for an organization that may never place an
   * outbound call: an inbound-SMS-only org never reaches `ensureCallSetup`, so
   * without this a failed save would never be retried.
   *
   * Memoized per assistant, so a busy chat costs one Telnyx read per process
   * rather than one per message, and never blocks: callers fire and forget.
   * `syncKnowledge` clears the memo when it fails, so the next text retries.
   */
  async ensureKnowledge(orgId: string): Promise<void> {
    const c = await this.creds.getCreds(orgId).catch(() => null);
    if (!c?.apiKey || !c.assistantId) return;
    const key = `${orgId}:${c.assistantId}`;
    if (this.knowledgeReady.has(key)) return;
    const running = this.knowledgeInflight.get(key);
    if (running) return running;
    // syncKnowledge logs the outcome itself; swallowed here so a caller on the
    // texting path never fails because of it.
    const run = this.syncKnowledge(orgId)
      .catch(() => undefined)
      .finally(() => this.knowledgeInflight.delete(key));
    this.knowledgeInflight.set(key, run);
    return run;
  }

  /**
   * The managed knowledge section, brought level with what the org has saved.
   * Unlike the qualification section the content differs per organization, so
   * the check is "is the prompt already what it should be", not "is the section
   * present". Telnyx answers texts with these same instructions, so one write
   * covers calls and chats.
   */
  async syncKnowledge(orgId: string, current?: any): Promise<void> {
    const c = await this.creds.getCreds(orgId).catch(() => null);
    if (!c?.apiKey || !c.assistantId) return;
    const key = `${orgId}:${c.assistantId}`;
    const startedAt = Date.now();
    let entryCount = -1;
    try {
      const cur = current ?? (await this.fetchRaw(orgId));
      const instructions = cur?.instructions;
      // A prompt we could not read is never written over: coercing it to '' would
      // replace the owner's instructions with nothing but the managed section.
      if (typeof instructions !== 'string') {
        throw new AppError('UPSTREAM_ERROR', 'Could not read the assistant prompt from Telnyx; it was left unchanged.');
      }
      const row = await this.prisma.organizationSetting
        .findUnique({ where: { orgId }, select: { knowledge: true } })
        .catch(() => undefined);
      if (row === undefined) {
        throw new AppError('UPSTREAM_ERROR', 'Could not read the saved knowledge; the assistant was left unchanged.');
      }
      const entries = knowledgeEntries(row?.knowledge ?? null);
      entryCount = entries.length;
      const next = withKnowledgeSection(instructions, entries, { documents: Boolean(retrievalTool(cur)) });
      if (next === instructions) {
        this.knowledgeReady.add(key);
        return;
      }
      const res = await fetch(`${BASE}/${c.assistantId}`, {
        method: 'PATCH',
        headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
        body: JSON.stringify({ instructions: next }),
      });
      if (!res.ok) throw new Error(`knowledge prompt update failed ${res.status}: ${await res.text()}`);
      this.knowledgeReady.add(key);
      this.logger.log(
        `knowledge synced to assistant ${c.assistantId}: ok, ${entryCount} entries, ${next.length} prompt chars, ${Date.now() - startedAt}ms`,
      );
    } catch (error) {
      this.logger.warn(
        `knowledge sync to assistant ${c.assistantId}: failed after ${Date.now() - startedAt}ms` +
          `${entryCount >= 0 ? ` (${entryCount} entries)` : ''} — ${(error as Error).message}`,
      );
      // The saved facts and the assistant's prompt are now out of step. Clear
      // both memos, the way setTools clears the call-setup one, so the next
      // outbound call AND the next inbound text retry — otherwise a failed save
      // would leave a stale prompt until the process restarts, and the "it will
      // be updated before the next call" message the owner sees would not be true.
      this.knowledgeReady.delete(key);
      this.hangupReady.delete(key);
      throw error;
    }
  }

  /** The memory variables for a lead we know nothing about: every question open. */
  private async memoryDefaults(orgId: string): Promise<Record<string, string>> {
    return { ...memoryVariables(await this.questions.get(orgId), null), conversationSummary: 'None yet.', teamNotes: NO_TEAM_NOTES };
  }

  async detachTool(orgId: string, toolId: string) {
    const c = await this.requireCreds(orgId);
    const res = await fetch(`${BASE}/${c.assistantId}/tools/${toolId}`, {
      method: 'DELETE',
      headers: authHeaders(c.apiKey),
    });
    if (!res.ok) throw await this.refused("Couldn't remove the tool from your AI agent", res);
    return shape(await this.fetchRaw(orgId));
  }

  async testTool(orgId: string, toolId: string, args: any, dynamicVariables: any) {
    const c = await this.requireCreds(orgId);
    const res = await fetch(`${BASE}/${c.assistantId}/tools/${toolId}/test`, {
      method: 'POST',
      headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        arguments: args ?? {},
        dynamic_variables: dynamicVariables ?? {},
      }),
    });
    const text = await res.text();
    if (!res.ok) throw await this.refused("The tool test didn't run", res, text);
    return text ? JSON.parse(text) : {};
  }

  async listModels(orgId: string): Promise<string[]> {
    const c = await this.requireCreds(orgId);
    const res = await fetch('https://api.telnyx.com/v2/ai/models', { headers: authHeaders(c.apiKey) });
    if (!res.ok) throw new AppError('UPSTREAM_ERROR', `AI agent models fetch failed ${res.status}`);
    const j = (await res.json()) as any;
    return ((j.data ?? j.models ?? []) as any[]).map((m) => m.id ?? m.name).filter(Boolean);
  }

  async listAssistants(orgId: string) {
    const c = await this.requireCreds(orgId);
    const res = await fetch(BASE, { headers: authHeaders(c.apiKey) });
    if (!res.ok) throw new AppError('UPSTREAM_ERROR', `List assistants failed ${res.status}`);
    const j = (await res.json()) as any;
    return ((j.data ?? []) as any[]).map((a) => ({ id: a.id, name: a.name, model: a.model }));
  }

  async createAssistant(orgId: string, overrides: any = {}) {
    const c = await this.requireCreds(orgId);
    let candidates: string[];
    if (overrides.model) candidates = [overrides.model];
    else {
      const avail = new Set(await this.listModels(orgId).catch(() => [] as string[]));
      const preferred = ASSISTANT_MODELS.filter((m) => avail.has(m));
      candidates = preferred.length ? preferred : ASSISTANT_MODELS;
    }
    let refusal: { res: Response; text: string } | null = null;
    const greeting = withoutRecordingNotice(overrides.greeting || DEFAULT_TEMPLATE.greeting);
    // Built once, not per model attempt: an org that already saved its facts
    // and is recreating its assistant gets them on the new one straight away.
    const instructions = withQualificationSection(
      await this.keepKnowledgeSection(orgId, overrides.instructions || DEFAULT_TEMPLATE.instructions),
    );
    for (const model of candidates) {
      const body = {
        name: overrides.name || DEFAULT_TEMPLATE.name,
        model,
        instructions,
        dynamic_variables: await this.memoryDefaults(orgId),
        greeting,
        // A tested voice from the start, so live calls and voicemail sound the same.
        voice_settings: { voice: DEFAULT_VOICE_ID },
        tools: [HANGUP_TOOL],
      };
      const res = await fetch(BASE, { method: 'POST', headers: { ...authHeaders(c.apiKey), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (res.ok) {
        const j = (await res.json()) as any;
        const a = j?.data ?? j ?? {};
        if (!a.id) throw new AppError('UPSTREAM_ERROR', 'Telnyx created the assistant but returned no id; attach it by id instead.');
        await this.creds.saveCreds(orgId, { assistantId: a.id });
        await this.moveTexts(orgId);
        return shape(a);
      }
      const text = await res.text();
      refusal = { res, text };
      if (!/not available for AI Assistants|10027/i.test(text)) break;
    }
    if (refusal) throw await this.refused("Couldn't create your AI agent", refusal.res, refusal.text);
    throw new AppError('UPSTREAM_ERROR', "Couldn't create your AI agent. Please try again in a minute.");
  }

  async setAssistantId(orgId: string, pasted: string) {
    const c = await this.requireCreds(orgId);

    const assistantId = /assistant-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(pasted ?? '')?.[0];
    if (!assistantId) {
      throw new AppError('VALIDATION_ERROR', 'That does not look like a Telnyx assistant id (assistant-xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).');
    }
    const res = await fetch(`${BASE}/${encodeURIComponent(assistantId)}`, { headers: authHeaders(c.apiKey) });
    if (!res.ok) throw new AppError('UPSTREAM_ERROR', `Could not find that assistant in your account (${res.status})`);
    await this.creds.saveCreds(orgId, { assistantId });
    await this.moveTexts(orgId);
    const j = (await res.json()) as any;
    return shape(j.data ?? j);
  }

  /**
   * Another AI was just put in use. If the AI answers texts, they move to it; a failure does not
   * undo the switch (the old AI keeps answering texts, and textsLeftBehind tells the page).
   */
  private async moveTexts(orgId: string): Promise<void> {
    try {
      await this.conversations.moveToAssistantInUse(orgId);
    } catch (error) {
      this.logger.warn(`texts did not move to the new assistant for ${orgId}: ${(error as Error).message}`);
    }
  }

  /** True when the AI answers texts but they are still on an AI that is no longer the one in use. */
  async textsLeftBehind(orgId: string): Promise<boolean> {
    const [texts, c] = await Promise.all([this.conversations.status(orgId), this.creds.getCreds(orgId).catch(() => null)]);
    return texts.enabled && !!c?.assistantId && texts.assistantId !== c.assistantId;
  }
}

/** Telnyx's own short reason from an error response ({ errors: [{ detail, title }] }), or null. */
export function telnyxReason(text: string): string | null {
  try {
    const first = (JSON.parse(text) as { errors?: { detail?: unknown; title?: unknown }[] }).errors?.[0];
    const said = typeof first?.detail === 'string' ? first.detail : typeof first?.title === 'string' ? first.title : '';
    const clean = said.replace(/\s+/g, ' ').trim();
    return clean && clean.length <= 200 ? `Telnyx said: ${clean.replace(/\.?$/, '.')}` : null;
  } catch {
    return null;
  }
}
