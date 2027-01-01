import { Queue, JobsOptions } from 'bullmq';
import { getEnv } from '../config/env';
import { createRedisClient } from '../db/redis';
import Redis from 'ioredis';

export const EMAIL_QUEUE_NAME = 'email-send-queue';
export const EMAIL_JOB_NAME = 'send-email';

export interface EmailJobData {
  emailId: string;
}

export interface EnqueueEmailJobItem {
  emailId: string;
  scheduledAt: Date;
  maxAttempts: number;
}

let emailQueue: Queue<EmailJobData> | null = null;
let queueRedis: Redis | null = null;

export function createEmailQueue(options?: {
  connection?: Redis;
  prefix?: string;
  queueName?: string;
}): Queue<EmailJobData> {
  const env = getEnv();
  const connection = options?.connection ?? createRedisClient();
  return new Queue<EmailJobData>(options?.queueName ?? EMAIL_QUEUE_NAME, {
    connection,
    prefix: options?.prefix ?? env.BULLMQ_PREFIX,
    defaultJobOptions: {
      attempts: env.MAX_RETRY_ATTEMPTS,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
      removeOnComplete: {
        age: 24 * 3600,
        count: 5000,
      },
      removeOnFail: {
        age: 7 * 24 * 3600,
        count: 5000,
      },
    },
  });
}

export function getEmailQueue(): Queue<EmailJobData> {
  if (!emailQueue) {
    queueRedis = createRedisClient();
    emailQueue = createEmailQueue({ connection: queueRedis });
  }
  return emailQueue;
}

export function buildEmailJobOptions(item: EnqueueEmailJobItem, nowMs = Date.now()): JobsOptions {
  const delay = Math.max(0, item.scheduledAt.getTime() - nowMs);
  return {
    jobId: item.emailId, // Deterministic job ID prevents duplicate queue entries
    delay,
    attempts: item.maxAttempts,
    backoff: {
      type: 'exponential',
      delay: 5000,
    },
  };
}

export async function enqueueEmailJobsBulk(
  queue: Queue<EmailJobData>,
  items: EnqueueEmailJobItem[],
  chunkSize = 250,
): Promise<void> {
  const nowMs = Date.now();
  for (let i = 0; i < items.length; i += chunkSize) {
    const chunk = items.slice(i, i + chunkSize);
    await queue.addBulk(
      chunk.map((item) => ({
        name: EMAIL_JOB_NAME,
        data: { emailId: item.emailId },
        opts: buildEmailJobOptions(item, nowMs),
      })),
    );
  }
}

export async function getQueueMetrics(queue: Queue<EmailJobData> = getEmailQueue()) {
  const [counts, paused] = await Promise.all([
    queue.getJobCounts('waiting', 'delayed', 'active', 'completed', 'failed', 'paused'),
    queue.isPaused(),
  ]);
  return {
    waiting: counts.waiting ?? 0,
    delayed: counts.delayed ?? 0,
    active: counts.active ?? 0,
    completed: counts.completed ?? 0,
    failed: counts.failed ?? 0,
    paused: paused ? 1 : (counts.paused ?? 0),
  };
}

export async function closeEmailQueue(): Promise<void> {
  if (emailQueue) {
    await emailQueue.close();
    emailQueue = null;
  }
  if (queueRedis) {
    try {
      await queueRedis.quit();
    } catch {
      queueRedis.disconnect();
    }
    queueRedis = null;
  }
}
