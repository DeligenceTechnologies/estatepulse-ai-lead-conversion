import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ipKeyGenerator } from 'express-rate-limit';
import areaRegions from '@/common/data/nanp-regions.json';
import { AppError } from '@/common/errors/app-error';
import { RedisService } from '@/common/service/redis.service';
import { verifyTelnyxSignature } from '@/common/utils/crypto';
import type { DemoCallEnv } from '@/common/utils/interface';
import { ASSISTANT_MODELS, DEFAULT_TEMPLATE, HANGUP_TOOL } from '@/telnyx/assistant.service';
import { normalizePhone } from '@/telnyx/phone';
import { safeName } from '@/telnyx/lead-data';
import { withQualificationSection } from '@/telnyx/qualification';
import { TELNYX_API, telnyx } from '@/telnyx/telnyx-api';
import type { DemoCallDto } from './demo-call.dto';
import { DemoScenarioService } from './demo-scenario.service';
import {
  DEFAULT_SCENARIOS,
  DEFAULT_SCENARIO_SLUG,
  SLUG_PATTERN,
  demoAssistantOverrides,
  demoGreeting,
  demoVariables,
  toPublic,
  type DemoScenarioRecord,
  type PublicDemoScenario,
  DEMO_VOICE,
} from './demo-scenarios';
import { DemoToolsService } from './demo-tools.service';
import { DemoCallLogService, type DemoRefusal, type DemoVisitor } from './demo-call-log.service';
import { DemoTranscriptService } from './demo-transcript.service';

const DAY_SECS = 86_400;
const UNAVAILABLE = 'The demo call is not available right now. Please try again later.';
const BAD_NAME = 'Enter just your first name, in letters.';
const BAD_COMPANY = 'Enter just your company’s name, or leave it empty.';
const NOT_NANP = 'The demo can call US and Canadian numbers only.';
const CAPTCHA_FAILED = 'Please complete the check above the button, then try again.';
const NO_SCENARIO = 'That demo is not available right now. Please pick another one.';
/** Longest a demo call may last; Telnyx hangs up at this point (its default is 4 hours). */
const MAX_CALL_SECS = 600;
const TURNSTILE_VERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** Canadian area codes shared by more than one province or territory, so not in nanp-regions.json. */
const SHARED_CANADIAN_AREAS = new Set(['782', '867', '902']);
const ASSISTANT_KEY = 'demo-call:assistant-id';
/** The brokerage the AI calls for, in the greeting and its role, when the visitor names no company. */
const BRAND = 'RealtyVA';
/**
 * Words that would make a call to a stranger sound like a bank, a tax office, a court or the police.
 * The AI says the company name aloud, so these are refused (demoCompany).
 */
const NOT_A_COMPANY =
  /\b(bank|banking|police|sheriff|court|courts|government|irs|cra|fbi|tax|taxes|fraud|immigration|medicare|social security|warrant|collections?)\b/i;

export interface DemoCallEvent {
  data?: {
    event_type?: string;
    occurred_at?: string;
    payload?: { call_control_id?: string; client_state?: string; hangup_cause?: string };
  };
}

interface DemoState {
  demo: 1;
  firstName: string;
  /** The visitor's company, said as the brokerage; absent means RealtyVA. */
  company?: string;
  /** The scenario's slug; absent (a call placed before scenarios) means buyer qualification. */
  scenario?: string;
  /** Our demo_call_requests row, so the call's events update it. Absent when history is off or was not saved. */
  rid?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A limit or check that refused the request, with the reason kept in the demo's history. */
class DemoRefused extends AppError {
  constructor(
    readonly reason: DemoRefusal,
    code: 'RATE_LIMITED' | 'VALIDATION_ERROR' | 'UPSTREAM_ERROR',
    message: string,
    details?: { path: string; message: string }[],
  ) {
    super(code, message, details);
  }
}

/**
 * The homepage's "Call me now". Runs entirely on RealtyVA's own Telnyx account from the environment
 * (DEMO_TELNYX_*): no organization and no lead; Redis holds the rate limits and the live call's
 * tool session. The visitor picks a scenario (demo_scenarios: DemoScenarioService); every scenario
 * rings from the same number with the same assistant, and only that call's greeting, instructions
 * and tools change (demoAssistantOverrides, handed to ai_assistant_start). The tools answer at
 * /demo-call/tools (DemoToolsService).
 *
 * Guards, because anyone on the internet can ask for a call to any number:
 *  - the first name the AI says aloud is letters only (safeName), and the company name is a short name
 *    that cannot sound like a bank or the police (demoCompany), so neither can carry a message;
 *  - Cloudflare Turnstile must pass (TURNSTILE_SECRET_KEY; required in production);
 *  - only the country codes in DEMO_CALL_COUNTRIES, and for +1 only US and Canadian area codes,
 *    never the Caribbean, toll-free or premium ones that share +1;
 *  - Redis limits: tries per visitor an hour (IPv6 per /56) and calls per number a day (each off
 *    at 0), then a daily total for the site, counted last so a refused try never uses it up;
 *  - each call ends after MAX_CALL_SECS.
 *
 * Every request, refused or dialed, is also written to demo_call_requests (DemoCallLogService) for
 * the admin console; that bookkeeping can never fail a request. After an answered call, what was said
 * is saved too (DemoTranscriptService).
 */
@Injectable()
export class DemoCallService {
  private readonly logger = new Logger(DemoCallService.name);
  private connectionId: string | null = null;
  private creatingAssistant: Promise<string> | null = null;
  /** The assistant whose voice was brought in line with DEMO_VOICE in this process. */
  private voiceSynced: string | null = null;

  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService<DemoCallEnv, true>,
    private readonly scenarios: DemoScenarioService,
    private readonly tools: DemoToolsService,
    @Optional() private readonly history?: DemoCallLogService,
    @Optional() private readonly transcripts?: DemoTranscriptService,
  ) {}

  /** The scenarios the homepage form offers, in order; the first is its default. */
  async listScenarios(): Promise<PublicDemoScenario[]> {
    return (await this.scenarios.list()).map(toPublic);
  }

  async request(dto: DemoCallDto, ip: string | undefined): Promise<void> {
    const visitor: DemoVisitor = { firstName: dto.firstName, lastName: dto.lastName, company: dto.company, email: dto.email, phone: dto.phone, ip };
    try {
      await this.dial(dto, ip, visitor);
    } catch (error) {
      if (error instanceof DemoRefused) await this.history?.refused(error.reason, visitor);
      throw error;
    }
  }

  private async dial(dto: DemoCallDto, ip: string | undefined, visitor: DemoVisitor): Promise<void> {
    // A bot filled the hidden field: it is told it worked and nothing is dialed.
    if (dto.website) {
      await this.history?.refused('bot', visitor);
      return;
    }

    const env = this.env();
    if (!env) throw new DemoRefused('unavailable', 'UPSTREAM_ERROR', UNAVAILABLE);

    const firstName = demoName(dto.firstName);
    if (!firstName) throw invalid('invalid_name', 'firstName', BAD_NAME);
    const company = dto.company ? demoCompany(dto.company) : '';
    if (dto.company && !company) throw invalid('invalid_company', 'company', BAD_COMPANY);
    if (dto.scenario && !SLUG_PATTERN.test(dto.scenario)) throw invalid('invalid_scenario', 'scenario', NO_SCENARIO);
    // No scenario (an older form) means the first one the form offers.
    const scenario = await this.scenarios.find(dto.scenario);
    if (!scenario) throw invalid('invalid_scenario', 'scenario', NO_SCENARIO);

    const phone = normalizePhone(dto.phone);
    const digits = phone.length - 1;
    if (digits < 8 || digits > 15) throw invalid('invalid_phone', 'phone', 'That phone number does not look right. Include the country code.');
    visitor.phone = phone;
    const countries = this.config
      .get('DEMO_CALL_COUNTRIES', { infer: true })
      .split(',')
      .map((c) => normalizePhone(c.trim()))
      .filter(Boolean);
    if (!countries.some((code) => phone.startsWith(code))) {
      throw invalid('country', 'phone', `The demo can call numbers starting with ${countries.join(' or ')} for now.`);
    }
    if (phone.startsWith('+1') && !usOrCanada(phone)) throw invalid('country', 'phone', NOT_NANP);

    // Before any limit is counted, so a bot cannot use up real visitors' tries.
    await this.checkCaptcha(dto.captchaToken, ip, env.captchaSecret);
    const dayKey = await this.claimLimits(phone, ip);

    const rid = (await this.history?.placing(visitor)) ?? null;
    try {
      // Ready before dialing, voice included, so the AI speaks the moment the call is answered.
      await this.syncVoice(env.apiKey, await this.assistantId(env.apiKey));
      const connectionId = await this.connection(env.apiKey, env.fromNumber);
      const state: DemoState = { demo: 1, firstName, ...(company ? { company } : {}), scenario: scenario.slug, ...(rid ? { rid } : {}) };
      const placed = await telnyx<{ data?: { call_control_id?: string } }>(env.apiKey, '/calls', {
        method: 'POST',
        body: JSON.stringify({
          connection_id: connectionId,
          to: phone,
          from: env.fromNumber,
          timeout_secs: 45,
          time_limit_secs: MAX_CALL_SECS,
          client_state: Buffer.from(JSON.stringify(state)).toString('base64'),
          webhook_url: `${env.publicUrl}/api/demo-call/events`,
        }),
      });
      this.logger.log(`Demo call placed to …${phone.slice(-4)} (${scenario.slug})`);
      await this.history?.dialed(rid, placed?.data?.call_control_id);
    } catch (error) {
      // Nothing was dialed: the number may try again, and the call does not count toward the day.
      await this.redis.client.decr(phoneKey(phone)).catch(() => undefined);
      await this.redis.client.decr(dayKey).catch(() => undefined);
      await this.history?.failed(rid);
      this.logger.error(`Demo call failed: ${(error as Error).message}`);
      throw new AppError('UPSTREAM_ERROR', UNAVAILABLE);
    }
  }

  /**
   * A call event from Telnyx. Acted on only with a valid signature for the demo account's key and our
   * own client_state; when the person answers, the AI assistant takes the call with the scenario's
   * greeting, instructions and tools for this call only.
   */
  async onEvent(body: DemoCallEvent, delivery: { signature?: string; timestamp?: string; rawBody?: Buffer }): Promise<void> {
    const env = this.env();
    if (!env) return;
    if (!verifyTelnyxSignature({ publicKey: env.publicKey, signature: delivery.signature, timestamp: delivery.timestamp, rawBody: delivery.rawBody })) {
      this.logger.warn('Demo call event failed signature verification: ignored');
      return;
    }
    const type = body.data?.event_type;
    const ccid = body.data?.payload?.call_control_id;
    const state = readState(body.data?.payload?.client_state);
    const at = eventTime(body.data?.occurred_at);
    if (type === 'call.hangup' && ccid && state) {
      await this.history?.ended({ id: state.rid, callControlId: ccid }, body.data?.payload?.hangup_cause, at);
      this.transcripts?.saveSoon({ id: state.rid, callControlId: ccid });
      return;
    }
    if (type !== 'call.answered' || !ccid || !state) return;
    // Written alongside starting the AI, so the person never waits on our bookkeeping.
    const recorded = this.history?.answered({ id: state.rid, callControlId: ccid }, at);

    const brokerage = state.company || BRAND;
    const scenario = await this.callScenario(state.scenario);
    const assistant = await this.assistantId(env.apiKey).catch((error: Error) => {
      this.logger.error(`Demo assistant unavailable: ${error.message}`);
      return null;
    });
    const token =
      assistant &&
      (await this.tools.open(scenario.slug, scenario.config, { firstName: state.firstName, brokerage, callControlId: ccid }).catch((error: Error) => {
        this.logger.error(`Demo call tools unavailable: ${error.message}`);
        return null;
      }));
    const started =
      assistant &&
      token &&
      (await this.action(env.apiKey, ccid, 'ai_assistant_start', {
        // The same assistant for every scenario: this call's script and tools replace the stored ones for this call only.
        assistant: { id: assistant, ...demoAssistantOverrides(scenario.config, `${env.publicUrl}/api/demo-call/tools/${token}`) },
        dynamic_variables: demoVariables(scenario.config, state.firstName, brokerage, scenario.label),
        greeting: demoGreeting(scenario.config, state.firstName, brokerage),
      }));
    // Nobody would ever speak: the person is not left on a silent line.
    if (!started) await this.action(env.apiKey, ccid, 'hangup', {});
    await recorded;
  }

  /**
   * The scenario the call was placed for. One disabled or removed since (seconds ago) still runs as
   * the form's default, and with the table unreadable, as the built-in buyer demo.
   */
  private async callScenario(slug: string | undefined): Promise<DemoScenarioRecord> {
    const found = (await this.scenarios.find(slug ?? DEFAULT_SCENARIO_SLUG)) ?? (await this.scenarios.find());
    return found ?? DEFAULT_SCENARIOS.find((s) => s.slug === DEFAULT_SCENARIO_SLUG)!;
  }

  /** The demo's settings, or null (and a log line saying what is wrong) when the demo cannot work. */
  private env(): { apiKey: string; fromNumber: string; publicKey: string; publicUrl: string; captchaSecret?: string } | null {
    const apiKey = this.config.get('DEMO_TELNYX_API_KEY', { infer: true })?.trim();
    const fromNumber = normalizePhone(this.config.get('DEMO_TELNYX_FROM_NUMBER', { infer: true }) ?? '');
    const publicKey = this.config.get('DEMO_TELNYX_PUBLIC_KEY', { infer: true })?.trim();
    const publicUrl = this.config.get('PUBLIC_API_URL', { infer: true })?.trim().replace(/\/+$/, '');
    const captchaSecret = this.config.get('TURNSTILE_SECRET_KEY', { infer: true })?.trim() || undefined;
    const production = this.config.get('NODE_ENV', { infer: true }) === 'production';
    const missing = [
      !apiKey && 'DEMO_TELNYX_API_KEY',
      !fromNumber && 'DEMO_TELNYX_FROM_NUMBER',
      !publicKey && 'DEMO_TELNYX_PUBLIC_KEY',
      !publicUrl && 'PUBLIC_API_URL',
      // A public form that rings any number needs a bot check in production.
      production && !captchaSecret && 'TURNSTILE_SECRET_KEY',
    ].filter(Boolean);
    if (missing.length || !apiKey || !publicKey || !publicUrl) {
      this.logger.warn(`Demo call unavailable: ${missing.join(', ')} not set in the backend .env`);
      return null;
    }
    // Telnyx tells us the person answered by calling PUBLIC_API_URL; on localhost that never arrives
    // and the person would hear silence, so nothing is dialed.
    if (/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(publicUrl)) {
      this.logger.warn(`Demo call unavailable: PUBLIC_API_URL is ${publicUrl}, which Telnyx cannot reach. Use a public URL (a tunnel when local).`);
      return null;
    }
    return { apiKey, fromNumber, publicKey, publicUrl, captchaSecret };
  }

  /** Cloudflare Turnstile: with a secret set, the form's token must check out. Fails closed when Cloudflare cannot be reached. */
  private async checkCaptcha(token: string | undefined, ip: string | undefined, secret: string | undefined): Promise<void> {
    if (!secret) return;
    if (!token) throw invalid('captcha', 'captchaToken', CAPTCHA_FAILED);
    let result: { success?: boolean; 'error-codes'?: string[] };
    try {
      const res = await fetch(TURNSTILE_VERIFY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, response: token, ...(ip ? { remoteip: ip } : {}) }),
        signal: AbortSignal.timeout(8000),
      });
      result = (await res.json()) as typeof result;
    } catch (error) {
      this.logger.error(`Turnstile check failed: ${(error as Error).message}`);
      throw new DemoRefused('captcha', 'UPSTREAM_ERROR', UNAVAILABLE);
    }
    if (!result.success) {
      this.logger.warn(`Turnstile refused a demo request: ${(result['error-codes'] ?? []).join(', ') || 'no reason given'}`);
      throw invalid('captcha', 'captchaToken', CAPTCHA_FAILED);
    }
  }

  /**
   * Counts this try against the limits, or throws. Per visitor and per number first; the site's daily
   * total last, so a refused try never uses up a call another visitor could have had. Returns the
   * daily key, to give the call back if dialing fails.
   */
  private async claimLimits(phone: string, ip: string | undefined): Promise<string> {
    const r = this.redis.client;
    const perIp = this.config.get('DEMO_CALL_PER_IP_PER_HOUR', { infer: true });
    if (ip && perIp > 0) {
      // IPv6 per /56, as the app's other limits: one home or phone holds a whole block of addresses.
      const key = `demo-call:ip:${ipKeyGenerator(ip)}`;
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, 3600);
      if (n > perIp) throw new DemoRefused('ip_limit', 'RATE_LIMITED', 'You have tried a few times already. Please wait an hour and try again.');
    }
    const perNumber = this.config.get('DEMO_CALL_PER_NUMBER_PER_DAY', { infer: true });
    if (perNumber > 0) {
      const key = phoneKey(phone);
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, DAY_SECS);
      if (n > perNumber) {
        const said = perNumber === 1 ? 'We already called this number today.' : `This number already had its ${perNumber} demo calls today.`;
        throw new DemoRefused('number_limit', 'RATE_LIMITED', `${said} Try again tomorrow.`);
      }
    }
    const dayKey = `demo-call:day:${new Date().toISOString().slice(0, 10)}`;
    const today = await r.incr(dayKey);
    if (today === 1) await r.expire(dayKey, DAY_SECS * 2);
    if (today > this.config.get('DEMO_CALL_DAILY_LIMIT', { infer: true })) {
      // This number was not called, so it may try again once the day's calls are back.
      if (perNumber > 0) await r.decr(phoneKey(phone)).catch(() => undefined);
      throw new DemoRefused('daily_limit', 'RATE_LIMITED', 'The demo has made all its calls for today. Please try again tomorrow.');
    }
    return dayKey;
  }

  /** The Voice API application that places the call: set in the environment, or the one the number is assigned to. */
  private async connection(apiKey: string, fromNumber: string): Promise<string> {
    const configured = this.config.get('DEMO_TELNYX_CONNECTION_ID', { infer: true });
    if (configured) return configured;
    if (this.connectionId) return this.connectionId;
    const res = await telnyx<{ data?: { connection_id?: string | null }[] }>(
      apiKey,
      `/phone_numbers?filter[phone_number]=${encodeURIComponent(fromNumber)}`,
    );
    const id = res.data?.[0]?.connection_id;
    if (!id) throw new Error(`${fromNumber} is not assigned to a Voice API application in Telnyx`);
    this.connectionId = String(id);
    return this.connectionId;
  }

  /** The demo's AI assistant: set in the environment, created earlier, or created now with the app's default script. */
  private async assistantId(apiKey: string): Promise<string> {
    const configured = this.config.get('DEMO_TELNYX_ASSISTANT_ID', { infer: true });
    if (configured) return configured;
    const saved = await this.redis.client.get(ASSISTANT_KEY);
    if (saved) return saved;
    this.creatingAssistant ??= this.createAssistant(apiKey).finally(() => {
      this.creatingAssistant = null;
    });
    return this.creatingAssistant;
  }

  /**
   * Gives an existing demo assistant the demo voice and speed, once per process. Done before dialing
   * (dial), never once the call is answered: the person would hear silence while Telnyx replies.
   * Best effort: if Telnyx refuses, the call still goes ahead in the assistant's current voice.
   */
  private async syncVoice(apiKey: string, id: string): Promise<void> {
    if (this.voiceSynced === id) return;
    try {
      const res = await fetch(`${TELNYX_API}/ai/assistants/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice_settings: DEMO_VOICE }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) throw new Error(`Telnyx ${res.status}: ${(await res.text()).slice(0, 200)}`);
      this.voiceSynced = id;
    } catch (error) {
      this.logger.warn(`Demo assistant voice not updated: ${(error as Error).message}`);
    }
  }

  private async createAssistant(apiKey: string): Promise<string> {
    let lastError = 'no model was available';
    for (const model of ASSISTANT_MODELS) {
      const res = await fetch(`${TELNYX_API}/ai/assistants`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'RealtyVA homepage demo',
          model,
          instructions: withQualificationSection(DEFAULT_TEMPLATE.instructions),
          greeting: DEFAULT_TEMPLATE.greeting,
          dynamic_variables: demoVariables(BUYER.config, 'there', BRAND, BUYER.label),
          voice_settings: DEMO_VOICE,
          tools: [HANGUP_TOOL],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: { id?: string }; id?: string };
        const id = json.data?.id ?? json.id;
        if (!id) throw new Error('Telnyx created the demo assistant but returned no id');
        await this.redis.client.set(ASSISTANT_KEY, id);
        // Created with the demo voice already: nothing for syncVoice to do.
        this.voiceSynced = id;
        this.logger.log(`Demo AI assistant created: ${id} (set DEMO_TELNYX_ASSISTANT_ID to keep it)`);
        return id;
      }
      lastError = `${res.status} ${await res.text()}`;
      if (!/not available for AI Assistants|10027/i.test(lastError)) break;
    }
    throw new Error(`Could not create the demo assistant: ${lastError}`);
  }

  private async action(apiKey: string, ccid: string, name: string, body: object): Promise<boolean> {
    try {
      const res = await fetch(`${TELNYX_API}/calls/${encodeURIComponent(ccid)}/actions/${name}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok) this.logger.warn(`Demo ${name}: ${res.status} ${await res.text()}`);
      return res.ok;
    } catch (error) {
      this.logger.warn(`Demo ${name}: ${(error as Error).message}`);
      return false;
    }
  }
}

/** The built-in buyer demo: what the stored assistant is created with (each call replaces it with its own scenario). */
const BUYER = DEFAULT_SCENARIOS.find((s) => s.slug === DEFAULT_SCENARIO_SLUG)!;

function readState(raw: string | undefined): DemoState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Partial<DemoState>;
    if (s.demo !== 1 || typeof s.firstName !== 'string') return null;
    // Checked again here: both are about to be said aloud.
    const company = demoCompany(s.company);
    const scenario = typeof s.scenario === 'string' && SLUG_PATTERN.test(s.scenario) ? s.scenario : undefined;
    const rid = typeof s.rid === 'string' && UUID.test(s.rid) ? s.rid : undefined;
    return { demo: 1, firstName: demoName(s.firstName) || 'there', ...(company ? { company } : {}), ...(scenario ? { scenario } : {}), ...(rid ? { rid } : {}) };
  } catch {
    return null;
  }
}

function phoneKey(phone: string): string {
  return `demo-call:phone:${phone}`;
}

/**
 * The first name the AI will say, or '' when it is not one. Stricter than a lead's name (safeName):
 * at most two words and nothing shaped like a web address, so a stranger's phone never hears a
 * phrase like "your account is locked" or "visit evil.com".
 */
function demoName(raw: unknown): string {
  const name = safeName(raw);
  return name && name.split(' ').length <= 2 && !/\p{L}\.\p{L}{2,}/u.test(name) ? name : '';
}

/**
 * The company the AI will say it calls for, or '' when it is not one: at most 40 characters and five
 * words, letters and numbers with the marks company names use, nothing shaped like a web address, no
 * run of four digits (a phone number or an amount), and nothing that sounds like a bank, a tax office,
 * a court or the police (NOT_A_COMPANY).
 */
function demoCompany(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const name = raw.replace(/\s+/g, ' ').trim();
  if (!name || name.length > 40 || name.split(' ').length > 5) return '';
  if (!/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N}&'’ .,/-]*$/u.test(name)) return '';
  return /\p{L}\.\p{L}{2,}/u.test(name) || /\d{4}/.test(name) || NOT_A_COMPANY.test(name) ? '' : name;
}

/** A +1 number in a US state, DC or a Canadian province or territory: "+1" and ten digits. */
function usOrCanada(phone: string): boolean {
  const area = phone.slice(2, 5);
  return /^\+1\d{10}$/.test(phone) && (Object.hasOwn(areaRegions, area) || SHARED_CANADIAN_AREAS.has(area));
}

/** A refusal the form shows as written (the client shows a VALIDATION_ERROR's first detail). */
function invalid(reason: DemoRefusal, path: string, message: string): DemoRefused {
  return new DemoRefused(reason, 'VALIDATION_ERROR', message, [{ path, message }]);
}

/** When Telnyx says the event happened; now when it says nothing usable (or something far off). */
function eventTime(raw: string | undefined): Date {
  const t = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(t) && Math.abs(Date.now() - t) < 86_400_000 ? new Date(t) : new Date();
}
