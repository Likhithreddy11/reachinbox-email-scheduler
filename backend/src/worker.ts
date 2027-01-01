import { getEnv } from './config/env';
import { logger } from './config/logger';
import { checkDatabaseHealth, disconnectPrisma, getPrisma } from './db/prisma';
import { createRedisClient } from './db/redis';
import { DistributedRateLimiter } from './rateLimiter/hourlyLimiter';
import { closeEmailQueue, getEmailQueue } from './queue/queue';
import { OutboxDispatcher } from './queue/outboxDispatcher';
import { reconcileStartup } from './queue/reconciliation';
import { createEmailWorker } from './queue/worker';
import { NodemailerSmtpAdapter } from './services/smtpService';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const prisma = getPrisma();
  const queue = getEmailQueue();

  const workerRedis = createRedisClient();
  const rateLimitRedis = createRedisClient();

  // Verify database and Redis connectivity independently of the API service
  const [postgresReady, redisReady] = await Promise.all([
    checkDatabaseHealth(),
    rateLimitRedis
      .ping()
      .then((res) => res === 'PONG')
      .catch(() => false),
  ]);
  logger.info(
    { postgres: postgresReady, redis: redisReady },
    'Worker dependency connectivity check completed',
  );

  const rateLimiter = new DistributedRateLimiter(rateLimitRedis, env.RATE_LIMIT_PREFIX);
  const smtpAdapter = new NodemailerSmtpAdapter();

  const outboxDispatcher = new OutboxDispatcher({
    prisma,
    queue,
    batchSize: env.OUTBOX_BATCH_SIZE,
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
  });

  // Reconcile pending outbox events, stale mid-send rows, and missing BullMQ jobs on startup
  try {
    await reconcileStartup({
      prisma,
      queue,
      outboxDispatcher,
      stalledLeaseMs: env.STALLED_PROCESSING_LEASE_MS,
    });
  } catch (err) {
    logger.warn({ err }, 'Initial startup reconciliation encountered an error; continuing');
  }

  outboxDispatcher.start();

  const worker = createEmailWorker({
    connection: workerRedis,
    prisma,
    rateLimiter,
    smtpAdapter,
    concurrency: env.WORKER_CONCURRENCY,
    prefix: env.BULLMQ_PREFIX,
  });

  logger.info(
    {
      concurrency: env.WORKER_CONCURRENCY,
      minEmailDelayMs: env.MIN_EMAIL_DELAY_MS,
      maxEmailsPerHour: env.MAX_EMAILS_PER_HOUR,
      maxEmailsPerHourPerSender: env.MAX_EMAILS_PER_HOUR_PER_SENDER,
      smtpTransportMode: env.SMTP_TRANSPORT_MODE,
    },
    'ReachInbox BullMQ email worker started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful worker shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.error('Forced worker shutdown after timeout');
      process.exit(1);
    }, 20_000);
    forceTimer.unref();

    await worker.close();
    await outboxDispatcher.stop();
    await smtpAdapter.close?.();
    await closeEmailQueue();

    for (const client of [workerRedis, rateLimitRedis]) {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }

    await disconnectPrisma();
    logger.info('Graceful worker shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Fatal error during worker startup');
  process.exit(1);
});
