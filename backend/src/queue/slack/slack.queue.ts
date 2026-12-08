import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { sha256Hex } from '@/common/utils/crypto';
import { SLACK_QUEUE, SlackJob } from '../queue.constants';
import type { EnqueueSlackOptions, SlackPostJobData } from './slack.types';

const ENQUEUE_TIMEOUT_MS = 5_000;

/** Puts Slack alerts on the queue; the SlackPostWorker posts them through Nango. Callers never wait on Slack. */
@Injectable()
export class SlackQueue {
  constructor(@InjectQueue(SLACK_QUEUE) private readonly queue: Queue<SlackPostJobData>) {}

  async enqueue(data: SlackPostJobData, options: EnqueueSlackOptions = {}): Promise<string> {
    const add = this.queue.add(SlackJob.Post, data, {
      ...(options.dedupeKey ? { jobId: `slack-${sha256Hex(options.dedupeKey).slice(0, 40)}` } : {}),
    });
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ServiceUnavailableException('The Slack queue is unavailable')), ENQUEUE_TIMEOUT_MS);
    });
    try {
      const job = await Promise.race([add, timeout]);
      return job.id!;
    } finally {
      clearTimeout(timer);
    }
  }
}
