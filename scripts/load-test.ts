import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import Redis from 'ioredis';
import { PrismaClient } from '@prisma/client';
import { createEmailQueue } from '../backend/src/queue/queue';
import { OutboxDispatcher } from '../backend/src/queue/outboxDispatcher';
import { createEmailWorker } from '../backend/src/queue/worker';
import { DistributedRateLimiter } from '../backend/src/rateLimiter/hourlyLimiter';
import { SendMailInput, SendMailResult, SmtpTransportAdapter } from '../backend/src/services/smtpService';

dotenv.config({ path: path.resolve(__dirname, '../backend/.env') });

/**
 * Isolated load test for 1000+ synthetic email jobs scheduled at approximately the same time.
 * Uses an in-memory isolated test transport (NEVER sends 1000 real SMTP requests to Ethereal).
 */
async function main() {
  const totalJobs = Number(process.env.LOAD_TEST_COUNT ?? 1000);
  const hourlyLimit = Number(process.env.LOAD_TEST_HOURLY_LIMIT ?? 1200);
  const minDelayMs = Number(process.env.LOAD_TEST_MIN_DELAY_MS ?? 0);
  const concurrency = Number(process.env.LOAD_TEST_CONCURRENCY ?? 10);

  const dbUrl = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
  const redisUrl = process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? 'redis://localhost:6379';
  if (!dbUrl) {
    throw new Error('Set TEST_DATABASE_URL or DATABASE_URL before running the load test.');
  }

  // Ensure config validation passes for isolated run
  process.env.NODE_ENV = 'test';
  process.env.SMTP_TRANSPORT_MODE = 'json-test';
  process.env.SESSION_SECRET ??= 'load-test-session-secret-min-32-chars';
  process.env.ENCRYPTION_KEY ??= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  process.env.GOOGLE_CLIENT_ID ??= 'load-test-client-id';
  process.env.GOOGLE_CLIENT_SECRET ??= 'load-test-client-secret';
  process.env.GOOGLE_CALLBACK_URL ??= 'http://localhost:4000/api/auth/google/callback';

  const prefix = `ri_load_${Date.now()}`;
  const rlPrefix = `rl_load_${Date.now()}`;

  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  const queueRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const workerRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const rlRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });

  const queue = createEmailQueue({ connection: queueRedis, prefix });
  const rateLimiter = new DistributedRateLimiter(rlRedis, rlPrefix);
  const dispatcher = new OutboxDispatcher({ prisma, queue, batchSize: 250, pollIntervalMs: 500 });

  const sentIds = new Set<string>();
  let duplicateAttempts = 0;
  let active = 0;
  let maxObservedConcurrency = 0;
  const sendStarts: number[] = [];

  const isolatedTransport: SmtpTransportAdapter = {
    async send(input: SendMailInput): Promise<SendMailResult> {
      const t = Date.now();
      sendStarts.push(t);
      if (sentIds.has(input.messageId)) {
        duplicateAttempts += 1;
      } else {
        sentIds.add(input.messageId);
      }
      active += 1;
      maxObservedConcurrency = Math.max(maxObservedConcurrency, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return { messageId: input.messageId, previewUrl: null, response: '250 OK isolated-load-test' };
    },
  };

  const user = await prisma.user.create({
    data: {
      googleId: `load-${Date.now()}`,
      name: 'Load Test User',
      email: `load-${Date.now()}@test.local`,
    },
  });
  const sender = await prisma.sender.create({
    data: {
      userId: user.id,
      name: 'Load Sender',
      email: `load-sender-${Date.now()}@test.local`,
      isActive: true,
    },
  });
  const campaign = await prisma.campaign.create({
    data: {
      userId: user.id,
      senderId: sender.id,
      subject: 'Load Test Campaign',
      body: 'Synthetic load test body',
      startTime: new Date(),
      delayBetweenEmails: minDelayMs,
      hourlyLimit,
      totalRecipients: totalJobs,
    },
  });

  const enqueueStart = Date.now();
  const emails = Array.from({ length: totalJobs }, (_, idx) => {
    const id = crypto.randomUUID();
    const now = new Date();
    return {
      id,
      userId: user.id,
      campaignId: campaign.id,
      senderId: sender.id,
      recipient: `user-${idx}@loadtest.local`,
      subject: `Load Test #${idx}`,
      body: 'Synthetic load test message',
      originalScheduledAt: now,
      scheduledAt: now,
      status: 'SCHEDULED' as const,
      attempts: 0,
      maxAttempts: 3,
      messageId: `<${id}@reachinbox.local>`,
    };
  });

  await prisma.$transaction(async (tx) => {
    for (let i = 0; i < emails.length; i += 500) {
      const slice = emails.slice(i, i + 500);
      await tx.email.createMany({ data: slice });
      await tx.outboxEvent.createMany({
        data: slice.map((e) => ({ id: crypto.randomUUID(), emailId: e.id, status: 'PENDING' as const })),
      });
    }
  });

  while ((await dispatcher.drainOnce()) > 0) {
    // flush all outbox rows in bounded batches
  }
  const dbAndEnqueueDurationMs = Date.now() - enqueueStart;
  const peakQueueDepth = await queue.getWaitingCount();

  const workerStart = Date.now();
  const worker = createEmailWorker({
    connection: workerRedis,
    prisma,
    rateLimiter,
    smtpAdapter: isolatedTransport,
    concurrency,
    prefix,
    globalHourlyLimit: hourlyLimit,
    senderHourlyLimit: hourlyLimit,
    minGlobalGapMs: minDelayMs,
    rateLimitPrefix: rlPrefix,
  });

  const timeoutMs = 120_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const remaining = await prisma.email.count({
      where: {
        campaignId: campaign.id,
        status: { in: ['SCHEDULED', 'PROCESSING', 'RETRYING'] },
      },
    });
    if (remaining === 0) break;
    await new Promise((r) => setTimeout(r, 250));
  }

  const workerDurationMs = Date.now() - workerStart;
  await worker.close();

  const grouped = await prisma.email.groupBy({
    by: ['status'],
    where: { campaignId: campaign.id },
    _count: { status: true },
  });

  const sortedStarts = [...sendStarts].sort((a, b) => a - b);
  let minObservedIntervalMs: number | null = null;
  for (let i = 1; i < sortedStarts.length; i += 1) {
    const diff = sortedStarts[i]! - sortedStarts[i - 1]!;
    if (minObservedIntervalMs === null || diff < minObservedIntervalMs) {
      minObservedIntervalMs = diff;
    }
  }

  const statusCounts = Object.fromEntries(grouped.map((g) => [g.status, g._count.status]));

  const report = {
    executedAt: new Date().toISOString(),
    config: { totalJobs, hourlyLimit, minDelayMs, concurrency },
    results: {
      acceptedJobs: totalJobs,
      dbAndEnqueueDurationMs,
      workerDurationMs,
      peakQueueDepth,
      completedJobs: statusCounts.SENT ?? 0,
      delayedRateLimitedJobs: statusCounts.RATE_LIMITED ?? 0,
      failedJobs: statusCounts.FAILED ?? 0,
      duplicateSendAttempts: duplicateAttempts,
      maxObservedConcurrency,
      minObservedSendStartIntervalMs: minObservedIntervalMs,
      hourlyRateLimitCompliant: (statusCounts.SENT ?? 0) <= hourlyLimit,
      statusCounts,
    },
  };

  const reportsDir = path.resolve(__dirname, '../reports');
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(path.join(reportsDir, 'load-test-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));

  // Cleanup synthetic records & Redis namespace
  await prisma.campaign.delete({ where: { id: campaign.id } });
  await prisma.sender.delete({ where: { id: sender.id } });
  await prisma.user.delete({ where: { id: user.id } });
  await queue.obliterate({ force: true });
  const rlKeys = await rlRedis.keys(`${rlPrefix}:*`);
  if (rlKeys.length > 0) await rlRedis.del(...rlKeys);

  await queue.close();
  await queueRedis.quit();
  await workerRedis.quit();
  await rlRedis.quit();
  await prisma.$disconnect();
}

main().catch((err) => {
  console.error('Load test failed:', err);
  process.exit(1);
});
