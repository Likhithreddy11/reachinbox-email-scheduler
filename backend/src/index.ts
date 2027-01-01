import http from 'http';
import { getEnv } from './config/env';
import { logger } from './config/logger';
import { checkDatabaseHealth, disconnectPrisma, getPrisma } from './db/prisma';
import { checkRedisHealth, disconnectRedis } from './db/redis';
import { PostgresSessionStore } from './auth/sessionStore';
import { closeEmailQueue, getEmailQueue } from './queue/queue';
import { OutboxDispatcher } from './queue/outboxDispatcher';
import { createApp } from './app';

async function bootstrap(): Promise<void> {
  const env = getEnv();
  const prisma = getPrisma();
  const queue = getEmailQueue();

  const outboxDispatcher = new OutboxDispatcher({
    prisma,
    queue,
    batchSize: env.OUTBOX_BATCH_SIZE,
    pollIntervalMs: env.OUTBOX_POLL_INTERVAL_MS,
  });

  const sessionStore = new PostgresSessionStore(prisma, env.SESSION_TTL_MS);
  sessionStore.startCleanup();

  const app = createApp({
    prisma,
    outboxDispatcher,
    sessionStore,
    checkReady: async () => {
      const [postgres, redis] = await Promise.all([checkDatabaseHealth(), checkRedisHealth()]);
      return { postgres, redis };
    },
  });

  // Start durable outbox dispatcher so pending DB commits are flushed immediately to BullMQ
  outboxDispatcher.start();

  const host = process.env.HOST?.trim() || '0.0.0.0';
  const server = http.createServer(app);
  server.listen(env.PORT, host, () => {
    logger.info(
      {
        port: env.PORT,
        host,
        env: env.NODE_ENV,
        frontendUrl: env.FRONTEND_URL,
        apiPublicUrl: env.API_PUBLIC_URL,
        trustProxy: env.TRUST_PROXY,
        cookieSameSite: env.SESSION_COOKIE_SAME_SITE,
      },
      'ReachInbox Scheduler API listening',
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful API shutdown initiated');

    const forceTimer = setTimeout(() => {
      logger.error('Forced API shutdown after timeout');
      process.exit(1);
    }, 15_000);
    forceTimer.unref();

    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });

    sessionStore.stopCleanup();
    await outboxDispatcher.stop();
    await closeEmailQueue();
    await disconnectRedis();
    await disconnectPrisma();

    logger.info('Graceful API shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch((err) => {
  logger.error({ err }, 'Fatal error during API startup');
  process.exit(1);
});
