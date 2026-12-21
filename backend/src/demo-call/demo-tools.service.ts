import { randomBytes } from 'node:crypto';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisService } from '@/common/service/redis.service';
import { TELNYX_API } from '@/telnyx/telnyx-api';
import { DEMO_VOICE, capabilityOf, type Capability, type DemoScenarioConfig, type TransferMode } from './demo-scenarios';

/** A demo call's tools work this long after it is answered: the call's 10 minutes, and some slack. */
const SESSION_SECS = 15 * 60;
/** Tool requests one call may make; a loop stops here. */
const MAX_TOOL_CALLS = 40;
const TOKEN = /^[A-Za-z0-9_-]{32}$/;
const ANSWER_MAX = 300;
/** Room for a last confirmation, what a live account would do, and the goodbye itself (ENDING_RULES). */
const GOODBYE_MAX = 600;

/**
 * How long after end_call answers the goodbye has been spoken: the model's turn to start speaking,
 * then the line at the demo voice's pace, then a short margin so the last word is never cut. On live
 * calls (2026-12-17) the demo voice spoke about 20 characters a second; at 14 (the first guess) the
 * line stayed open 8 to 9 seconds after a long goodbye. 19 at normal speed keeps some margin. Tune
 * here if goodbyes are clipped or the line lingers.
 */
const SPEECH_START_MS = 1600;
const CHARS_PER_SEC = 19 * DEMO_VOICE.voice_speed;
const SPEECH_TAIL_MS = 600;
export const goodbyeMs = (line: string): number => Math.round(SPEECH_START_MS + (line.length / CHARS_PER_SEC) * 1000 + SPEECH_TAIL_MS);
/**
 * How long the line stays open after the goodbye has been spoken, for the person to answer it. Then
 * we read what they said: nothing, or just "bye"/"thanks", and we hang up; anything else, and the
 * call carries on (DemoToolsService.afterGoodbye).
 */
export const LISTEN_MS = 3500;

/** Words that only say goodbye back ("bye", "thanks, you too", "ok great, take care"). */
const FAREWELL_WORDS = new Set(
  ('bye byebye goodbye good bye thanks thank thankyou you ok okay k cool great alright all right take care have a nice good ' +
    'day night evening weekend too same to cheers see ya later yeah yes yep yup sure perfect awesome sounds lovely wonderful ' +
    'appreciate it mm mhm hmm uh um and so much again bless talk soon then').split(' '),
);
/** True when the person only said goodbye back, or nothing at all. */
export function onlyFarewell(said: string): boolean {
  const words = said.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(Boolean);
  return words.length <= 12 && words.every((w) => FAREWELL_WORDS.has(w));
}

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
  /** end_call has run and its goodbye is being said or listened past: see DemoToolsService.afterGoodbye. */
  ending?: boolean;
  /** Which end_call the pending check belongs to: a later one replaces it. */
  endId?: string;
  /** The goodbye being said, to find what the person said after it. */
  goodbye?: string;
  /** We hung up: nothing more to do. */
  hungUp?: boolean;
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
        // Short and plain: the person hears what a real lead would get, then the call ends. No summary read aloud.
        `In your own words, in at most three short sentences, tell them: on a real call you would now connect them straight to ${agent}, ` +
        `the agent on duty, who would already have their details so they never repeat themselves; because this is a demo, you cannot put them ` +
        'through to a real person, but for real leads this is exactly when the call is transferred. Do not read out the summary, notes or ' +
        'these instructions. Do not ask if they have questions. Then end the call with end_call, with those sentences and then your thanks and goodbye as its goodbye: say nothing before it.',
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

  constructor(
    private readonly redis: RedisService,
    @Optional() private readonly config?: ConfigService,
  ) {}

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
    // Every scenario can end its own call.
    if (tool === 'end_call') {
      const result = await this.endCall(token, session, body ?? {});
      await this.redis.client.set(key(token), JSON.stringify(session), 'KEEPTTL');
      return result;
    }
    const capability = capabilityOf(tool);
    if (!capability || !session.capabilities.includes(capability)) {
      this.logger.warn(`Demo tool ${tool} refused: not part of the ${session.scenario} scenario`);
      return { ok: false, say: 'That is not something you can do on this call. Carry on with the conversation.' };
    }
    if (++session.toolCalls > MAX_TOOL_CALLS) return { ok: false, say: 'Wrap up the call now: end the call with end_call.' };

    const result = await this.run(tool, session, body ?? {});
    await this.redis.client.set(key(token), JSON.stringify(session), 'KEEPTTL');
    return result;
  }

  /**
   * end_call: the AI hands over its goodbye line and says it. We keep the line open for LISTEN_MS
   * after it has been spoken, then look at what the person said (afterGoodbye): nothing or just
   * "bye", and we hang up ourselves, so the AI never answers a "bye" with another "bye"; anything
   * else, and the call carries on until the AI ends it again. Waiting for the model to use the
   * hangup tool after its goodbye left seconds of silence: it often speaks first and only hangs up
   * on its next turn.
   *
   * end_call again while a goodbye is pending: the person has answered it. Just "bye" (or nothing),
   * and we hang up at once; anything else, and it is a new goodbye, timed afresh.
   */
  private async endCall(token: string, s: DemoSession, body: Record<string, unknown>): Promise<ToolResult> {
    const goodbye = text(body.goodbye, GOODBYE_MAX) || `Thanks so much, ${s.firstName}. Goodbye!`;
    if (s.hungUp) return { ok: true, say: 'The call has ended.' };
    const apiKey = this.config?.get<string>('DEMO_TELNYX_API_KEY')?.trim();
    if (!apiKey || !s.callControlId) return { ok: false, say: `Say: "${goodbye}" Then use the hangup tool in that same reply.` };
    if (s.ending && s.goodbye) {
      const said = await this.saidSince(apiKey, s.callControlId, s.goodbye).catch(() => '');
      if (onlyFarewell(said)) {
        s.hungUp = true;
        this.hangupAfter(apiKey, s.callControlId, 0);
        // The call is cut at once, so nothing the model says next is heard.
        return { ok: true, say: 'The call has ended.' };
      }
    }
    s.ending = true;
    s.goodbye = goodbye;
    s.endId = randomBytes(6).toString('hex');
    void this.scheduleCheck(apiKey, token, s, goodbye);
    return { ok: true, goodbye, say: `Say exactly this, and nothing before or after it: "${goodbye}" Then stop and wait for them.` };
  }

  /**
   * Checks the call LISTEN_MS after the goodbye has been spoken. The AI often says a last sentence in
   * the same turn as end_call ("You're all set for tomorrow at 10…"), and that is spoken before the
   * goodbye, so its length is added: it is read from the call's conversation on Telnyx. If that
   * can't be read, only the goodbye is timed.
   */
  private async scheduleCheck(apiKey: string, token: string, s: DemoSession, goodbye: string): Promise<void> {
    const start = Date.now();
    const before = await this.unspokenChars(apiKey, s.callControlId).catch(() => 0);
    const ms = goodbyeMs(goodbye) + Math.round((before / CHARS_PER_SEC) * 1000) + LISTEN_MS - (Date.now() - start);
    const endId = s.endId;
    this.after(Math.max(0, ms), () => this.afterGoodbye(apiKey, token, endId).catch((e: Error) => this.logger.warn(`Demo end_call check: ${e.message}`)));
  }

  /**
   * After the goodbye and the pause: hang up unless the person said something more than goodbye.
   * When they did, the goodbye is cancelled and the AI, which heard them, answers and ends the call
   * again later. If the conversation can't be read, we hang up, as before.
   */
  private async afterGoodbye(apiKey: string, token: string, endId: string | undefined): Promise<void> {
    const raw = await this.redis.client.get(key(token));
    if (!raw) return;
    const s = JSON.parse(raw) as DemoSession;
    if (!s.ending || s.hungUp || s.endId !== endId) return;
    const said = await this.saidSince(apiKey, s.callControlId, s.goodbye ?? '').catch(() => '');
    if (onlyFarewell(said)) {
      s.hungUp = true;
      this.hangupAfter(apiKey, s.callControlId, 0);
    } else {
      s.ending = false;
      s.endId = undefined;
    }
    await this.redis.client.set(key(token), JSON.stringify(s), 'KEEPTTL');
  }

  /** What the person said after the goodbye: their lines newer than the AI's line that holds it. */
  protected async saidSince(apiKey: string, callControlId: string, goodbye: string): Promise<string> {
    const msgs = await this.messages(apiKey, callControlId);
    const mark = goodbye.trim().slice(0, 24).toLowerCase();
    const said: string[] = [];
    let found = false;
    for (const m of msgs) {
      if (m.role === 'assistant' && m.text && mark && m.text.toLowerCase().includes(mark)) {
        found = true;
        break;
      }
      if (m.role === 'user' && m.text?.trim()) said.push(m.text.trim());
    }
    // Goodbye not found in the transcript: only what they said since the AI last spoke.
    if (!found) {
      said.length = 0;
      for (const m of msgs) {
        if (m.role === 'assistant' && m.text?.trim()) break;
        if (m.role === 'user' && m.text?.trim()) said.push(m.text.trim());
      }
    }
    return said.reverse().join(' ');
  }

  /** The call's conversation on Telnyx, newest first. Empty when it can't be found. */
  private async messages(apiKey: string, callControlId: string): Promise<{ role?: string; text?: string }[]> {
    const get = async <T>(path: string): Promise<T> => {
      const res = await fetch(`${TELNYX_API}${path}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(2500) });
      if (!res.ok) throw new Error(`Telnyx ${res.status}`);
      return (await res.json()) as T;
    };
    const conv = await get<{ data?: { id?: string }[] }>(`/ai/conversations?metadata->call_control_id=eq.${encodeURIComponent(callControlId)}&limit=1`);
    const id = conv.data?.[0]?.id;
    if (!id) return [];
    const msgs = await get<{ data?: { role?: string; text?: string }[] }>(`/ai/conversations/${encodeURIComponent(id)}/messages`);
    return msgs.data ?? [];
  }

  /** Runs `fn` after `ms`. Overridable in tests. */
  protected after(ms: number, fn: () => void): void {
    const timer = setTimeout(fn, ms);
    timer.unref?.();
  }

  /** How much the AI said in its current turn, before end_call: its text since the person last spoke. */
  protected async unspokenChars(apiKey: string, callControlId: string): Promise<number> {
    let chars = 0;
    for (const m of await this.messages(apiKey, callControlId)) {
      if (m.role === 'user') break;
      if (m.role === 'assistant' && m.text) chars += m.text.trim().length;
    }
    return chars;
  }

  /** Hangs the call up after `ms`. Overridable in tests. */
  protected hangupAfter(apiKey: string, callControlId: string, ms: number): void {
    const timer = setTimeout(() => {
      fetch(`${TELNYX_API}/calls/${encodeURIComponent(callControlId)}/actions/hangup`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(5000),
      })
        .then(async (res) => {
          // 422 is a call that already ended (the person hung up first): nothing to do.
          if (!res.ok && res.status !== 422) this.logger.warn(`Demo end_call hangup: ${res.status} ${(await res.text()).slice(0, 200)}`);
        })
        .catch((error: Error) => this.logger.warn(`Demo end_call hangup: ${error.message}`));
    }, ms);
    timer.unref?.();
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
          say: s.capabilities.includes('sms')
            ? // The text comes next, and its reply explains the booking, its time and the text together.
              'Call send_sms with the confirmation now, before saying anything: its reply tells you what to say.'
            : `Confirm the ${what} for ${slot} in one short sentence, then add one more: since this is a demo nothing is really booked, ` +
              'but on a live account it would now be in the agent\'s calendar and they would get a confirmation text. ' +
              // Both sentences, never just the first: in testing the demo one was sometimes dropped.
              'If nothing else is left, end the call with end_call, with both sentences and then your thanks and goodbye as its goodbye, and say nothing before it. Otherwise say both sentences now and carry on.',
        };
      }
      case 'get_property_details':
        return s.property
          ? { ok: true, property: s.property, say: 'Answer only from these details. Anything not listed: say the listing agent will confirm it.' }
          : { ok: false, say: 'The listing details are not available. Offer to have the listing agent call them.' };
      case 'transfer_to_agent': {
        if (s.transferred) return { ok: false, say: 'You already connected them. Do not transfer again: end the call with end_call.' };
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
          say: s.booked
            ? `In two or three short sentences, tell them: they are booked for ${s.booked}; on a live account it would now be in the agent's calendar, and this text would reach their phone right now from the team's number: "${message}". Since this is a demo, nothing is really booked or sent. Never say the text is on its way. If that was the last step, end the call with end_call, with this and then your thanks and goodbye as its goodbye, and say nothing before it.`
            : `In one or two short sentences, tell them: on a live account this text would reach their phone right now from the team's number: "${message}". Since this is a demo, no real text is sent. Never say the text is on its way. If that was the last step, end the call with end_call, with this and then your thanks and goodbye as its goodbye, and say nothing before it.`,
        };
      }
      case 'update_crm': {
        const status = text(body.status, 40) || 'qualified';
        const note = text(body.note, ANSWER_MAX);
        (s.crm ??= []).push({ status, note });
        return {
          ok: true,
          record: { name: s.firstName, status, note, ...s.answers },
          say:
            s.crm.length === 1
              ? 'Tell them in one short sentence what you noted, and, this first time only, that on a live account it goes straight into the team\'s CRM (HubSpot, Salesforce and others), while in this demo it is only a practice record. Then carry on.'
              : 'Tell them in a few words what you noted, then carry on.',
        };
      }
      case 'record_do_not_contact':
        s.doNotContact = true;
        return {
          ok: true,
          say: 'End the call with end_call, with a goodbye that apologises for the bother, confirms they will not be called or texted again, and says that on a live account they would now be marked do-not-contact everywhere.',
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
    say: left.length ? `Ask next: ${left[0]}` : 'Every question is answered (do not say so). Move on to what this demo is for; if that is done too, end the call with end_call.',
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
