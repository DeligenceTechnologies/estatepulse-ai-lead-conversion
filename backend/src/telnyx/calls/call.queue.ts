import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sha256Hex } from '@/common/utils/crypto';
import { CALL_QUEUE, CallJob } from '@/queue/queue.constants';
import type { CallJobData, EnqueueCallOptions } from './call.types';

const ENQUEUE_TIMEOUT_MS = 5_000;

@Injectable()
export class CallQueue {
  constructor(@InjectQueue(CALL_QUEUE) private readonly queue: Queue<CallJobData>) {}

  async enqueue(data: CallJobData, options: EnqueueCallOptions): Promise<string> {
    return this.add(data, options.dedupeKey, 0);
  }

  /** A call at a set time (a callback). Kept in Redis, so it survives a restart. */
  async schedule(data: CallJobData, at: Date, dedupeKey: string): Promise<string> {
    return this.add(data, dedupeKey, Math.max(0, at.getTime() - Date.now()));
  }

  /**
   * Whether the job is still to run: waiting, delayed (a slot, the lead's hours, the redial gap) or
   * running now. False once it finished, failed or is gone (finished jobs are kept a day).
   */
  async isPending(jobId: string): Promise<boolean> {
    const state = await this.bounded(
      (async () => {
        const job = await this.queue.getJob(jobId);
        return job ? job.getState() : 'unknown';
      })(),
    );
    return PENDING_STATES.has(state);
  }

  private async add(data: CallJobData, dedupeKey: string, delay: number): Promise<string> {
    const job = await this.bounded(this.queue.add(CallJob.Dial, data, { jobId: `call-${sha256Hex(dedupeKey).slice(0, 40)}`, ...(delay ? { delay } : {}) }));
    return job.id!;
  }

  /** Redis that does not answer in ENQUEUE_TIMEOUT_MS is taken as down: the caller gets an error rather than waiting. */
  private async bounded<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ServiceUnavailableException('The call queue is unavailable')), ENQUEUE_TIMEOUT_MS);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

const PENDING_STATES = new Set<string>(['waiting', 'delayed', 'active', 'prioritized', 'waiting-children']);
