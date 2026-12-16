import { randomBytes } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { RedisService } from '@/common/service/redis.service';
import { capabilityOf, type Capability, type DemoScenarioConfig, type TransferMode } from './demo-scenarios';

/** A demo call's tools work this long after it is answered: the call's 10 minutes, and some slack. */
const SESSION_SECS = 15 * 60;
/** Tool requests one call may make; a loop stops here. */
const MAX_TOOL_CALLS = 40;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const ANSWER_MAX = 300;

/** What a live demo call's tools know, kept in Redis under its token. Nothing about the call is stored anywhere else. */
export interface DemoSession {
  scenario: string;
  capabilities: Capability[];
  firstName: string;
  brokerage: string;
  /** The call, for a real transfer later. */
  callControlId: string;
  questions: { key: string; question: string }[];
  property?: Record<string, string>;
  transfer?: { mode: TransferMode; agentName?: string };
  answers: Record<string, string>;
  booked?: string;
  transferred?: boolean;
  /** Texts the AI "sent" (send_sms): nothing is really sent. */
  texts?: string[];
  crm?: { status: string; note: string }[];
  doNotContact?: boolean;
  toolCalls: number;
}

/** What the tool returns to the AI: `say` tells it what to do next. */
export type ToolResult = Record<string, unknown> & { ok: boolean; say?: string };

/** What transfer_to_agent hands over. */
export interface TransferRequest {
  reason: string;
  summary: string;
}

/**
 * How the demo hands a call to an agent. SimulatedTransfer rings nobody; a live one (later) would
 * transfer the call with Telnyx, as call-transfer.service does for customers, and return what to say.
 */
export interface DemoTransfer {
  transfer(session: DemoSession, request: TransferRequest): Promise<ToolResult>;
}

/** The demo's transfer: nobody is rung. The AI tells the caller what a live account would do now. */
export class SimulatedTransfer implements DemoTransfer {
  async transfer(session: DemoSession, request: TransferRequest): Promise<ToolResult> {
    const agent = session.transfer?.agentName || 'one of our agents';
    return {
      ok: true,
      mode: 'simulated',
      agent,
      handoff_summary: request.summary,
      say:
        `Say: "Great, connecting you to ${agent} now." Then step out of the role-play for a moment and explain, briefly and warmly: ` +
        `this is the moment the line would ring through to ${agent}, the agent on duty. Before picking up, ${agent} hears a short whisper with the summary, ` +
        `and read it out like a whisper: "${request.summary}". So the caller never has to repeat themselves. ` +
        'On a live RealtyVA account the call is really put through; if nobody answers, the AI books a callback instead. In this demo nobody is rung. ' +
        'Ask if they have any questions about how it works, answer briefly, then say goodbye and hang up.',
    };
  }
}

/**
 * The demo call's tools (demoTools): each request names the call by its token and is checked
 * against the scenario's capabilities, so a call only ever does what its scenario allows. Nothing
 * here reaches a real calendar, CRM, phone or agent: answers, texts and CRM notes stay in the call's
 * Redis session, bookings are confirmed but not made, no text is sent (the demo texts nobody: any
 * number can ask for a call), and transfers are simulated.
 */
@Injectable()
export class DemoToolsService {
  private readonly logger = new Logger(DemoToolsService.name);
  private readonly transfers: Record<TransferMode, DemoTransfer> = {
    simulated: new SimulatedTransfer(),
    // No live transfer yet: a scenario set to 'live' still gets the simulated one.
    live: new SimulatedTransfer(),
  };

  constructor(private readonly redis: RedisService) {}

  /** Opens a call's tools; returns the token its tool URLs carry. */
  async open(
    scenario: string,
    config: DemoScenarioConfig,
    who: { firstName: string; brokerage: string; callControlId: string },
  ): Promise<string> {
    const token = randomBytes(24).toString('base64url');
    const session: DemoSession = {
      scenario,
      capabilities: config.capabilities,
      ...who,
      questions: config.questions.map((q) => ({ key: q.key, question: q.question })),
      ...(config.property ? { property: config.property } : {}),
      ...(config.transfer ? { transfer: config.transfer } : {}),
      answers: {},
      toolCalls: 0,
    };
    await this.redis.client.set(key(token), JSON.stringify(session), 'EX', SESSION_SECS);
    return token;
  }

  /** One tool request from Telnyx. An unknown token or a tool the scenario does not have gets ok: false. */
  async handle(token: string, tool: string, body: Record<string, unknown>): Promise<ToolResult> {
    if (!TOKEN.test(token)) return { ok: false, say: 'That did not work. Carry on without it.' };
    const raw = await this.redis.client.get(key(token));
    if (!raw) return { ok: false, say: 'That did not work. Carry on without it.' };
    const session = JSON.parse(raw) as DemoSession;
    const capability = capabilityOf(tool);
    if (!capability || !session.capabilities.includes(capability)) {
      this.logger.warn(`Demo tool ${tool} refused: not part of the ${session.scenario} scenario`);
      return { ok: false, say: 'That is not something you can do on this call. Carry on with the conversation.' };
    }
    if (++session.toolCalls > MAX_TOOL_CALLS) return { ok: false, say: 'Wrap up the call now: thank them and say goodbye.' };

    const result = await this.run(tool, session, body ?? {});
    await this.redis.client.set(key(token), JSON.stringify(session), 'KEEPTTL');
    return result;
  }

  private async run(tool: string, s: DemoSession, body: Record<string, unknown>): Promise<ToolResult> {
    switch (tool) {
      case 'save_lead_details':
        return saveDetails(s, body);
      case 'check_availability':
        return {
          ok: true,
          slots: openSlots(new Date()),
          say: 'Offer the two times that best fit what they asked for. Say them as written, in the person\'s own time zone.',
        };
      case 'book_appointment': {
        const slot = text(body.slot, 80);
        if (!slot) return { ok: false, say: 'Ask which of the times suits them, then try again with that time.' };
        // A new time replaces the earlier one (the person changed their mind); the AI confirms before booking it.
        const moved = s.booked && s.booked !== slot ? s.booked : null;
        s.booked = slot;
        const what = text(body.meeting_type, 40) || 'appointment';
        return {
          ok: true,
          slot,
          ...(moved ? { released: moved } : {}),
          confirmation: `DEMO-${randomBytes(2).toString('hex').toUpperCase()}`,
          say:
            `Confirm the ${what} for ${slot}. Mention briefly that on a live account they would now get a text confirmation and a calendar invite, ` +
            'and the agent would see everything from this call; in this demo nothing is actually booked or sent.',
        };
      }
      case 'get_property_details':
        return s.property
          ? { ok: true, property: s.property, say: 'Answer only from these details. Anything not listed: say the listing agent will confirm it.' }
          : { ok: false, say: 'The listing details are not available. Offer to have the listing agent call them.' };
      case 'transfer_to_agent': {
        if (s.transferred) return { ok: false, say: 'You already connected them. Do not transfer again; wrap up.' };
        s.transferred = true;
        const request = { reason: text(body.reason, 40) || 'requested_agent', summary: text(body.summary, ANSWER_MAX) || summarize(s) };
        const mode = s.transfer?.mode ?? 'simulated';
        this.logger.log(`Demo transfer (${mode}) on the ${s.scenario} scenario: ${request.reason}`);
        return this.transfers[mode].transfer(s, request);
      }
      case 'send_sms': {
        const message = text(body.message, 320);
        if (!message) return { ok: false, say: 'Say what the text should contain, then try again.' };
        if (s.doNotContact) return { ok: false, say: 'They asked not to be contacted: send nothing.' };
        if ((s.texts ??= []).length >= 3) return { ok: false, say: 'You have already sent them enough texts on this call.' };
        s.texts.push(message);
        return {
          ok: true,
          message,
          say: 'Tell them the text is on its way, in a few words. If they ask, explain that on a live account it arrives at once from the team\'s number; this demo does not send real texts.',
        };
      }
      case 'update_crm': {
        const status = text(body.status, 40) || 'qualified';
        const note = text(body.note, ANSWER_MAX);
        (s.crm ??= []).push({ status, note });
        return {
          ok: true,
          record: { name: s.firstName, status, note, ...s.answers },
          say: 'Mention in a few words that their record is updated, then carry on. If they ask, explain that on a live account it syncs to the team\'s CRM (HubSpot, Salesforce and others) at once.',
        };
      }
      case 'record_do_not_contact':
        s.doNotContact = true;
        return {
          ok: true,
          say: 'Apologise for the bother, confirm they will not be called or texted again, and say goodbye, then hang up. On a live account they are now marked do-not-contact everywhere.',
        };
      default:
        return { ok: false, say: 'That did not work. Carry on without it.' };
    }
  }
}

function key(token: string): string {
  return `demo-call:session:${token}`;
}

const text = (v: unknown, max: number): string =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '';

function saveDetails(s: DemoSession, body: Record<string, unknown>): ToolResult {
  const saved: string[] = [];
  for (const q of s.questions) {
    const answer = text(body[q.key], ANSWER_MAX);
    if (!answer) continue;
    s.answers[q.key] = answer;
    saved.push(q.key);
  }
  const left = s.questions.filter((q) => !s.answers[q.key]).map((q) => q.question);
  return {
    ok: true,
    saved,
    still_to_ask: left,
    say: left.length ? `Ask next: ${left[0]}` : 'Every question is answered. Move on to the next step: booking, a handover, or wrapping up.',
  };
}

function summarize(s: DemoSession): string {
  const parts = s.questions.filter((q) => s.answers[q.key]).map((q) => `${q.key.replaceAll('_', ' ')}: ${s.answers[q.key]}`);
  return parts.length ? `${s.firstName}. ${parts.join('; ')}` : `${s.firstName}, who asked to speak with an agent`;
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const TIMES = ['10 AM', '1 PM', '4 PM'];

/**
 * Made-up open times on the next four days but Sunday, morning, midday and afternoon, e.g.
 * "Tuesday at 10 AM": enough for the AI to find two that fit "Thursday afternoon" or "Saturday".
 * The demo has no calendar and does not know the person's time zone, so the AI says them as their
 * local time.
 */
export function openSlots(now: Date): string[] {
  const days: string[] = [];
  for (let offset = 1; days.length < 4; offset++) {
    const day = new Date(now.getTime() + offset * 86_400_000).getUTCDay();
    if (day !== 0) days.push(offset === 1 ? 'tomorrow' : DAYS[day]);
  }
  return days.flatMap((d) => TIMES.map((t) => `${d} at ${t}`));
}
