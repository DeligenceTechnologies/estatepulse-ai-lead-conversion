import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { DemoCallRequest, Prisma } from '@prisma/client';
import { AppError } from '@/common/errors/app-error';
import { PrismaService } from '@/common/prisma/prisma.service';
import { heartbeat } from '@/common/service/system-telemetry';
import { telnyx } from '@/telnyx/telnyx-api';

const MINUTE = 60_000;
/** Telnyx may still be adding the last lines just after the hang-up. */
const SETTLE_MS = 20_000;
/** No lines this long after the call: nobody spoke, rather than Telnyx being slow. */
const GIVE_UP_MS = 10 * MINUTE;
/** Calls are cut at 10 minutes, so an older one without a hang-up event is over: the event was lost. */
const LONGEST_CALL_MS = 15 * MINUTE;
/** The hourly catch-up looks this far back. */
const CATCH_UP_MS = 48 * 60 * MINUTE;
const CATCH_UP_BATCH = 50;
/** Telnyx's largest page. */
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

export interface TranscriptLine {
  who: 'ai' | 'visitor';
  text: string;
  /** When it was said (ISO), or null when Telnyx did not say. */
  at: string | null;
}

/**
 * none: nobody picked up, so there was no conversation. live: the call is still going. processing:
 * it just ended and the lines are on their way. ready: here it is. empty: answered, but nothing was
 * said or Telnyx no longer has it.
 */
export type TranscriptStatus = 'none' | 'live' | 'processing' | 'ready' | 'empty';

export interface DemoTranscript {
  status: TranscriptStatus;
  lines: TranscriptLine[];
}

interface TelnyxMessage {
  role?: string;
  text?: string | null;
  sent_at?: string | null;
  created_at?: string | null;
}

type Call = Pick<DemoCallRequest, 'id' | 'outcome' | 'callControlId' | 'createdAt' | 'answeredAt' | 'endedAt'>;
const CALL = { id: true, outcome: true, callControlId: true, createdAt: true, answeredAt: true, endedAt: true } as const;

/**
 * What was said on the homepage's demo calls. Telnyx keeps each AI conversation, but may delete it,
 * so a finished call's is copied to demo_call_transcripts: shortly after the hang-up, by the hourly
 * catch-up when that was missed (a restart), or when an admin opens it. A call not copied yet is read
 * from Telnyx, which also covers calls made before transcripts were saved.
 */
@Injectable()
export class DemoTranscriptService {
  private readonly logger = new Logger(DemoTranscriptService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  async read(id: string): Promise<DemoTranscript> {
    const call = await this.prisma.demoCallRequest.findUnique({ where: { id }, select: CALL });
    if (!call) throw new AppError('NOT_FOUND', 'No such demo call.');
    if (call.outcome !== 'placed' || !call.callControlId) return { status: 'none', lines: [] };

    const saved = await this.saved(id);
    if (saved) return { status: saved.length ? 'ready' : 'empty', lines: saved };

    const over = endOf(call);
    if (over && !call.answeredAt) return { status: 'none', lines: [] };

    const lines = await this.fetchLines(call.callControlId).catch((error: Error) => {
      if (error instanceof AppError && error.code === 'TELNYX_NOT_SET') throw error;
      this.logger.warn(`Demo transcript ${id}: ${error.message}`);
      throw new AppError('TELNYX_ERROR', 'Could not read the transcript from Telnyx. Try again in a minute.', undefined, HttpStatus.BAD_GATEWAY);
    });
    if (!over) return { status: 'live', lines };

    const since = Date.now() - over.getTime();
    if (since < SETTLE_MS) return { status: 'processing', lines };
    if (!lines.length) return { status: since < GIVE_UP_MS ? 'processing' : 'empty', lines };
    await this.save(id, lines);
    return { status: 'ready', lines };
  }

  /** After a hang-up: copies the transcript once Telnyx has the last lines. Never throws. */
  saveSoon(ref: { id?: string; callControlId?: string }, delayMs = SETTLE_MS): void {
    const where = ref.id ? { id: ref.id } : ref.callControlId ? { callControlId: ref.callControlId } : null;
    if (!where) return;
    setTimeout(() => {
      this.prisma.demoCallRequest
        .findUnique({ where, select: CALL })
        .then((call) => (call ? this.copy(call) : undefined))
        .catch((error: Error) => this.logger.warn(`Demo transcript not saved: ${error.message}`));
    }, delayMs).unref();
  }

  /** Copies the last two days' transcripts that were missed. */
  @Cron('20 * * * *', { name: 'demo-transcripts' })
  async catchUp(): Promise<void> {
    heartbeat('demo-transcripts', 60 * MINUTE);
    if (!this.apiKey()) return;
    const now = Date.now();
    try {
      const calls = await this.prisma.demoCallRequest.findMany({
        where: {
          outcome: 'placed',
          callControlId: { not: null },
          answeredAt: { not: null },
          createdAt: { gte: new Date(now - CATCH_UP_MS), lte: new Date(now - LONGEST_CALL_MS) },
          transcript: { is: null },
        },
        orderBy: { createdAt: 'asc' },
        take: CATCH_UP_BATCH,
        select: CALL,
      });
      for (const call of calls) {
        await this.copy(call).catch((error: Error) => this.logger.warn(`Demo transcript ${call.id}: ${error.message}`));
      }
    } catch (error) {
      this.logger.warn(`Demo transcripts catch-up failed: ${(error as Error).message}`);
    }
  }

  private async copy(call: Call): Promise<void> {
    const over = endOf(call);
    if (!call.answeredAt || !call.callControlId || !over) return;
    const lines = await this.fetchLines(call.callControlId);
    // Nothing yet may only mean Telnyx is slow; later it means nobody spoke, and it is not asked again.
    if (lines.length || Date.now() - over.getTime() >= GIVE_UP_MS) await this.save(call.id, lines);
  }

  /** Our copy, or null. A copy that cannot be read is not the end: Telnyx is asked instead. */
  private async saved(requestId: string): Promise<TranscriptLine[] | null> {
    try {
      const row = await this.prisma.demoCallTranscript.findUnique({ where: { requestId }, select: { lines: true } });
      return row ? (row.lines as unknown as TranscriptLine[]) : null;
    } catch (error) {
      this.logger.warn(`Saved demo transcript ${requestId} unreadable: ${(error as Error).message}`);
      return null;
    }
  }

  /** Never throws: the admin still sees the lines just read. */
  private async save(requestId: string, lines: TranscriptLine[]): Promise<void> {
    const data = lines as unknown as Prisma.InputJsonValue;
    await this.prisma.demoCallTranscript
      .upsert({ where: { requestId }, create: { requestId, lines: data }, update: { lines: data, savedAt: new Date() } })
      .catch((error: Error) => this.logger.warn(`Demo transcript ${requestId} not saved: ${error.message}`));
  }

  private apiKey(): string | null {
    return this.config.get<string>('DEMO_TELNYX_API_KEY')?.trim() || null;
  }

  private async fetchLines(callControlId: string): Promise<TranscriptLine[]> {
    const key = this.apiKey();
    if (!key) throw new AppError('TELNYX_NOT_SET', 'DEMO_TELNYX_API_KEY is not set on the server.', undefined, HttpStatus.SERVICE_UNAVAILABLE);
    const get = <T>(path: string) => telnyx<T>(key, path, { signal: AbortSignal.timeout(10_000) });

    const found = await get<{ data?: { id?: string }[] }>(`/ai/conversations?metadata->call_control_id=eq.${encodeURIComponent(callControlId)}&limit=1`);
    const conversationId = found.data?.[0]?.id;
    if (!conversationId) return [];

    const messages: TelnyxMessage[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const res = await get<{ data?: TelnyxMessage[]; meta?: { total_pages?: number } }>(
        `/ai/conversations/${encodeURIComponent(conversationId)}/messages?page[size]=${PAGE_SIZE}&page[number]=${page}`,
      );
      messages.push(...(res.data ?? []));
      if (page >= (res.meta?.total_pages ?? 1)) break;
    }
    return toLines(messages);
  }
}

/** When the call ended, or null while it may still be going. */
function endOf(call: Call): Date | null {
  if (call.endedAt) return call.endedAt;
  const latest = new Date(call.createdAt.getTime() + LONGEST_CALL_MS);
  return latest.getTime() <= Date.now() ? latest : null;
}

/** Telnyx's messages (newest first, tool calls and their results among them) as spoken lines, oldest first. */
export function toLines(messages: TelnyxMessage[]): TranscriptLine[] {
  const saidAt = (m: TelnyxMessage | undefined) => Date.parse(m?.sent_at ?? m?.created_at ?? '');
  // Their docs do not promise the order, so it is checked rather than assumed.
  const oldestFirst = saidAt(messages[0]) < saidAt(messages.at(-1));
  return (oldestFirst ? messages : [...messages].reverse()).flatMap((m): TranscriptLine[] => {
    if (m.role !== 'user' && m.role !== 'assistant') return [];
    // Postgres cannot store a NUL character in JSON.
    const text = (m.text ?? '').replaceAll('\u0000', '').trim();
    if (!text) return [];
    const at = saidAt(m);
    return [{ who: m.role === 'user' ? 'visitor' : 'ai', text, at: Number.isNaN(at) ? null : new Date(at).toISOString() }];
  });
}
