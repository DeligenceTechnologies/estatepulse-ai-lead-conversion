import { BullModule, type RegisterQueueOptions } from '@nestjs/bullmq';
import { Global, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { redisOptions } from '@/common/config/redis.config';
import type { QueueEnv } from '@/common/utils/interface';
import { EmailQueue } from './email/email.queue';
import { EmailWorker } from './email/email.worker';
import { CALL_QUEUE, EMAIL_QUEUE, INTEGRATION_SYNC_QUEUE, SLACK_ASSISTANT_QUEUE, SLACK_QUEUE, TEXT_QUEUE } from './queue.constants';
import { SlackQueue } from './slack/slack.queue';

const DAY_SECONDS = 24 * 60 * 60;

const RETENTION = {
  removeOnComplete: { age: DAY_SECONDS, count: 1_000 },
  removeOnFail: { age: 7 * DAY_SECONDS },
};

const QUEUES: RegisterQueueOptions[] = [
  {
    name: EMAIL_QUEUE,
    defaultJobOptions: { attempts: 6, backoff: { type: 'exponential', delay: 15_000 }, ...RETENTION },
  },
  {
    name: CALL_QUEUE,
    defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, ...RETENTION },
  },
  {
    name: TEXT_QUEUE,
    defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 30_000 }, ...RETENTION },
  },
  {
    // Provider rate limits and outages are retried with a growing pause: 1, 2, 4, 8 min.
    name: INTEGRATION_SYNC_QUEUE,
    defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 60_000 }, ...RETENTION },
  },
  {
    // Slack rate limits and outages: 10 s, 20 s, 40 s, 80 s. An alert later than that is stale anyway.
    name: SLACK_QUEUE,
    defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 10_000 }, ...RETENTION },
  },
  {
    // An assistant turn is never repeated: it may already have done things, and the person can ask again.
    name: SLACK_ASSISTANT_QUEUE,
    defaultJobOptions: { attempts: 1, ...RETENTION },
  },
];

/**
 * One Redis connection shared by every queue and worker of this instance.
 * Without it each queue opens its own and each worker two, about 19 in all,
 * and a hosted Redis with a client limit (30 on small Redis Cloud plans)
 * runs out: then no job runs at all. A worker still opens its own blocking
 * connection (BullMQ needs one per worker), so the total is about 7.
 */
let sharedConnection: Redis | null = null;

const PRODUCERS = [EmailQueue, SlackQueue];
const WORKERS = [EmailWorker];

@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<QueueEnv, true>) => {
        sharedConnection ??= new Redis({
          ...redisOptions(config.getOrThrow('REDIS_URL', { infer: true })),
          connectionName: 'realtyva-queue',
          // Required by BullMQ workers on a shared connection.
          maxRetriesPerRequest: null,
        });
        sharedConnection.on('error', (error: Error) => new Logger('QueueModule').warn(`Redis error: ${error.message}`));
        return {
          connection: sharedConnection,
          prefix: config.get('QUEUE_PREFIX', { infer: true }),
          defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 1_000 }, ...RETENTION },
        };
      },
    }),
    BullModule.registerQueue(...QUEUES),
  ],
  providers: [...PRODUCERS, ...WORKERS],
  exports: [BullModule, ...PRODUCERS],
})
export class QueueModule implements OnApplicationShutdown {
  /** Queues and workers close first (module destroy); BullMQ leaves a shared connection open, so it is closed here. */
  async onApplicationShutdown(): Promise<void> {
    const connection = sharedConnection;
    sharedConnection = null;
    if (connection) await connection.quit().catch(() => connection.disconnect());
  }
}
