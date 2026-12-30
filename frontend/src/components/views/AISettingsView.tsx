import React, { useState, useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Sliders,
  Sparkles,
  ShieldCheck,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Save,
  Wand2,
  Loader2,
  RefreshCw,
  PhoneCall,
  Plus,
  Pencil,
  Trash2,
  Voicemail,
  MessageSquare,
  Lock,
  X,
  Bot,
  Megaphone,
  Mic,
  Target,
  Database,
  Scale,
  ChevronDown,
} from 'lucide-react';
import { toast } from 'react-toastify';
import { confirmToast } from '../../lib/toast';
import { TelnyxConnectModal } from '../integrations/TelnyxCard';
import { ProviderConnect } from '../integrations/ProviderConnect';
import { MessagingWebhookNotice } from '../integrations/MessagingWebhookNotice';
import { TextsHealthWarning } from '../integrations/TextsHealthWarning';

/** The tone added to the prompt on save; read back from the live agent's instructions. */
type Tone = 'Conversational' | 'Professional' | 'Friendly' | 'Concise';
import {
  getAssistant,
  updateAssistant,
  listModels,
  listVoices,
  sameVoice,
  CatalogVoice,
  getTelnyxStatus,
  listAssistants,
  attachAssistant,
  AssistantSummary,
  TelnyxStatus,
  applyTone,
  stripTone,
  extractTone,
  BACKGROUND_AUDIO_OPTIONS,
  LANGUAGE_BOOST_OPTIONS,
  NOISE_SUPPRESSION_OPTIONS,
  LEAD_VARIABLES,
  MANAGED_VARIABLES,
  AssistantTool,
  NoiseSuppression,
  toolLabel,
  setTools as saveTools,
  detachTool,
} from '../../utils/assistantApi';
import { disableSmsConversation, enableSmsConversation, getSmsConversation } from '../../utils/smsConversationApi';
import { StrategyEditor } from './StrategyEditor';
import { PhoneNumberCard } from './PhoneNumberCard';
import { CallPacingCard } from './CallPacingCard';
import { ContactWindowCard } from './ContactWindowCard';
import { ContactCountriesCard } from './ContactCountriesCard';
import { CallCapacityCard } from './CallCapacityCard';
import { LeadTemperatureCard } from './LeadTemperatureCard';
import { QualificationQuestionsCard } from './QualificationQuestionsCard';
import { InCallBookingCard } from './InCallBookingCard';
import { VoicemailCard } from './VoicemailCard';
import { VoicePicker } from './VoicePicker';
import { CallToolsCard } from './CallToolsCard';
import { LiveTransferCard } from './LiveTransferCard';
import { TakeoverGreetingCard } from './TakeoverGreetingCard';
import { BusinessDetailsCard } from './BusinessDetailsCard';
import { KnowledgeCard } from './KnowledgeCard';
import { ToolEditorModal } from '../modals/ToolEditorModal';
import { PageLoader } from '../common/PageLoader';
import { formatDate } from '../../lib/datetime';
import { Button, IconButton } from '../common/Button';
import { SavesRightAway } from '../common/SavesRightAway';
import { toE164 } from '../../lib/validation';
import { messageFor, errorText } from '../../lib/api';
import { useUnsavedChanges } from '../../lib/useUnsavedChanges';
import { useAuth } from '../../context/AuthContext';
import { prettyNumber } from '../../utils/callAssistantCopy';
import { askSwitchAi, askTextsOn } from '../../utils/assistantSwitch';
import { APP_TOOL_MANAGED_BY, appToolOwner, removeToolQuestion } from '../../utils/appTools';
import { HowThisWorks } from '../common/HowThisWorks';
import { AGENT_FIELD, fallbackDestinationError, firstAgentProblem, type AgentTab } from './aiSettingsChecks';
import {
  BOOKING_SECTION,
  SMS_SECTION,
  isAppVariablesUrl,
  rebuildPrompt,
  withSectionFrom,
  type PromptSection,
} from '../../utils/promptSections';

/** The page's sections. Each is a tab, so the owner sees one topic at a time. */
type TabId = AgentTab;

const TABS: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }>; title: string; blurb: string }> = [
  { id: 'agent', label: 'Assistant & prompt', icon: Bot, title: 'Who your AI assistant is', blurb: 'The number it uses, its name, tone, greeting and the instructions it follows.' },
  { id: 'outreach', label: 'Outreach', icon: Megaphone, title: 'How it reaches new leads', blurb: 'The texts and calls a new lead gets, your contact rules, and how many calls run at once.' },
  { id: 'voice', label: 'Voice & calls', icon: Mic, title: 'How it sounds on a call', blurb: 'Voice, pace, recording, call quality, voicemail and fine-tuning.' },
  { id: 'qualify', label: 'Qualification', icon: Target, title: 'What it asks and how it scores', blurb: 'Questions, lead scoring, in-call booking, callbacks and outcomes.' },
  { id: 'data', label: 'Tools & data', icon: Database, title: 'What it can do and know', blurb: 'Texting, tools it can run during a call, fixed variables and agent takeover.' },
  { id: 'compliance', label: 'Compliance', icon: Scale, title: 'Who you are to leads', blurb: 'Business details shown in texts, and the rules the agent always follows.' },
];

const TAB_LABEL = Object.fromEntries(TABS.map((t) => [t.id, t.label])) as Record<TabId, string>;

/**
 * The tabs whose fields "Save changes" sends. The other tabs hold only cards with their own Save
 * button, so the bar is not shown there (unless edits from these tabs are still unsaved): a Save
 * button that saves nothing on screen made people think their outreach texts were saved.
 */
const BAR_TABS: ReadonlySet<TabId> = new Set<TabId>(['agent', 'voice', 'data']);

/** Which tab holds each card that other pages link to as /ai-settings#<id>. */
const HASH_TAB: Record<string, TabId> = {
  'contact-window': 'outreach',
  'contact-countries': 'outreach',
  'call-capacity': 'outreach',
  'call-pacing': 'outreach',
  'qualification-questions': 'qualify',
  voicemail: 'voice',
  knowledge: 'data',
  texting: 'data',
  // The outreach editor's "mailing address is missing" warning links here; the card is on another tab.
  'business-details': 'compliance',
};

/** A tab's heading: what this section is for, in one line. */
const TabIntro: React.FC<{ tab: TabId }> = ({ tab }) => {
  const t = TABS.find((x) => x.id === tab)!;
  const Icon = t.icon;
  return (
    <div className="flex items-center gap-3 pt-1">
      <span className="w-9 h-9 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 flex items-center justify-center shrink-0">
        <Icon className="w-4 h-4" />
      </span>
      <div className="min-w-0">
        <h3 className="text-base font-bold text-white leading-tight">{t.title}</h3>
        <p className="text-xs text-slate-400 mt-0.5">{t.blurb}</p>
      </div>
    </div>
  );
};

export const AISettingsView: React.FC = () => {
  const { can, organization } = useAuth();
  /** The office's own name, as the AI says it on a call. */
  const officeName = organization?.name?.trim() || 'your business';
  /** Telnyx is connected and managed right here, in the same dialog Settings used to open. */
  const [telnyxOpen, setTelnyxOpen] = useState(false);
  const openTelnyxSettings = () => setTelnyxOpen(true);

  // Filled from the live agent (loadAgent); nothing here is saved until it has loaded.
  const [tone, setTone] = useState<Tone>('Conversational');
  const [systemPrompt, setSystemPrompt] = useState('');
  // Saved on Call Capacity, read by Call Pacing: each card loads it once, so a save has to reach the other.
  const [callLimit, setCallLimit] = useState<number>();

  // Provider connection (Bring-Your-Own-Telnyx).
  const [status, setStatus] = useState<TelnyxStatus | null>(null);
  // A failed status check, kept apart from the status: it is not the same as "not connected".
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusChecking, setStatusChecking] = useState(false);
  const [assistants, setAssistants] = useState<AssistantSummary[]>([]);
  const [switching, setSwitching] = useState(false);
  /** The assistant the form was loaded from, so a status refresh reloads it only when another one is attached. */
  const loadedFor = useRef<string | null>(null);

  const refreshStatus = () => {
    setStatusChecking(true);
    getTelnyxStatus()
      .then((s) => {
        setStatus(s);
        setStatusError(null);
        if (s.connected) listAssistants().then(setAssistants).catch(() => setAssistants([]));
        // A number change keeps the same agent: reloading it then would only wipe unsaved edits.
        if (s.hasAssistant && loadedFor.current !== s.assistantId) loadAgent(s.assistantId);
      })
      // Keep the last known status: a failed check must not hide the form or offer to connect again.
      .catch((e) => setStatusError(messageFor(e)))
      .finally(() => setStatusChecking(false));
  };
  useEffect(refreshStatus, []);

  const switchAgent = async (id: string) => {
    if (!id || (status && id === status.assistantId)) return;
    // Choosing a name puts that AI on the office's calls at once, so it is always asked first (H3).
    // On Cancel nothing is set, and the list goes back to the AI in use.
    const nameOf = (aid: string | undefined) => assistants.find((a) => a.id === aid)?.name;
    if (!(await askSwitchAi({ id, to: nameOf(id), from: nameOf(status?.assistantId) ?? assistantName, unsaved: dirty }))) return;
    setSwitching(true);
    attachAssistant(id)
      .then(refreshStatus)
      .catch((e: any) => {
        toast.error(errorText(e, 'Could not switch the AI.'));
        return refreshStatus();
      })
      .finally(() => setSwitching(false));
  };

  // Live AI agent state.
  const [assistantName, setAssistantName] = useState<string | null>(null);
  const [agentLoading, setAgentLoading] = useState(true);
  const [agentError, setAgentError] = useState<string | null>(null);
  const [deploying, setDeploying] = useState(false);

  // Editable agent settings (loaded live).
  const [greeting, setGreeting] = useState('');
  const [model, setModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [voice, setVoice] = useState('');
  const [voices, setVoices] = useState<CatalogVoice[]>([]);
  const [voicesLoading, setVoicesLoading] = useState(true);
  const [voiceSpeed, setVoiceSpeed] = useState(1);
  const [backgroundAudio, setBackgroundAudio] = useState('silence');
  const [allowInterruptions, setAllowInterruptions] = useState(true);
  const [recordCalls, setRecordCalls] = useState(true);
  const [optOutNotice, setOptOutNotice] = useState(false);
  const [numberNotice, setNumberNotice] = useState(false);
  /** The saved greeting leaves out that this is an AI for the office: calls open with that sentence in front. */
  const [identityAdded, setIdentityAdded] = useState(false);
  const [maxCallMins, setMaxCallMins] = useState(30);
  const [dynamicVars, setDynamicVars] = useState<Array<{ key: string; value: string }>>([]);
  // Advanced voice
  const [similarityBoost, setSimilarityBoost] = useState(0.5);
  const [style, setStyle] = useState(0);
  const [useSpeakerBoost, setUseSpeakerBoost] = useState(true);
  const [expressiveMode, setExpressiveMode] = useState(true);
  const [languageBoost, setLanguageBoost] = useState('English');
  // Transcription
  const [sttModel, setSttModel] = useState('');
  const [sttLanguage, setSttLanguage] = useState('');
  const [eotThreshold, setEotThreshold] = useState(0.8);
  const [eotTimeoutMs, setEotTimeoutMs] = useState(5000);
  const [userIdleSecs, setUserIdleSecs] = useState(0);
  const [postCall, setPostCall] = useState(false);
  // Call quality and behaviour
  const [userIdleReplySecs, setUserIdleReplySecs] = useState(10);
  const [noiseSuppression, setNoiseSuppression] = useState<NoiseSuppression>('disabled');
  const [fallbackDestination, setFallbackDestination] = useState('');
  // Its problem shows once the box has been left, not while the number is half typed.
  const [fallbackTouched, setFallbackTouched] = useState(false);
  const [disableDtmf, setDisableDtmf] = useState(false);
  const [disableGreetingInterruption, setDisableGreetingInterruption] = useState(false);
  const [interruptThreshold, setInterruptThreshold] = useState<number | null>(null);
  const [dynamicVarsWebhook, setDynamicVarsWebhook] = useState('');
  const [smsEnabled, setSmsEnabled] = useState(false);
  // False until read: the save leaves the SMS section alone while the switch is unknown.
  const [smsKnown, setSmsKnown] = useState(false);
  const [smsBusy, setSmsBusy] = useState(false);
  const [dataRetention, setDataRetention] = useState(true);
  // In-call booking, as its card last read it; null until then.
  const [bookingOn, setBookingOn] = useState<boolean | null>(null);

  // Tools / Workflows
  const [tools, setTools] = useState<AssistantTool[]>([]);
  const [editingTool, setEditingTool] = useState<AssistantTool | null>(null);
  const [toolModalOpen, setToolModalOpen] = useState(false);
  const [toolBusy, setToolBusy] = useState(false);

  // Prompt helpers
  const promptRef = React.useRef<HTMLTextAreaElement>(null);

  /** The prompt as it was last read from the assistant, to tell an owner's unsaved typing from a stale copy. */
  const loadedPrompt = useRef<string | null>(null);
  // The same, as state, so the page re-renders when unsaved edits appear or go.
  const [savedPrompt, setSavedPrompt] = useState<string | null>(null);
  const rememberPrompt = (prompt: string) => {
    loadedPrompt.current = prompt;
    setSavedPrompt(prompt);
  };

  /**
   * A knowledge change rewrites the assistant's prompt section and can attach
   * its knowledge base tool, so the copies held here are re-read. The prompt
   * box is left alone if the owner has typed in it since it was loaded: the
   * server keeps the knowledge section on their next save either way. The tool
   * list is always refreshed, because saving a stale one would detach the
   * knowledge base.
   */
  const refreshAfterKnowledge = () => {
    getAssistant()
      .then((a) => {
        const next = stripTone(a.instructions);
        setSystemPrompt((current) => (current === loadedPrompt.current ? next : current));
        rememberPrompt(next);
        setTools(a.tools || []);
      })
      .catch(() => undefined);
  };

  /**
   * After a switch that rewrites one marked section of the prompt (answer
   * texts, in-call booking), that section in the prompt box is made the same as
   * on the agent, and the rest of the box, unsaved edits included, is kept.
   * Otherwise the next Save changes would write the old section back.
   */
  const syncSection = (section: PromptSection, withWebhook = false) => {
    getAssistant()
      .then((a) => {
        const fresh = stripTone(a.instructions);
        setSystemPrompt((current) => withSectionFrom(current, fresh, section));
        rememberPrompt(withSectionFrom(loadedPrompt.current ?? fresh, fresh, section));
        if (withWebhook) {
          // The texting switch also sets or clears the lead-details URL.
          const url = a.dynamic_variables_webhook_url ?? '';
          setDynamicVarsWebhook(url);
          setSavedRest((r) => (r ? { ...r, dynamicVarsWebhook: url } : r));
        }
      })
      .catch(() => undefined);
  };

  // On mount, pull the live agent config so the UI reflects reality.
  const loadAgent = (forAssistant?: string) => {
    setAgentLoading(true);
    setAgentError(null);
    getAssistant()
      .then((a) => {
        if (forAssistant) loadedFor.current = forAssistant;
        // What is on screen once this render lands is the saved state, for telling unsaved edits apart.
        restPending.current = true;
        setAssistantName(a.name);
        rememberPrompt(stripTone(a.instructions));
        setSystemPrompt(stripTone(a.instructions));
        const t = extractTone(a.instructions);
        if (t) setTone(t as Tone);
        setGreeting(a.greeting);
        setModel(a.model);
        setVoice(a.voice);
        setVoiceSpeed(a.voice_speed);
        setBackgroundAudio(a.background_audio);
        setAllowInterruptions(a.allow_interruptions);
        setRecordCalls(a.record_calls);
        setOptOutNotice(a.opt_out_notice ?? false);
        setNumberNotice(a.number_notice ?? false);
        setIdentityAdded(a.greeting_identity_added ?? false);
        setMaxCallMins(Math.round((a.max_call_secs || 1800) / 60));
        // The memory variables are kept by the server (Qualification Questions) and filled per lead: not edited here.
        setDynamicVars(
          Object.entries(a.dynamic_variables || {})
            .filter(([key]) => !MANAGED_VARIABLES.has(key))
            .map(([key, value]) => ({ key, value: String(value) })),
        );
        setSimilarityBoost(a.similarity_boost);
        setStyle(a.style);
        setUseSpeakerBoost(a.use_speaker_boost);
        setExpressiveMode(a.expressive_mode);
        setLanguageBoost(a.language_boost);
        setSttModel(a.stt_model);
        setSttLanguage(a.stt_language);
        setEotThreshold(a.eot_threshold);
        setEotTimeoutMs(a.eot_timeout_ms);
        setUserIdleSecs(a.user_idle_timeout_secs);
        setPostCall(a.post_call_processing);
        setUserIdleReplySecs(a.user_idle_reply_secs);
        setNoiseSuppression(a.noise_suppression);
        setFallbackDestination(a.fallback_destination);
        setDisableDtmf(a.disable_dtmf);
        setDisableGreetingInterruption(a.disable_greeting_interruption);
        setInterruptThreshold(a.interrupt_prediction_threshold);
        setDynamicVarsWebhook(a.dynamic_variables_webhook_url);
        setDataRetention(a.data_retention);
        setTools(a.tools || []);
      })
      .catch((e) => setAgentError(e.message))
      .finally(() => setAgentLoading(false));
    listModels().then(setModels);
    getSmsConversation()
      .then((s) => {
        setSmsEnabled(s.enabled);
        setSmsKnown(true);
      })
      .catch(() => undefined);
  };

  // Saved at once, like the tools: turning it on links the number and the agent on Telnyx.
  const toggleSms = async (next: boolean) => {
    setSmsBusy(true);
    try {
      // Turning it on replaces a lead-details address the office set itself: shown first, to copy (QA bug 13).
      if (next && !(await askTextsOn(dynamicVarsWebhook))) return;
      const s = next ? await enableSmsConversation() : await disableSmsConversation();
      setSmsEnabled(s.enabled);
      setSmsKnown(true);
      syncSection(SMS_SECTION, true);
      toast.success(s.enabled ? 'The AI now answers texts from leads.' : 'The AI no longer answers texts. A person has to reply.');
    } catch (e: any) {
      toast.error(errorText(e, 'Could not change who answers texts.'));
    } finally {
      setSmsBusy(false);
    }
  };

  const setVar = (i: number, patch: Partial<{ key: string; value: string }>) =>
    setDynamicVars((vs) => vs.map((v, k) => (k === i ? { ...v, ...patch } : v)));
  const addVar = () => setDynamicVars((vs) => [...vs, { key: '', value: '' }]);
  const removeVar = (i: number) => setDynamicVars((vs) => vs.filter((_, k) => k !== i));

  /**
   * Only once the live agent has loaded: saving before then (or after a failed load) would send the
   * blank form to the customer's real agent and wipe its prompt and greeting.
   */
  const agentReady = !agentLoading && !agentError;

  // Every field Save changes sends, apart from the prompt (tracked on its own above).
  const formRest: Record<string, unknown> = {
    tone, greeting, model, voice, voiceSpeed, backgroundAudio, allowInterruptions, recordCalls, optOutNotice, numberNotice, maxCallMins,
    dynamicVars, similarityBoost, style, useSpeakerBoost, expressiveMode, languageBoost, sttModel, sttLanguage,
    eotThreshold, eotTimeoutMs, userIdleSecs, postCall, userIdleReplySecs, noiseSuppression, fallbackDestination,
    disableDtmf, disableGreetingInterruption, interruptThreshold, dynamicVarsWebhook, dataRetention,
  };
  // Those fields as last loaded or saved; taken once a load has rendered, so it matches the screen exactly.
  const [savedRest, setSavedRest] = useState<Record<string, unknown> | null>(null);
  const restPending = useRef(false);
  useEffect(() => {
    if (!restPending.current) return;
    restPending.current = false;
    setSavedRest(formRest);
  });

  /** Edits on this page that Save changes has not sent yet. Cards with their own Save button are not counted. */
  const dirty =
    agentReady &&
    !restPending.current &&
    savedPrompt !== null &&
    savedRest !== null &&
    (systemPrompt !== savedPrompt || JSON.stringify(formRest) !== JSON.stringify(savedRest));
  const confirmDiscard = useUnsavedChanges(dirty);

  /** The reload button: it replaces every field with what the agent has, so unsaved edits are asked about first. */
  const reloadAgent = async () => {
    if (await confirmDiscard('You have unsaved changes to this AI assistant. Reload it and discard them?')) loadAgent();
  };

  /** Opens the tab (and Advanced) holding the field and puts the cursor in it. */
  const showField = (problem: { tab: TabId; field: string; advanced?: boolean }) => {
    goTab(problem.tab);
    if (problem.advanced) setShowAdvanced(true);
    requestAnimationFrame(() => {
      const el = document.getElementById(problem.field);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    });
  };

  const handleSave = async () => {
    if (!agentReady || deploying) return;

    // Every field is checked here, whichever tab it is on: a value out of range on a hidden tab
    // must say so and open that tab, not stop the save without a word.
    const problem = firstAgentProblem({
      maxCallMins,
      fallbackDestination,
      userIdleReplySecs,
      userIdleSecs,
      eotTimeoutMs,
      dynamicVarsWebhook,
      smsEnabled,
    });
    if (problem) {
      if (problem.field === AGENT_FIELD.fallback) setFallbackTouched(true);
      showField(problem);
      toast.error(`${TAB_LABEL[problem.tab]}: ${problem.message}`);
      return;
    }

    // The prompt is rebuilt from the switches as they are now, so a section that was turned off
    // after this page loaded is not written back.
    const typed = systemPrompt;
    const prompt = rebuildPrompt(typed, { booking: bookingOn, sms: smsKnown ? smsEnabled : null });
    // RealtyVA's own lead-details URL belongs to the agent only while it answers texts.
    const variablesUrl = isAppVariablesUrl(dynamicVarsWebhook) ? '' : dynamicVarsWebhook;
    const sentRest = formRest;

    // Deploy prompt + tone + voice + call behavior to the live AI voice agent. Contact hours are
    // not written here: they live in strategy.guardrails, which ContactWindowCard saves.
    setDeploying(true);
    try {
      const dynamic_variables = dynamicVars.reduce((acc, { key, value }) => {
        if (key.trim()) acc[key.trim()] = value;
        return acc;
      }, {} as Record<string, string>);

      const saved = await updateAssistant({
        instructions: applyTone(prompt, tone),
        greeting,
        model,
        voice: voice || undefined,
        voice_speed: voiceSpeed,
        background_audio: backgroundAudio,
        similarity_boost: similarityBoost,
        style,
        use_speaker_boost: useSpeakerBoost,
        expressive_mode: expressiveMode,
        language_boost: languageBoost,
        stt_model: sttModel || undefined,
        stt_language: sttLanguage || undefined,
        eot_threshold: eotThreshold,
        eot_timeout_ms: eotTimeoutMs,
        allow_interruptions: allowInterruptions,
        record_calls: recordCalls,
        opt_out_notice: optOutNotice,
        number_notice: numberNotice,
        max_call_secs: Math.max(60, maxCallMins * 60),
        user_idle_timeout_secs: userIdleSecs,
        user_idle_reply_secs: userIdleReplySecs,
        post_call_processing: postCall,
        noise_suppression: noiseSuppression,
        fallback_destination: fallbackDestination.trim().toLowerCase().startsWith('sip:')
          ? fallbackDestination.trim()
          : toE164(fallbackDestination) ?? fallbackDestination.trim(),
        disable_dtmf: disableDtmf,
        disable_greeting_interruption: disableGreetingInterruption,
        interrupt_prediction_threshold: interruptThreshold,
        dynamic_variables,
        // While the agent answers texts, the lead-details URL and the SMS feature belong to RealtyVA.
        ...(smsEnabled ? {} : { dynamic_variables_webhook_url: variablesUrl }),
        data_retention: dataRetention,
        // `tools` is deliberately absent. Tools are saved the moment they are
        // edited, through their own endpoint, so that saving this form can
        // never silently rewrite them — and so a shared tool is never forked
        // into a private copy. See the Tools card below.
      });
      // The box now shows the prompt as the agent has it (with the sections the server keeps),
      // unless the owner kept typing while it saved.
      const live = stripTone(saved?.instructions ?? applyTone(prompt, tone));
      setSystemPrompt((current) => (current === typed ? live : current));
      rememberPrompt(live);
      setIdentityAdded(saved?.greeting_identity_added ?? false);
      if (!smsEnabled && variablesUrl !== dynamicVarsWebhook) setDynamicVarsWebhook(variablesUrl);
      setSavedRest({ ...sentRest, ...(smsEnabled ? {} : { dynamicVarsWebhook: variablesUrl }) });
      toast.success('Call Assistant settings saved');
    } catch (err: any) {
      toast.error(errorText(err, "Couldn't save your Call Assistant settings."));
    } finally {
      setDeploying(false);
    }
  };

  /**
   * Tools are written on their own, not with the rest of the form.
   *
   * Each of these sends the assistant's complete list of OWNED tools — shared
   * ones are filtered out, because they are attached by reference and the
   * server re-attaches them afterwards. Writing one back inline would fork it
   * into a private copy that stops tracking the library.
   */
  const ownedTools = () => tools.filter((t) => !t.shared);

  const persistTools = async (next: AssistantTool[]) => {
    setToolBusy(true);
    try {
      const a = await saveTools(next);
      setTools(a.tools || []);
    } finally {
      setToolBusy(false);
    }
  };

  const saveTool = async (tool: AssistantTool) => {
    const owned = ownedTools();
    // Identity by position: `editingTool` is the very object out of `tools`, so
    // indexOf finds the one being edited even when two tools look alike.
    const i = editingTool ? owned.indexOf(editingTool) : -1;
    await persistTools(i >= 0 ? owned.map((t, j) => (j === i ? tool : t)) : [...owned, tool]);
  };

  const removeTool = async (tool: AssistantTool) => {
    // The app's own tools have no delete button (T5); this guards the same thing for any other caller.
    if (appToolOwner(tool)) return;
    if (!(await confirmToast(removeToolQuestion(toolLabel(tool)), 'Remove'))) return;
    setToolBusy(true);
    try {
      // A shared tool is detached by id and survives in the library; an owned
      // one only exists here, so removing it from the list is the deletion.
      const a = tool.shared && tool.id
        ? await detachTool(tool.id)
        : await saveTools(ownedTools().filter((t) => t !== tool));
      setTools(a.tools || []);
      toast.success('Tool removed.');
    } catch (e: any) {
      toast.error(errorText(e, 'Could not remove the tool.'));
    } finally {
      setToolBusy(false);
    }
  };

  /** Inserts a variable at the cursor, rather than at the end of the prompt. */
  const insertVariable = (name: string) => {
    const el = promptRef.current;
    const token = `{{${name}}}`;
    if (!el) {
      setSystemPrompt((p) => `${p}${token}`);
      return;
    }
    const start = el.selectionStart ?? systemPrompt.length;
    const end = el.selectionEnd ?? start;
    setSystemPrompt(systemPrompt.slice(0, start) + token + systemPrompt.slice(end));
    // After React repaints, put the caret after what was just inserted so the
    // user can keep typing mid-sentence.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const [tab, setTab] = useState<TabId>('agent');
  const [showAdvanced, setShowAdvanced] = useState(false);
  useEffect(() => {
    listVoices()
      .then(setVoices)
      .catch(() => setVoices([]))
      .finally(() => setVoicesLoading(false));
  }, []);
  // A saved voice that is not one of the cards is a custom voice, edited under Advanced: open it once so the admin sees it.
  const customOpened = useRef(false);
  useEffect(() => {
    if (customOpened.current || voicesLoading || agentLoading || !voice) return;
    customOpened.current = true;
    if (voices.length && !voices.some((v) => sameVoice(v.telnyxVoiceId, voice))) setShowAdvanced(true);
  }, [voices, voicesLoading, agentLoading, voice]);
  /** Opens Advanced and brings the custom voice field into view. */
  const showCustomVoice = () => {
    setShowAdvanced(true);
    requestAnimationFrame(() => {
      const el = document.getElementById('custom-voice-id');
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus();
    });
  };
  /** Opens the tab with the "Let the AI answer texts" switch and points it out (the Outreach tab's warning links here). */
  const showTextingSwitch = () => {
    setTab('data');
    requestAnimationFrame(() => {
      const el = document.getElementById('texting');
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const mark = ['ring-2', 'ring-emerald-500/70'];
      el.classList.add(...mark);
      setTimeout(() => el.classList.remove(...mark), 2000);
      el.querySelector('button')?.focus({ preventScroll: true });
    });
  };
  /** Switching tabs starts the new one from the top, under the sticky tab bar. */
  const goTab = (id: TabId) => {
    setTab(id);
    // Only when scrolled past the tab bar: a short scroll up, never a jump to the page top.
    requestAnimationFrame(() => {
      const anchor = document.getElementById('ai-settings-tabs');
      const shell = anchor?.closest('main');
      if (!anchor || !shell) return;
      const offset = anchor.getBoundingClientRect().top - shell.getBoundingClientRect().top;
      if (offset < 0) shell.scrollTop += offset;
    });
  };

  // A link such as /ai-settings#contact-window lands on that card and points it out, once per
  // navigation. The cards render only after the Telnyx status loads, so this runs again then.
  const { hash, key } = useLocation();
  const landed = useRef<string | null>(null);
  // The card has to be on screen to be landed on, so its tab opens first.
  useEffect(() => {
    const t = HASH_TAB[hash.slice(1)];
    if (t) setTab(t);
  }, [hash, key]);
  useEffect(() => {
    if (!hash || landed.current === key) return;
    const el = document.getElementById(hash.slice(1));
    if (!el) return;
    const mark = ['ring-2', 'ring-emerald-500/70'];
    let unmark: ReturnType<typeof setTimeout> | undefined;
    let release = () => {};
    const land = setTimeout(() => {
      landed.current = key;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.add(...mark);
      unmark = setTimeout(() => el.classList.remove(...mark), 2000);
      // Sections above are still filling in (the live agent's prompt and tools): keep the card in view
      // while they settle, until the owner scrolls or types, or for a few seconds at most.
      const follow = new ResizeObserver(() => el.scrollIntoView({ block: 'start' }));
      follow.observe(el.parentElement ?? document.body);
      const stop = setTimeout(() => release(), 4000);
      release = () => {
        follow.disconnect();
        clearTimeout(stop);
        for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) window.removeEventListener(type, release);
      };
      for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const) window.addEventListener(type, release, { passive: true });
    }, 400);
    return () => {
      clearTimeout(land);
      if (unmark) clearTimeout(unmark);
      release();
    };
  }, [hash, key, status]);

  return (
    <div className={`px-6 pt-6 space-y-5 max-w-5xl mx-auto text-slate-100 ${status?.connected && status.hasAssistant ? '' : 'pb-6'}`}>
      
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white tracking-tight">Call Assistant</h2>
          <p className="text-xs text-slate-400">
            How your AI assistant talks, sounds and reaches out to leads.
          </p>
        </div>

      </div>

      {/* Connecting Telnyx happens here: the button below opens the connect dialog over this page. */}
      {telnyxOpen && status && (
        <TelnyxConnectModal status={status} onClose={() => setTelnyxOpen(false)} onChange={refreshStatus} />
      )}
      {status === null && !statusError && <PageLoader label="Checking your Telnyx connection" />}

      {/* The check failed. With a status from before, the page stays as it was; with none, it waits for a
          retry rather than claiming nothing is connected. */}
      {statusError && (
        <div role="alert" className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-4 flex items-start gap-3">
          <AlertTriangle className="w-4 h-4 text-rose-400 mt-0.5 shrink-0" />
          <div className="text-xs text-rose-200 leading-relaxed flex-1">
            <div className="font-semibold text-rose-100">Couldn't check your Telnyx connection</div>
            {statusError}
            {status && <div className="text-rose-300/80 mt-0.5">Showing what it was the last time it could be checked.</div>}
          </div>
          <Button variant="danger-soft" size="sm" onClick={refreshStatus} loading={statusChecking} icon={<RefreshCw />}>
            Retry
          </Button>
        </div>
      )}

      {/* Not set up yet: the Telnyx connection form right here, no extra click. Once the account and its
          assistant are in, it gives way to the agent settings below. */}
      {status && !(status.connected && status.hasAssistant) && <ProviderConnect status={status} onChange={refreshStatus} />}
      {/* A line saved before the public key was required: every incoming text is ignored as unverified (QA Q1). */}
      {status?.connected && !status.hasPublicKey && (
        <div role="alert" data-testid="public-key-missing" className="bg-amber-500/10 border border-amber-500/40 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-xs font-bold text-amber-200 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0" /> Replies and STOP texts are being ignored
            </p>
            <p className="text-2xs text-slate-300 leading-relaxed mt-0.5">
              This phone line has no Telnyx public key saved, so RealtyVA cannot check that an incoming text really comes from Telnyx and drops it. Copy the key from Telnyx → Account Settings → API Keys → Public Key and save it here.
            </p>
          </div>
          <Button size="sm" onClick={() => setTelnyxOpen(true)}>
            Add the public key
          </Button>
        </div>
      )}
      {/* A switch of the AI whose text move did not finish: stays, with its retry, until it is fixed (QA bug 10). */}
      {status?.connected && status.hasAssistant && <TextsHealthWarning watch={status.assistantId ?? ''} />}
      {/* Not only behind Manage: an office that connected months ago has to see that replies and STOP are lost. */}
      {status?.connected && status.hasAssistant && status.hasMessaging && (
        <MessagingWebhookNotice watch={`${status.accountId}:${status.fromNumber}:${status.messagingProfileId}`} />
      )}

      {/* Not a <form>: the cards on these tabs save on their own, and Enter in any of their
          fields must not deploy the whole agent. Save changes is the only way to deploy. */}
      {status && status.connected && status.hasAssistant && (
      <div className="space-y-5">

        {/* What the agent runs on, in one slim bar. Manage opens the Telnyx dialog here.
            The agent switcher stays — picking which assistant you are editing is part of editing it. */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl px-4 py-3 shadow-xl flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-violet-600/20 text-violet-300 flex items-center justify-center border border-violet-500/30 shrink-0">
              <PhoneCall className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              {/* The number leads see comes first; the name typed for the Telnyx account is the small line (H1). */}
              <p className="text-sm font-bold text-white flex items-center gap-1.5 truncate">
                {status.fromNumber ? `Your number: ${prettyNumber(status.fromNumber)}` : 'No number chosen yet'}
                {status.fromNumber && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />}
              </p>
              <p className="text-2xs text-slate-500 truncate">
                Telnyx account{status.label ? `: ${status.label}` : ''}
                {status.connectedAt
                  ? ` · connected ${formatDate(status.connectedAt, { day: 'numeric', month: 'short', year: 'numeric' })}`
                  : ' · connected'}
                {status.accountCount > 1 && ` · one of ${status.accountCount} accounts`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 text-2xs font-semibold">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
              <CheckCircle2 className="w-3 h-3" /> Calls on
            </span>
            {status.hasMessaging ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                <CheckCircle2 className="w-3 h-3" /> Texts on
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-300 border border-amber-500/25"
                title="This number cannot text yet. Click Manage to fix it."
              >
                <AlertTriangle className="w-3 h-3" /> Texts off
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto flex-wrap">
            {assistants.length > 0 && (
              <label className="flex items-center gap-2 text-xs">
                <span className="text-slate-400">AI in use</span>
                <select
                  value={status.assistantId}
                  onChange={(e) => void switchAgent(e.target.value)}
                  disabled={switching}
                  className="bg-slate-950 border border-slate-800 rounded-lg px-2.5 h-8 text-white focus:outline-none focus:border-emerald-500 max-w-[200px]"
                >
                  {assistants.map((a) => (
                    <option key={a.id} value={a.id}>{a.name || a.id}</option>
                  ))}
                </select>
                {switching && <Loader2 className="w-3.5 h-3.5 animate-spin text-slate-400" />}
              </label>
            )}
            <Button variant="outline" size="sm" onClick={openTelnyxSettings}>
              Manage
            </Button>
          </div>
        </div>

        {/* Sections as tabs: one topic on screen at a time instead of one endless page.
            Hidden tabs stay mounted, so nothing typed in one is lost by visiting another. */}
        <div id="ai-settings-tabs" aria-hidden className="h-0" />
        <div className="sticky top-0 z-20 -mx-6 px-6 py-2 bg-slate-950/85 backdrop-blur border-b border-slate-800/80">
          <div role="tablist" aria-label="AI assistant sections" className="flex gap-1 overflow-x-auto no-scrollbar">
            {TABS.map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => goTab(t.id)}
                  className={`shrink-0 inline-flex items-center gap-2 px-3.5 h-9 rounded-xl text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-500/15 text-emerald-200 border border-emerald-500/40'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 border border-transparent'
                  }`}
                >
                  <Icon className={`w-4 h-4 ${active ? 'text-emerald-300' : ''}`} />
                  {t.label}
                </button>
              );
            })}
          </div>
        </div>

        <section role="tabpanel" aria-label={TAB_LABEL.agent} className={tab === 'agent' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="agent" />
        {/* Buying a number costs money: only with integration.phone_numbers. */}
        {can('integration.phone_numbers') && <PhoneNumberCard status={status} onChange={refreshStatus} />}

        {/* Core Persona & Strategy */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-amber-400" />
              Greeting and instructions
            </h3>
            <div className="flex items-center gap-2 text-xs">
              {agentLoading ? (
                <span className="flex items-center gap-1 text-slate-400"><Loader2 className="w-3.5 h-3.5 animate-spin" /> Loading the AI…</span>
              ) : agentError ? (
                <span className="flex items-center gap-1 text-amber-400" title={agentError}>
                  <AlertTriangle className="w-3.5 h-3.5" /> Couldn’t load the AI. Reload to try again.
                </span>
              ) : (
                <span className="flex items-center gap-1 text-emerald-400">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" /> AI in use: {assistantName}
                </span>
              )}
              {/* A button with words: it drops what was typed and reads the saved settings again (A2). */}
              <Button variant="outline" size="sm" onClick={() => void reloadAgent()} icon={<RefreshCw />}>
                Undo my edits
              </Button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            {/* The greeting first and across the card: a normal greeting is two lines long (A4). */}
            <div className="md:col-span-2">
              <label htmlFor="ai-greeting" className="block text-slate-300 font-semibold mb-1">Greeting</label>
              <textarea
                id="ai-greeting"
                rows={2}
                value={greeting}
                // Still one line of speech: Enter adds a space, not a line break.
                onChange={(e) => setGreeting(e.target.value.replace(/\r?\n/g, ' '))}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white leading-relaxed focus:outline-none focus:border-emerald-500 resize-y"
              />
              {identityAdded ? (
                <span className="text-xs text-amber-300 mt-1 block">
                  Leads hear this before your greeting: “This is an AI assistant calling on behalf of {officeName}.” We add it because your saved greeting
                  does not say that an AI is calling for {officeName}.
                </span>
              ) : (
                <span className="text-xs text-slate-500 mt-1 block">
                  The first thing the AI says on a call. It must say that an AI is calling for your business. If it does not, we add that sentence before it.
                </span>
              )}
              {recordCalls && (
                <span className="text-xs text-slate-500 mt-1 block">
                  With Record Calls on, leads first hear: “Just so you know, this call is recorded for quality and training.”
                </span>
              )}
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Tone</label>
              <select
                value={tone}
                onChange={(e) => setTone(e.target.value as Tone)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="Conversational">Natural and warm</option>
                <option value="Professional">Polished and professional</option>
                <option value="Friendly">Casual and upbeat</option>
                <option value="Concise">Short and direct</option>
              </select>
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">AI model</label>
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500"
              >
                {models.length === 0 && <option value={model}>{model || 'Loading…'}</option>}
                {models.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
              <span className="text-xs text-slate-500 mt-1 block">The AI model that runs your calls and texts. Change it only if support asks you to.</span>
            </div>
          </div>

          <div>
            <label className="block text-slate-300 font-semibold mb-1 flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5 text-emerald-400" />
              Instructions
            </label>
            <span className="text-xs text-slate-500 mb-1.5 block">
              What the AI must do and say on every call and text. Changes apply from the next call after you click Save changes.
            </span>
            {/* The app's own parts sit in the same box (A8). Each is written again on every save, and a part
                with a damaged marker line is no longer found, so it is left behind next to a new copy. */}
            {/\[(RealtyVA|EstatePulse): /.test(systemPrompt) && (
              <p className="text-xs text-amber-300 bg-amber-950/30 border border-amber-800/40 rounded-lg px-3 py-2 mb-1.5 flex items-start gap-2">
                <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                <span>
                  Do not change the parts between <span className="font-mono">[RealtyVA: …]</span> and{' '}
                  <span className="font-mono">[End of RealtyVA …]</span>. The app writes them itself, and your changes there are lost on the next save.
                </span>
              </p>
            )}
            <textarea
              ref={promptRef}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              rows={9}
              spellCheck={false}
              placeholder="Describe how the AI should behave and what it must find out…"
              className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5 text-white text-xs leading-relaxed font-mono focus:outline-none focus:border-emerald-500 resize-y"
            />
            <span className="text-xs text-slate-500 mt-1 block">
              Your tone choice is added to the end of these instructions when you save.
            </span>

            {/* Variable picker. Every name here is one the backend really sends
                when a call is answered, so nothing offered renders as braces. */}
            <div className="mt-3">
              <span className="text-xs font-semibold text-slate-400 uppercase tracking-wider">
                Insert lead details
              </span>
              <p className="text-xs text-slate-500 mt-0.5 mb-1.5">
                Click to drop one in at the cursor. Each is filled with this lead's own details when the call
                connects.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {LEAD_VARIABLES.map((v) => (
                  <button
                    key={v.name}
                    type="button"
                    onClick={() => insertVariable(v.name)}
                    title={`e.g. ${v.example}`}
                    className="px-2 py-1 bg-slate-950 border border-slate-800 hover:border-emerald-600 hover:text-emerald-300 text-slate-400 rounded-md text-xs font-mono cursor-pointer transition"
                  >
                    {`{{${v.name}}}`}
                  </button>
                ))}
              </div>
            </div>

          </div>

        </div>
        </section>

        <section role="tabpanel" aria-label={TAB_LABEL.outreach} className={tab === 'outreach' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="outreach" />
        {/* Outbound Communication Strategy — its own block */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <div>
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-emerald-400" />
              New-lead outreach
            </h3>
            <p className="text-xs text-slate-400 mt-1">
              The texts and AI calls a new lead gets in its first minutes and days. When the steps end with nothing booked or
              decided, the lead’s status becomes Follow-up and it can join a follow-up sequence.
            </p>
            {/* O1: not every new lead starts at once. Checked against lead-watcher.service.ts (who is picked up),
                file-import/approval.ts and integrations/call-plan.service.ts (Start now, Schedule, Save only). */}
            <HowThisWorks label="Which leads start, and when" className="mt-1.5">
              <p>Leads from a form or webhook start right away.</p>
              <p>Leads from a file upload start when you approve them, at the time you choose there. With Save only they do not start.</p>
              <p>Leads from a connected app or sheet follow the choice made for that connection.</p>
              <p>Leads you add by hand start only when the consent box is ticked.</p>
            </HowThisWorks>
          </div>
          <StrategyEditor aiAnswersTexts={smsKnown ? smsEnabled : null} onShowTextingSwitch={showTextingSwitch} />
        </div>

        {/* The real org-wide guardrails, read by BOTH schedulers. The card
            that used to be here bound to the browser's demo store, so editing
            the contact hours changed nothing the engine ever saw. */}
        {/* The ids are link targets (OutreachPicker's "Change" links): /ai-settings#<id>. */}
        <div id="contact-window" className="scroll-mt-24 rounded-2xl transition-shadow">
          <ContactWindowCard blurb="These rules apply to every text and AI call in new-lead outreach and follow-up sequences. A step that falls outside the hours, days or limits waits. It is not skipped." />
        </div>

        <div id="contact-countries" className="scroll-mt-24 rounded-2xl transition-shadow">
          <ContactCountriesCard />
        </div>

        <div id="call-capacity" className="scroll-mt-24 rounded-2xl transition-shadow">
          <CallCapacityCard onSaved={setCallLimit} />
        </div>

        <div id="call-pacing" className="scroll-mt-24 rounded-2xl transition-shadow">
          <CallPacingCard limit={callLimit} />
        </div>
        </section>

        <section role="tabpanel" aria-label={TAB_LABEL.voice} className={tab === 'voice' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="voice" />
        {/* Voice & Call Behavior */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sliders className="w-4 h-4 text-emerald-400" />
            Voice &amp; Call Behavior
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="md:col-span-2">
              <label className="block text-slate-300 font-semibold mb-1">
                Voice <span className="text-slate-500 font-normal">— used on calls and voicemail</span>
              </label>
              <VoicePicker
                voices={voices}
                value={voice}
                unsaved={savedRest !== null && savedRest.voice !== voice}
                onChange={setVoice}
                loading={voicesLoading}
                onShowAdvanced={showCustomVoice}
                onPreviewFailed={() => void listVoices().then(setVoices).catch(() => undefined)}
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Speaking Pace ({voiceSpeed.toFixed(2)}×)</label>
              <input
                type="range" min={0.5} max={2} step={0.05}
                value={voiceSpeed}
                onChange={(e) => setVoiceSpeed(Number(e.target.value))}
                className="w-full accent-emerald-500"
              />
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">Background Sound</label>
              <select
                value={backgroundAudio}
                onChange={(e) => setBackgroundAudio(e.target.value)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500 capitalize"
              >
                {BACKGROUND_AUDIO_OPTIONS.map((o) => (
                  <option key={o} value={o}>{o.replace('_', ' ')}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor={AGENT_FIELD.maxCallMins} className="block text-slate-300 font-semibold mb-1">Max Call Length (minutes)</label>
              <input
                id={AGENT_FIELD.maxCallMins}
                type="number" min={1} max={120}
                value={maxCallMins}
                onChange={(e) => setMaxCallMins(Number(e.target.value))}
                className="w-32 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            {/* Each switch with its own hint under it, and the words the lead hears (V6 V7 V8). */}
            <div className="md:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-4">
              {[
                {
                  label: 'Record calls',
                  on: recordCalls,
                  set: setRecordCalls,
                  hint: <>When on, each call is recorded and the lead first hears: “Just so you know, this call is recorded for quality and training.” Transcripts are made from the recording.</>,
                },
                {
                  label: 'Let the lead interrupt the AI',
                  on: allowInterruptions,
                  set: setAllowInterruptions,
                  hint: <>When on, the AI stops talking as soon as the lead speaks.</>,
                },
                {
                  label: 'Say how to opt out',
                  on: optOutNotice,
                  set: setOptOutNotice,
                  hint: <>When on, the AI says with its greeting, before the greeting’s closing question: “If you’d rather we didn’t call, just say so and we’ll stop.” At the end of a voicemail it says: “If you’d rather we didn’t call, text STOP to this number.”</>,
                },
                {
                  label: 'Say our phone number',
                  on: numberNotice,
                  set: setNumberNotice,
                  hint: <>When on, the AI says with its greeting, before the greeting’s closing question, and at the end of voicemails: “You can reach {officeName} at {status.fromNumber ? prettyNumber(status.fromNumber) : 'your number'}.”</>,
                },
              ].map(({ label, on, set, hint }) => (
                <div key={label}>
                  <button type="button" role="switch" aria-checked={on} onClick={() => set(!on)} className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <span className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                    <span className="font-semibold">{label}</span>
                  </button>
                  <p className="text-xs text-slate-500 mt-1">{hint}</p>
                </div>
              ))}
              <p className="md:col-span-2 text-xs text-slate-500">Ask your lawyer which of the two notices your area requires.</p>
            </div>
          </div>
        </div>

        {/* Call Quality & Reliability — the settings that decide whether a call
            is worth having at all, rather than how it sounds. */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-sky-400" />
            Call Quality &amp; Reliability
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Background Noise Removal</label>
              <select
                value={noiseSuppression}
                onChange={(e) => setNoiseSuppression(e.target.value as NoiseSuppression)}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500"
              >
                {NOISE_SUPPRESSION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
              <span className="text-xs text-slate-500 mt-1 block">
                Strips road and office noise from the lead's side before the AI hears it.
              </span>
            </div>

            <div>
              <label htmlFor={AGENT_FIELD.fallback} className="block text-slate-300 font-semibold mb-1">
                If the AI stops working, send the call to
              </label>
              <input
                id={AGENT_FIELD.fallback}
                type="tel"
                value={fallbackDestination}
                onChange={(e) => setFallbackDestination(e.target.value)}
                placeholder="e.g. +1 512 555 0147"
                onBlur={() => setFallbackTouched(true)}
                aria-invalid={fallbackTouched && fallbackDestinationError(fallbackDestination) ? true : undefined}
                className={`w-full bg-slate-950 border rounded-xl px-3.5 py-2 text-white font-mono focus:outline-none focus:border-emerald-500 ${
                  fallbackTouched && fallbackDestinationError(fallbackDestination) ? 'border-rose-500/70' : 'border-slate-800'
                }`}
              />
              {fallbackTouched && fallbackDestinationError(fallbackDestination) && (
                <span role="alert" className="text-xs text-rose-400 mt-1 block">{fallbackDestinationError(fallbackDestination)}</span>
              )}
              <span className="text-xs text-slate-500 mt-1 block">
                A phone number with the country code, for example +1 512 555 0147 (a SIP address also works). Leave empty to end the call.
              </span>
            </div>

            <div>
              <label htmlFor={AGENT_FIELD.idleReply} className="block text-slate-300 font-semibold mb-1">
                Check in after silence (seconds)
              </label>
              <input
                id={AGENT_FIELD.idleReply}
                type="number" min={0} max={120}
                value={userIdleReplySecs}
                onChange={(e) => setUserIdleReplySecs(Number(e.target.value))}
                className="w-32 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500"
              />
              <span className="text-xs text-slate-500 mt-1 block">
                How long the AI waits before asking "are you still there?".
              </span>
            </div>

            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Interruption sensitivity:
                <span className="text-slate-500 font-normal ml-1">
                  {interruptThreshold == null ? 'automatic' : `set by hand (${interruptThreshold.toFixed(2)})`}
                </span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="range" min={0} max={1} step={0.05}
                  value={interruptThreshold ?? 0.5}
                  onChange={(e) => setInterruptThreshold(Number(e.target.value))}
                  disabled={interruptThreshold == null}
                  className="flex-1 accent-emerald-500 disabled:opacity-40"
                />
                <Button variant="link" onClick={() => setInterruptThreshold(interruptThreshold == null ? 0.5 : null)}>
                  {interruptThreshold == null ? 'Set by hand' : 'Switch to automatic'}
                </Button>
              </div>
              <span className="text-xs text-slate-500 mt-1 block">
                Higher = the AI waits until it is sure the lead is really speaking before it stops talking. Raise it if the AI
                stops at every "mm-hmm".
              </span>
            </div>

            <div className="md:col-span-2 flex flex-wrap items-center gap-x-6 gap-y-3 pt-1">
              {[
                {
                  label: 'Let callers interrupt the greeting',
                  on: !disableGreetingInterruption,
                  set: (v: boolean) => setDisableGreetingInterruption(!v),
                  hint: '',
                },
                {
                  label: 'Ignore keypad presses',
                  on: disableDtmf,
                  set: setDisableDtmf,
                  hint: '',
                },
              ].map(({ label, on, set, hint }) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => set(!on)}
                  title={hint}
                  className="flex items-center gap-2 text-slate-300 cursor-pointer"
                >
                  <span className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                  <span className="font-semibold">{label}</span>
                </button>
              ))}
            </div>

            <p className="md:col-span-2 text-xs text-slate-500 flex items-center gap-1.5">
              <Voicemail className="w-3.5 h-3.5" />
              Answering machines and voicemail are set in the Voicemail card below.
            </p>
          </div>
        </div>

        <div id="voicemail" className="scroll-mt-24 rounded-2xl transition-shadow">
          <VoicemailCard />
        </div>

        {/* The fine-tuning most people never touch, folded away. */}
        <div className="bg-slate-900/60 border border-slate-800 rounded-2xl shadow-xl">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
            className="w-full px-5 py-4 flex items-center justify-between gap-3 text-left cursor-pointer"
          >
            <span>
              <span className="text-sm font-bold text-white flex items-center gap-2">
                <Sliders className="w-4 h-4 text-fuchsia-400" /> Advanced voice &amp; transcription
              </span>
              <span className="text-2xs text-slate-500 block mt-0.5">Custom voice ID, voice clarity, expressiveness, speech-to-text model and turn timing.</span>
            </span>
            <ChevronDown className={`w-4 h-4 text-slate-400 shrink-0 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
          </button>
          <div className={showAdvanced ? 'px-5 pb-5 space-y-6' : 'hidden'}>
            <p className="text-xs text-slate-400">Leave these as they are unless support asks you to change them.</p>
        {/* Advanced Voice */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-fuchsia-400" />
            Advanced Voice
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div className="md:col-span-2">
              <label htmlFor="custom-voice-id" className="block text-slate-300 font-semibold mb-1">
                Custom voice ID <span className="text-slate-500 font-normal">— only if you have your own voice from your voice provider</span>
              </label>
              <input
                id="custom-voice-id"
                type="text"
                value={voice}
                onChange={(e) => setVoice(e.target.value)}
                placeholder="e.g. ElevenLabs.eleven_multilingual_v2.<voice id>"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white font-mono focus:outline-none focus:border-emerald-500"
              />
              <p className="text-2xs text-slate-500 mt-1">
                Custom voices are not tested on voicemail. If yours can't be used there, voicemail messages use a standard voice instead.
              </p>
            </div>
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Similarity / Clarity ({similarityBoost.toFixed(2)})</label>
              <input type="range" min={0} max={1} step={0.05} value={similarityBoost} onChange={(e) => setSimilarityBoost(Number(e.target.value))} className="w-full accent-emerald-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Style / Expressiveness ({style.toFixed(2)})</label>
              <input type="range" min={0} max={1} step={0.05} value={style} onChange={(e) => setStyle(Number(e.target.value))} className="w-full accent-emerald-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Language Boost</label>
              <select value={languageBoost} onChange={(e) => setLanguageBoost(e.target.value)} className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500">
                {LANGUAGE_BOOST_OPTIONS.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor={AGENT_FIELD.idleTimeout} className="block text-slate-300 font-semibold mb-1">End the call after this many seconds of silence (0 = never)</label>
              <input id={AGENT_FIELD.idleTimeout} type="number" min={0} max={120} value={userIdleSecs} onChange={(e) => setUserIdleSecs(Number(e.target.value))} className="w-32 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500" />
            </div>
            <div className="flex items-end gap-6 md:col-span-2">
              {[
                { label: 'Speaker Boost', on: useSpeakerBoost, set: setUseSpeakerBoost },
                { label: 'Expressive Mode', on: expressiveMode, set: setExpressiveMode },
              ].map(({ label, on, set }) => (
                <button key={label} type="button" onClick={() => set(!on)} className="flex items-center gap-2 text-slate-300">
                  <span className={`w-9 h-5 rounded-full transition-colors relative ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                    <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                  </span>
                  <span className="font-semibold">{label}</span>
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Transcription / STT */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-cyan-400" />
            Transcription (Speech-to-Text)
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
            <div>
              <label className="block text-slate-300 font-semibold mb-1">STT Model</label>
              <input value={sttModel} onChange={(e) => setSttModel(e.target.value)} placeholder="deepgram/flux" className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white font-mono focus:outline-none focus:border-emerald-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Language</label>
              <input value={sttLanguage} onChange={(e) => setSttLanguage(e.target.value)} placeholder="en" className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500" />
            </div>
            <div>
              <label className="block text-slate-300 font-semibold mb-1">End-of-turn Sensitivity ({eotThreshold.toFixed(2)})</label>
              <input type="range" min={0} max={1} step={0.05} value={eotThreshold} onChange={(e) => setEotThreshold(Number(e.target.value))} className="w-full accent-emerald-500" />
            </div>
            <div>
              <label htmlFor={AGENT_FIELD.eotTimeout} className="block text-slate-300 font-semibold mb-1">End-of-turn Timeout (ms)</label>
              <input id={AGENT_FIELD.eotTimeout} type="number" min={500} max={15000} step={100} value={eotTimeoutMs} onChange={(e) => setEotTimeoutMs(Number(e.target.value))} className="w-40 bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white focus:outline-none focus:border-emerald-500" />
            </div>
          </div>
        </div>
          </div>
        </div>
        </section>

        <section role="tabpanel" aria-label={TAB_LABEL.qualify} className={tab === 'qualify' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="qualify" />
        <div id="qualification-questions" className="scroll-mt-24 rounded-2xl transition-shadow">
          <QualificationQuestionsCard />
        </div>

        <LeadTemperatureCard />

        {/* Keyed on the AI in use: after a switch the card reads its status again. */}
        <InCallBookingCard key={status?.assistantId ?? 'none'} onStatus={setBookingOn} onToggled={() => syncSection(BOOKING_SECTION)} />

        <CallToolsCard />

        <LiveTransferCard />
        </section>

        <section role="tabpanel" aria-label={TAB_LABEL.data} className={tab === 'data' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="data" />
        {/* Channels & Data */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <MessageSquare className="w-4 h-4 text-emerald-400" />
            Texting
          </h3>

          <div className="space-y-4 text-xs">
            <div className="space-y-3">
              {[
                {
                  id: 'texting',
                  label: smsBusy ? 'Updating…' : 'Let the AI answer texts from leads',
                  instant: true,
                  on: smsEnabled,
                  set: (next: boolean) => void toggleSms(next),
                  disabled: smsBusy,
                  // Checked in inbound-sms.service.ts: with it off the text is stored, the lead's outreach and
                  // follow-ups pause, and the only notice is the Slack reply alert.
                  hint: 'On: the AI replies to a lead’s text right away. Off: the text is saved in Chat History, outreach to that lead pauses, and nobody replies until a person does.',
                  more: (
                    <HowThisWorks>
                      <p>With this off, your office is told about a reply only in Slack, and only if Slack is connected with its reply alert on. Otherwise check Chat History.</p>
                      <p>A lead who texts STOP, or asks to stop in their own words, is taken off outreach either way.</p>
                    </HowThisWorks>
                  ),
                },
                {
                  id: undefined,
                  label: 'Keep call and chat records at Telnyx',
                  instant: false,
                  on: dataRetention,
                  set: setDataRetention,
                  disabled: false,
                  hint: 'On: Telnyx keeps the record of each call and text chat. Leave it on unless support asks you to turn it off. Saved with Save changes.',
                  more: null,
                },
              ].map(({ id, label, instant, on, set, disabled, hint, more }) => (
                <div key={id ?? label} id={id} className="space-y-1 rounded-lg scroll-mt-24 transition-shadow">
                  <button
                    type="button"
                    onClick={() => set(!on)}
                    disabled={disabled}
                    role="switch"
                    aria-checked={on}
                    className="flex items-center gap-2 text-slate-300 text-left cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  >
                    <span className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${on ? 'bg-emerald-600' : 'bg-slate-700'}`}>
                      <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent transition-all ${on ? 'left-[18px]' : 'left-0.5'}`} />
                    </span>
                    <span className="font-semibold">{label}</span>
                  </button>
                  {instant && <SavesRightAway className="ml-2" />}
                  {hint && <p className="text-slate-500 leading-relaxed">{hint}</p>}
                  {more}
                </div>
              ))}
            </div>

            <div>
              <label htmlFor={AGENT_FIELD.variablesUrl} className="block text-slate-300 font-semibold mb-1">
                For developers: get lead details from your own web address
                <span className="text-slate-500 font-normal ml-1">— optional</span>
              </label>
              <input
                id={AGENT_FIELD.variablesUrl}
                type="url"
                value={dynamicVarsWebhook}
                onChange={(e) => setDynamicVarsWebhook(e.target.value)}
                disabled={smsEnabled}
                placeholder="https://your-portal.com/api/assistant/context"
                className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2 text-white font-mono focus:outline-none focus:border-emerald-500 disabled:opacity-60"
              />
              <span className="text-xs text-slate-500 mt-1 block">
                {smsEnabled
                  ? 'RealtyVA uses this while the AI answers texts: it gives the AI the lead’s details and the text they are replying to. It cannot be changed while the AI answers texts.'
                  : 'Called as each conversation starts, to pull the newest details rather than whatever was true when the call was scheduled. The lead’s own fields are already sent without this.'}
              </span>
            </div>
          </div>
        </div>

        {/* Tools / Workflows — created, edited and tested here. */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <div className="flex items-start justify-between gap-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Sliders className="w-4 h-4 text-amber-400" />
              Tools <span className="text-xs text-slate-500 font-normal">— what the AI can do during a call</span>
            </h3>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setEditingTool(null);
                setToolModalOpen(true);
              }}
              disabled={toolBusy}
              icon={<Plus />}
            >
              Add tool
            </Button>
          </div>

          <div className="space-y-2 text-xs">
            {tools.length === 0 && (
              <p className="text-slate-500">
                No extra tools. The AI can already end a call, and it can book callbacks, book meetings and transfer calls when
                those are turned on.
              </p>
            )}
            {tools.map((t, i) => {
              // A tool the app put there itself (callbacks, booking, live transfer, knowledge, hang up):
              // it is turned on and off by its own switch, so it has no delete button here.
              const owner = appToolOwner(t);
              return (
              <div key={t.id ?? i} className="p-3 bg-slate-950/60 rounded-xl border border-slate-800 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <span className="font-semibold text-slate-200 flex items-center gap-1.5">
                    {toolLabel(t)}
                    {owner && (
                      <span
                        className="text-2xs uppercase font-mono tracking-wide text-slate-400 bg-slate-900 border border-slate-700 rounded px-1 py-0.5 flex items-center gap-1"
                        title={APP_TOOL_MANAGED_BY[owner]}
                      >
                        <Lock className="w-2.5 h-2.5" /> built in
                      </span>
                    )}
                    {t.shared && !owner && (
                      <span
                        className="text-2xs uppercase font-mono tracking-wide text-sky-400 bg-sky-950/50 border border-sky-800/50 rounded px-1 py-0.5 flex items-center gap-1"
                        title="Shared across your agents. Edit it in the provider console; removing it here only detaches it."
                      >
                        <Lock className="w-2.5 h-2.5" /> shared
                      </span>
                    )}
                  </span>
                  {t.type === 'transfer' && (
                    <span className="text-slate-500 block mt-0.5">
                      Targets: {(t.transfer?.targets || []).map((x: any) => x.name || x.to).join(', ')}
                    </span>
                  )}
                  {t.type === 'webhook' && (
                    <span className="text-slate-500 block mt-0.5 font-mono break-all">
                      {t.webhook?.method ?? 'POST'} {t.webhook?.url}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {/* A shared tool is edited where it lives, not here: this
                      agent is one of several using it. */}
                  {!t.shared && owner !== 'knowledge' && (
                    <IconButton
                      size="sm"
                      className="hover:text-emerald-300!"
                      onClick={() => {
                        setEditingTool(t);
                        setToolModalOpen(true);
                      }}
                      disabled={toolBusy}
                      aria-label={`Edit ${toolLabel(t)}`}
                      icon={<Pencil />}
                    />
                  )}
                  {!owner && (
                    <IconButton
                      size="sm"
                      className="hover:text-rose-300!"
                      onClick={() => removeTool(t)}
                      disabled={toolBusy}
                      aria-label={`Remove ${toolLabel(t)}`}
                      icon={<Trash2 />}
                    />
                  )}
                </div>
              </div>
              );
            })}
            {tools.some((t) => appToolOwner(t)) && (
              <p className="text-slate-500">
                Built-in tools are added by the app, so they have no delete button. Each belongs to a setting: Callbacks and
                outcomes, Live transfer to an agent, In-call booking or Knowledge.
              </p>
            )}
          </div>

          <p className="text-xs text-slate-500">
            Tools are saved as soon as you add or change one. You do not need Save changes.
          </p>
        </div>

        <div id="knowledge" className="scroll-mt-24">
          <KnowledgeCard onChanged={refreshAfterKnowledge} />
        </div>

        {/* Dynamic Variables */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-4 shadow-xl">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Building2 className="w-4 h-4 text-cyan-400" />
              Fixed details <span className="text-xs text-slate-500 font-normal">— the same on every call, used as {'{{name}}'} in your instructions</span>
            </h3>
            <Button variant="link" onClick={addVar} icon={<Plus />}>Add a detail</Button>
          </div>

          <div className="space-y-2 text-xs">
            {dynamicVars.length === 0 && (
              <p className="text-slate-500">
                No fixed details yet. For example <span className="font-mono text-slate-400">office_hours</span> = Mon–Sat 10am–7pm. Then write{' '}
                <span className="font-mono text-slate-400">{'{{office_hours}}'}</span> in your instructions.
              </p>
            )}
            {dynamicVars.map((v, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <input
                  value={v.key}
                  onChange={(e) => setVar(i, { key: e.target.value })}
                  placeholder="company_name"
                  className="w-28 sm:w-48 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white font-mono focus:outline-none focus:border-emerald-500"
                />
                <input
                  value={v.value}
                  onChange={(e) => setVar(i, { value: e.target.value })}
                  placeholder="Austin Home Advisors"
                  className="flex-1 min-w-24 bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-white focus:outline-none focus:border-emerald-500"
                />
                <IconButton size="sm" className="hover:text-rose-300!" onClick={() => removeVar(i)} aria-label="Remove variable" icon={<X />} />
                {LEAD_VARIABLES.some((l) => l.name === v.key.trim()) && (
                  <span className="text-[11px] text-amber-300 shrink-0" title="The app sends this lead's own value on every call and chat">
                    Replaced per lead on every call
                  </span>
                )}
              </div>
            ))}
          </div>

          <p className="border-t border-slate-800 pt-3 text-xs text-slate-500">
            The lead's own details and memory (<span className="font-mono text-slate-400">{'{{firstName}}'}</span>,{' '}
            <span className="font-mono text-slate-400">{'{{knownInfo}}'}</span>,{' '}
            <span className="font-mono text-slate-400">{'{{questionsToAsk}}'}</span>…) are filled for each lead on every call and
            chat. Add them from "Insert lead details" under the instructions; they are not set here.
          </p>
        </div>

        {/* Post-Call Processing */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-3 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            Post-Call Processing
          </h3>
          <p className="text-xs text-slate-400">
            When on, the AI can run its tools after a call ends, for example to log notes from the conversation. Lead
            scoring does not depend on this: calls with a conversation are scored either way. Saved with Save changes.
          </p>
          <button type="button" role="switch" aria-checked={postCall} onClick={() => setPostCall(!postCall)} className="flex items-center gap-2 text-slate-300 text-xs cursor-pointer">
            <span className={`w-9 h-5 rounded-full transition-colors relative ${postCall ? 'bg-emerald-600' : 'bg-slate-700'}`}>
              <span className={`absolute top-0.5 w-4 h-4 rounded-full bg-on-accent transition-all ${postCall ? 'left-[18px]' : 'left-0.5'}`} />
            </span>
            <span className="font-semibold">Let tools run after the call ends</span>
          </button>
        </div>

        <TakeoverGreetingCard />
        </section>

        <section role="tabpanel" aria-label={TAB_LABEL.compliance} className={tab === 'compliance' ? 'space-y-6' : 'hidden'}>
          <TabIntro tab="compliance" />
        <BusinessDetailsCard />

        {/* Statements of behaviour, not settings — nothing here is editable. */}
        <div className="bg-slate-900/90 border border-slate-800 rounded-2xl p-5 space-y-3 shadow-xl">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Compliance
          </h3>
          <div className="p-2.5 bg-slate-950 rounded-lg border border-slate-800 text-xs text-slate-300 space-y-1">
            <div className="text-emerald-400 font-semibold">Opt-outs work at once.</div>
            <p className="text-slate-400">
              When a lead texts STOP, or asks to stop in any clear words ("stop texting me", "opt out", "ARRÊT"), that phone
              number is marked do-not-contact on every lead that has it. All planned texts and calls to it are cancelled, in
              new-lead outreach and in every follow-up sequence. A lead who texts HELP gets your business details and how to
              stop. The first text to a number, and every outreach text to a Canadian number, names your office and says
              "Reply STOP to opt out".
            </p>
          </div>
          <div className="p-3 bg-slate-950/60 rounded-xl border border-slate-800 text-xs text-slate-400 space-y-1">
            <span className="font-semibold text-slate-200">Safety lines in your instructions</span>
            <p>
              Your starting instructions tell the AI: never give legal advice, never guarantee mortgage approval, and hand
              over to a person when unsure. They exist only in your instructions. If you edit the instructions on the
              Assistant &amp; prompt tab, keep these lines.
            </p>
          </div>
        </div>
        </section>

        {/* In reach on the tabs it saves (BAR_TABS), and on any tab while their edits are unsaved. */}
        {/* Flush with the window bottom. The note starts the bar and Save ends it, in line with the cards
            above: this page has no assistant button in the corner (AppShell NO_CORNER_BUTTON), so nothing sits on Save. */}
        {(BAR_TABS.has(tab) || dirty) && (
        <div className="sticky bottom-0 z-20 -mx-6 px-6 py-3 bg-slate-950/90 backdrop-blur border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-3">
          <p className="text-2xs text-slate-400 flex-1 min-w-[200px] leading-relaxed">
            Saves the {TAB_LABEL.agent}, {TAB_LABEL.voice} and {TAB_LABEL.data} tabs to your live AI assistant. Cards with their own
            Save button save on their own.
          </p>
          {/* One group, so Save ends the bar on a phone too, where the note takes a line of its own. */}
          <div className="ml-auto flex items-center gap-3">
            {dirty && !deploying && (
              <span className="text-2xs font-semibold text-amber-300 flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" /> Unsaved changes
              </span>
            )}
            <Button
              size="lg"
              onClick={() => void handleSave()}
              loading={deploying}
              disabled={!agentReady}
              title={agentReady ? undefined : agentLoading ? 'Loading your AI assistant…' : 'Your AI assistant did not load. Reload it first.'}
              icon={<Save />}
            >
              {deploying ? 'Saving…' : 'Save changes'}
            </Button>
          </div>
        </div>
        )}

      </div>
      )}

      {/* Kept out of the settings above: the modal saves through its own endpoint. */}
      {toolModalOpen && (
        <ToolEditorModal
          tool={editingTool}
          onClose={() => { setToolModalOpen(false); setEditingTool(null); }}
          onSave={saveTool}
        />
      )}

    </div>
  );
};
