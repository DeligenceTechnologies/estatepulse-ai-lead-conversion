import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppError } from '@/common/errors/app-error';
import { RedisService } from '@/common/service/redis.service';
import { verifyTelnyxSignature } from '@/common/utils/crypto';
import type { DemoCallEnv } from '@/common/utils/interface';
import { ASSISTANT_MODELS, DEFAULT_TEMPLATE, HANGUP_TOOL } from '@/telnyx/assistant.service';
import { normalizePhone } from '@/telnyx/phone';
import { DEFAULT_QUESTIONS, memoryVariables, withQualificationSection } from '@/telnyx/qualification';
import { TELNYX_API, telnyx } from '@/telnyx/telnyx-api';
import { DEFAULT_VOICE_ID } from '@/telnyx/voices/voice-catalog';
import type { DemoCallDto } from './demo-call.dto';

const DAY_SECS = 86_400;
const UNAVAILABLE = 'The demo call is not available right now. Please try again later.';
const ASSISTANT_KEY = 'demo-call:assistant-id';
/** The name the AI gives as the brokerage it calls for, in the greeting and its role. */
const BRAND = 'RealtyVA';

/** What the AI is told about this call, on top of its usual instructions. */
const CONTEXT =
  'This is a demo the person asked for on the RealtyVA website, seconds ago. They want to hear how you call a new lead, ' +
  'so treat them exactly like a home buyer who just sent an enquiry: greet them, say you are an AI, and work through your questions.';

export interface DemoCallEvent {
  data?: { event_type?: string; payload?: { call_control_id?: string; client_state?: string } };
}

interface DemoState {
  demo: 1;
  firstName: string;
}

/**
 * The homepage's "Call me now". Runs entirely on RealtyVA's own Telnyx account from the environment
 * (DEMO_TELNYX_*): no organization, no lead, nothing stored but the rate limits. The call uses the
 * same greeting, instructions and qualification questions a customer's AI agent starts with.
 *
 * Limits, in Redis: tries per IP an hour and calls per number a day (each off at 0), a daily total for
 * the site, and only the country codes in DEMO_CALL_COUNTRIES.
 */
@Injectable()
export class DemoCallService {
  private readonly logger = new Logger(DemoCallService.name);
  private connectionId: string | null = null;
  private creatingAssistant: Promise<string> | null = null;

  constructor(
    private readonly redis: RedisService,
    private readonly config: ConfigService<DemoCallEnv, true>,
  ) {}

  async request(dto: DemoCallDto, ip: string | undefined): Promise<void> {
    // A bot filled the hidden field: it is told it worked and nothing is dialed.
    if (dto.website) return;

    const env = this.env();
    if (!env) throw new AppError('UPSTREAM_ERROR', UNAVAILABLE);

    const phone = normalizePhone(dto.phone);
    const digits = phone.length - 1;
    if (digits < 8 || digits > 15) throw new AppError('VALIDATION_ERROR', 'That phone number does not look right. Include the country code.');
    const countries = this.config
      .get('DEMO_CALL_COUNTRIES', { infer: true })
      .split(',')
      .map((c) => normalizePhone(c.trim()))
      .filter(Boolean);
    if (!countries.some((code) => phone.startsWith(code))) {
      throw new AppError('VALIDATION_ERROR', `The demo can call numbers starting with ${countries.join(' or ')} for now.`);
    }

    await this.claimLimits(phone, ip);

    try {
      // Ready before dialing, so the AI speaks the moment the call is answered.
      await this.assistantId(env.apiKey);
      const connectionId = await this.connection(env.apiKey, env.fromNumber);
      const state: DemoState = { demo: 1, firstName: dto.firstName };
      await telnyx(env.apiKey, '/calls', {
        method: 'POST',
        body: JSON.stringify({
          connection_id: connectionId,
          to: phone,
          from: env.fromNumber,
          timeout_secs: 45,
          client_state: Buffer.from(JSON.stringify(state)).toString('base64'),
          webhook_url: `${env.publicUrl}/api/demo-call/events`,
        }),
      });
      this.logger.log(`Demo call placed to …${phone.slice(-4)}`);
    } catch (error) {
      // Nothing was dialed: the number may try again.
      await this.redis.client.decr(phoneKey(phone)).catch(() => undefined);
      this.logger.error(`Demo call failed: ${(error as Error).message}`);
      throw new AppError('UPSTREAM_ERROR', UNAVAILABLE);
    }
  }

  /**
   * A call event from Telnyx. Acted on only with a valid signature for the demo account's key and our
   * own client_state; when the person answers, the AI assistant takes the call.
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
    if (type !== 'call.answered' || !ccid || !state) return;

    const assistant = await this.assistantId(env.apiKey).catch((error: Error) => {
      this.logger.error(`Demo assistant unavailable: ${error.message}`);
      return null;
    });
    const started =
      assistant &&
      (await this.action(env.apiKey, ccid, 'ai_assistant_start', {
        assistant: { id: assistant },
        dynamic_variables: variables(state.firstName),
        greeting: DEFAULT_TEMPLATE.greeting.replaceAll('{{firstName}}', state.firstName).replaceAll('{{brokerage}}', BRAND),
      }));
    // Nobody would ever speak: the person is not left on a silent line.
    if (!started) await this.action(env.apiKey, ccid, 'hangup', {});
  }

  /** The demo's settings, or null (and a log line saying what is wrong) when the demo cannot work. */
  private env(): { apiKey: string; fromNumber: string; publicKey: string; publicUrl: string } | null {
    const apiKey = this.config.get('DEMO_TELNYX_API_KEY', { infer: true })?.trim();
    const fromNumber = normalizePhone(this.config.get('DEMO_TELNYX_FROM_NUMBER', { infer: true }) ?? '');
    const publicKey = this.config.get('DEMO_TELNYX_PUBLIC_KEY', { infer: true })?.trim();
    const publicUrl = this.config.get('PUBLIC_API_URL', { infer: true })?.trim().replace(/\/+$/, '');
    const missing = [
      !apiKey && 'DEMO_TELNYX_API_KEY',
      !fromNumber && 'DEMO_TELNYX_FROM_NUMBER',
      !publicKey && 'DEMO_TELNYX_PUBLIC_KEY',
      !publicUrl && 'PUBLIC_API_URL',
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
    return { apiKey, fromNumber, publicKey, publicUrl };
  }

  private async claimLimits(phone: string, ip: string | undefined): Promise<void> {
    const r = this.redis.client;
    const perIp = this.config.get('DEMO_CALL_PER_IP_PER_HOUR', { infer: true });
    if (ip && perIp > 0) {
      const key = `demo-call:ip:${ip}`;
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, 3600);
      if (n > perIp) throw new AppError('RATE_LIMITED', 'You have tried a few times already. Please wait an hour and try again.');
    }
    const dayKey = `demo-call:day:${new Date().toISOString().slice(0, 10)}`;
    const today = await r.incr(dayKey);
    if (today === 1) await r.expire(dayKey, DAY_SECS * 2);
    if (today > this.config.get('DEMO_CALL_DAILY_LIMIT', { infer: true })) {
      throw new AppError('RATE_LIMITED', 'The demo has made all its calls for today. Please try again tomorrow.');
    }
    const perNumber = this.config.get('DEMO_CALL_PER_NUMBER_PER_DAY', { infer: true });
    if (perNumber > 0) {
      const key = phoneKey(phone);
      const n = await r.incr(key);
      if (n === 1) await r.expire(key, DAY_SECS);
      if (n > perNumber) throw new AppError('RATE_LIMITED', 'We already called this number today. Try again tomorrow.');
    }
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
          dynamic_variables: variables('there'),
          voice_settings: { voice: DEFAULT_VOICE_ID },
          tools: [HANGUP_TOOL],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: { id?: string }; id?: string };
        const id = json.data?.id ?? json.id;
        if (!id) throw new Error('Telnyx created the demo assistant but returned no id');
        await this.redis.client.set(ASSISTANT_KEY, id);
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

/** The variables the default script uses, for a brand-new lead nobody knows anything about. */
function variables(firstName: string): Record<string, string> {
  return {
    firstName,
    brokerage: BRAND,
    ...memoryVariables(DEFAULT_QUESTIONS, null),
    conversationSummary: 'none',
    teamNotes: 'none',
    call_context: CONTEXT,
  };
}

function readState(raw: string | undefined): DemoState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Partial<DemoState>;
    return s.demo === 1 && typeof s.firstName === 'string' ? { demo: 1, firstName: s.firstName.slice(0, 100) } : null;
  } catch {
    return null;
  }
}

function phoneKey(phone: string): string {
  return `demo-call:phone:${phone}`;
}
