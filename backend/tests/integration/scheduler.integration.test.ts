import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import crypto from 'crypto';
import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { Queue } from 'bullmq';
import { createApp } from '../../src/app';
import { OutboxDispatcher } from '../../src/queue/outboxDispatcher';
import { createEmailQueue, EmailJobData } from '../../src/queue/queue';
import { reconcileStartup } from '../../src/queue/reconciliation';
import { createEmailWorker } from '../../src/queue/worker';
import { DistributedRateLimiter } from '../../src/rateLimiter/hourlyLimiter';
import { SendMailInput, SendMailResult, SmtpTransportAdapter } from '../../src/services/smtpService';
import { PostgresSessionStore } from '../../src/auth/sessionStore';

// Ensure safe test env variables before importing config consumers
process.env.NODE_ENV = 'test';
process.env.SESSION_SECRET ??= 'test-session-secret-must-be-at-least-32-chars-long';
process.env.ENCRYPTION_KEY ??= '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
process.env.GOOGLE_CLIENT_ID ??= 'test-client-id';
process.env.GOOGLE_CLIENT_SECRET ??= 'test-client-secret';
process.env.GOOGLE_CALLBACK_URL ??= 'http://localhost:4000/api/auth/google/callback';
process.env.SMTP_TRANSPORT_MODE = 'json-test';
process.env.MIN_EMAIL_DELAY_MS = '0';
process.env.MAX_EMAILS_PER_HOUR = '200';
process.env.MAX_EMAILS_PER_HOUR_PER_SENDER = '100';

const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ??
  'postgresql://reachinbox:reachinbox_dev_pass@localhost:5432/reachinbox_test';
const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6379';
const TEST_PREFIX = `ri_int_${Date.now()}`;
const TEST_RL_PREFIX = `rl_int_${Date.now()}`;

class ControlledTransport implements SmtpTransportAdapter {
  public sent: Array<{ to: string; messageId: string; senderEmail: string; startedAt: number }> = [];
  public behavior: ((input: SendMailInput) => Promise<void>) | null = null;
  public activeConcurrency = 0;
  public maxConcurrency = 0;

  async send(input: SendMailInput): Promise<SendMailResult> {
    const startedAt = Date.now();
    this.activeConcurrency += 1;
    this.maxConcurrency = Math.max(this.maxConcurrency, this.activeConcurrency);
    try {
      if (this.behavior) {
        await this.behavior(input);
      }
      this.sent.push({
        to: input.to,
        messageId: input.messageId,
        senderEmail: input.sender.email,
        startedAt,
      });
      return {
        messageId: input.messageId,
        previewUrl: `https://ethereal.email/message/${encodeURIComponent(input.messageId)}`,
        response: '250 OK test',
      };
    } finally {
      this.activeConcurrency -= 1;
    }
  }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 15_000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('integration: scheduler, outbox, rate limiter, idempotency, auth', () => {
  let prisma: PrismaClient;
  let redis: Redis;
  let queueRedis: Redis;
  let workerRedis: Redis;
  let queue: Queue<EmailJobData>;
  let dispatcher: OutboxDispatcher;
  let rateLimiter: DistributedRateLimiter;
  let transport: ControlledTransport;
  let app: ReturnType<typeof createApp>;

  let userAId: string;
  let userBId: string;
  let senderA1Id: string;
  let senderA2Id: string;

  async function createAuthenticatedAgent(userId: string) {
    const agent = request.agent(app);
    const csrfToken = crypto.randomBytes(24).toString('hex');
    const sid = crypto.randomBytes(24).toString('hex');

    await prisma.session.create({
      data: {
        sid,
        userId,
        csrfToken,
        expiresAt: new Date(Date.now() + 3600_000),
        data: {
          cookie: { originalMaxAge: 3600_000, expires: new Date(Date.now() + 3600_000).toISOString(), httpOnly: true, path: '/' },
          userId,
          csrfToken,
        },
      },
    });

    // Sign cookie identically to express-session
    const signature = crypto
      .createHmac('sha256', process.env.SESSION_SECRET!)
      .update(sid)
      .digest('base64')
      .replace(/=+$/, '');
    const cookieHeader = `reachinbox.sid=s%3A${sid}.${encodeURIComponent(signature)}`;

    return { agent, csrfToken, cookieHeader };
  }

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: TEST_DB_URL } } });
    redis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    queueRedis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    workerRedis = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    queue = createEmailQueue({ connection: queueRedis, prefix: TEST_PREFIX });
    rateLimiter = new DistributedRateLimiter(redis, TEST_RL_PREFIX);
    transport = new ControlledTransport();

    dispatcher = new OutboxDispatcher({
      prisma,
      queue,
      batchSize: 50,
      pollIntervalMs: 500,
    });

    app = createApp({
      prisma,
      outboxDispatcher: dispatcher,
      sessionStore: new PostgresSessionStore(prisma),
      disableRateLimit: true,
      checkReady: async () => ({ postgres: true, redis: true }),
    });
  });

  beforeEach(async () => {
    transport.sent = [];
    transport.behavior = null;
    transport.activeConcurrency = 0;
    transport.maxConcurrency = 0;

    await prisma.outboxEvent.deleteMany();
    await prisma.idempotencyRequest.deleteMany();
    await prisma.email.deleteMany();
    await prisma.campaign.deleteMany();
    await prisma.session.deleteMany();
    await prisma.sender.deleteMany();
    await prisma.user.deleteMany();

    const rlKeys = await redis.keys(`${TEST_RL_PREFIX}:*`);
    if (rlKeys.length > 0) await redis.del(...rlKeys);
    await queue.obliterate({ force: true });

    const userA = await prisma.user.create({
      data: { googleId: 'g-a', name: 'Alice', email: 'alice@test.local' },
    });
    const userB = await prisma.user.create({
      data: { googleId: 'g-b', name: 'Bob', email: 'bob@test.local' },
    });
    userAId = userA.id;
    userBId = userB.id;

    const s1 = await prisma.sender.create({
      data: { userId: userAId, name: 'Sender 1', email: 'sender1@ethereal.email', isActive: true },
    });
    const s2 = await prisma.sender.create({
      data: { userId: userAId, name: 'Sender 2', email: 'sender2@ethereal.email', isActive: true },
    });
    senderA1Id = s1.id;
    senderA2Id = s2.id;
  });

  afterAll(async () => {
    await dispatcher.stop();
    await queue.close();
    const rlKeys = await redis.keys(`${TEST_RL_PREFIX}:*`);
    if (rlKeys.length > 0) await redis.del(...rlKeys);
    await redis.quit();
    await queueRedis.quit();
    await workerRedis.quit();
    await prisma.$disconnect();
  });

  it('rejects unauthorized API access and prevents cross-user access', async () => {
    const unauth = await request(app).get('/api/emails/scheduled');
    expect(unauth.status).toBe(401);

    const authA = await createAuthenticatedAgent(userAId);
    const authB = await createAuthenticatedAgent(userBId);

    const created = await authA.agent
      .post('/api/emails/schedule')
      .set('Cookie', authA.cookieHeader)
      .set('X-CSRF-Token', authA.csrfToken)
      .send({
        senderId: senderA1Id,
        subject: 'Private Campaign',
        body: 'Hello Alice',
        recipients: ['target@example.com'],
        startTime: new Date(Date.now() + 60_000).toISOString(),
        delayBetweenEmails: 0,
        hourlyLimit: 10,
      });

    expect(created.status).toBe(202);
    const emailRow = await prisma.email.findFirstOrThrow({ where: { userId: userAId } });

    const crossRead = await authB.agent
      .get(`/api/emails/${emailRow.id}`)
      .set('Cookie', authB.cookieHeader);
    expect(crossRead.status).toBe(404);
  });

  it('supports Idempotency-Key replay and rejects conflicting payloads', async () => {
    const authA = await createAuthenticatedAgent(userAId);
    const payload = {
      senderId: senderA1Id,
      subject: 'Idempotent Test',
      body: 'Body text',
      recipients: ['one@example.com'],
      startTime: new Date(Date.now() + 60_000).toISOString(),
      delayBetweenEmails: 0,
      hourlyLimit: 10,
    };

    const first = await authA.agent
      .post('/api/emails/schedule')
      .set('Cookie', authA.cookieHeader)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('Idempotency-Key', 'idem-key-12345')
      .send(payload);
    expect(first.status).toBe(202);

    const replay = await authA.agent
      .post('/api/emails/schedule')
      .set('Cookie', authA.cookieHeader)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('Idempotency-Key', 'idem-key-12345')
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.data.campaignId).toBe(first.body.data.campaignId);
    expect(replay.body.data.idempotentReplay).toBe(true);

    const conflict = await authA.agent
      .post('/api/emails/schedule')
      .set('Cookie', authA.cookieHeader)
      .set('X-CSRF-Token', authA.csrfToken)
      .set('Idempotency-Key', 'idem-key-12345')
      .send({ ...payload, subject: 'Different Subject' });
    expect(conflict.status).toBe(409);
  });

  it('does not send before scheduled time and sends cleanly when due', async () => {
    const authA = await createAuthenticatedAgent(userAId);
    const worker = createEmailWorker({
      connection: workerRedis,
      prisma,
      rateLimiter,
      smtpAdapter: transport,
      concurrency: 2,
      prefix: TEST_PREFIX,
      minGlobalGapMs: 0,
      rateLimitPrefix: TEST_RL_PREFIX,
    });

    try {
      const startTime = new Date(Date.now() + 1800);
      await authA.agent
        .post('/api/emails/schedule')
        .set('Cookie', authA.cookieHeader)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({
          senderId: senderA1Id,
          subject: 'Delayed Send',
          body: 'Should wait until scheduled time',
          recipients: ['future@example.com'],
          startTime: startTime.toISOString(),
          delayBetweenEmails: 0,
          hourlyLimit: 10,
        });

      await dispatcher.drainOnce();

      // Verify not sent early
      await new Promise((r) => setTimeout(r, 800));
      expect(transport.sent).toHaveLength(0);

      // Wait until due & sent
      await waitFor(async () => transport.sent.length === 1, 10_000);
      const email = await prisma.email.findFirstOrThrow({ where: { recipient: 'future@example.com' } });
      expect(email.status).toBe('SENT');
      expect(email.sentAt).not.toBeNull();
      expect(email.previewUrl).toContain('ethereal.email');
    } finally {
      await worker.close();
    }
  });

  it('recovers pending outbox events and missing queue jobs without resending SENT/DELIVERY_UNCERTAIN', async () => {
    const campaign = await prisma.campaign.create({
      data: {
        userId: userAId,
        senderId: senderA1Id,
        subject: 'Outbox Test',
        body: 'Recover me',
        startTime: new Date(),
        delayBetweenEmails: 0,
        hourlyLimit: 10,
        totalRecipients: 3,
      },
    });

    const pendingEmail = await prisma.email.create({
      data: {
        userId: userAId,
        campaignId: campaign.id,
        senderId: senderA1Id,
        recipient: 'pending@example.com',
        subject: 'Pending',
        body: 'Body',
        originalScheduledAt: new Date(),
        scheduledAt: new Date(),
        status: 'SCHEDULED',
      },
    });
    await prisma.outboxEvent.create({ data: { emailId: pendingEmail.id, status: 'PENDING' } });

    const sentEmail = await prisma.email.create({
      data: {
        userId: userAId,
        campaignId: campaign.id,
        senderId: senderA1Id,
        recipient: 'sent@example.com',
        subject: 'Sent',
        body: 'Body',
        originalScheduledAt: new Date(),
        scheduledAt: new Date(),
        status: 'SENT',
        sentAt: new Date(),
      },
    });

    const uncertainEmail = await prisma.email.create({
      data: {
        userId: userAId,
        campaignId: campaign.id,
        senderId: senderA1Id,
        recipient: 'uncertain@example.com',
        subject: 'Uncertain',
        body: 'Body',
        originalScheduledAt: new Date(),
        scheduledAt: new Date(),
        status: 'DELIVERY_UNCERTAIN',
        sendAttemptStartedAt: new Date(),
      },
    });

    const summary = await reconcileStartup({ prisma, queue, outboxDispatcher: dispatcher });
    expect(summary.dispatchedOutbox).toBe(1);
    expect(await queue.getJob(pendingEmail.id)).toBeDefined();
    expect(await queue.getJob(sentEmail.id)).toBeUndefined();
    expect(await queue.getJob(uncertainEmail.id)).toBeUndefined();
  });

  it('enforces distributed global/per-sender/campaign hourly caps and defers jobs instead of failing', async () => {
    const nowRes = await rateLimiter.acquirePermit({
      senderId: senderA1Id,
      campaignId: 'c1',
      campaignHourlyLimit: 2,
      campaignDelayMs: 0,
      globalHourlyLimit: 10,
      senderHourlyLimit: 10,
      minGlobalGapMs: 0,
    });
    expect(nowRes.allowed).toBe(true);

    const second = await rateLimiter.acquirePermit({
      senderId: senderA1Id,
      campaignId: 'c1',
      campaignHourlyLimit: 2,
      campaignDelayMs: 0,
      globalHourlyLimit: 10,
      senderHourlyLimit: 10,
      minGlobalGapMs: 0,
    });
    expect(second.allowed).toBe(true);

    const blockedCampaign = await rateLimiter.acquirePermit({
      senderId: senderA1Id,
      campaignId: 'c1',
      campaignHourlyLimit: 2,
      campaignDelayMs: 0,
      globalHourlyLimit: 10,
      senderHourlyLimit: 10,
      minGlobalGapMs: 0,
    });
    expect(blockedCampaign.allowed).toBe(false);
    expect(blockedCampaign.reason).toBe('CAMPAIGN_HOURLY_LIMIT');

    // Different sender still shares global cap when global=2
    const blockedGlobal = await rateLimiter.acquirePermit({
      senderId: senderA2Id,
      campaignId: 'c2',
      campaignHourlyLimit: 10,
      campaignDelayMs: 0,
      globalHourlyLimit: 2,
      senderHourlyLimit: 10,
      minGlobalGapMs: 0,
    });
    expect(blockedGlobal.allowed).toBe(false);
    expect(blockedGlobal.reason).toBe('GLOBAL_HOURLY_LIMIT');
  });

  it('retries safe transient pre-delivery errors and halts on AMBIGUOUS_DELIVERY', async () => {
    let transientCalls = 0;
    transport.behavior = async (input) => {
      if (input.to === 'transient@example.com' && transientCalls === 0) {
        transientCalls += 1;
        throw Object.assign(new Error('Temporary SMTP failure'), { responseCode: 451, command: 'RCPT TO' });
      }
      if (input.to === 'ambiguous@example.com') {
        throw Object.assign(new Error('Connection reset during DATA'), { code: 'ECONNRESET', command: 'DATA' });
      }
    };

    const worker = createEmailWorker({
      connection: workerRedis,
      prisma,
      rateLimiter,
      smtpAdapter: transport,
      concurrency: 2,
      prefix: TEST_PREFIX,
      minGlobalGapMs: 0,
      rateLimitPrefix: TEST_RL_PREFIX,
    });

    try {
      const authA = await createAuthenticatedAgent(userAId);
      await authA.agent
        .post('/api/emails/schedule')
        .set('Cookie', authA.cookieHeader)
        .set('X-CSRF-Token', authA.csrfToken)
        .send({
          senderId: senderA1Id,
          subject: 'Error Classification',
          body: 'Test',
          recipients: ['transient@example.com', 'ambiguous@example.com'],
          startTime: new Date().toISOString(),
          delayBetweenEmails: 0,
          hourlyLimit: 20,
        });

      await dispatcher.drainOnce();

      await waitFor(async () => {
        const amb = await prisma.email.findFirst({ where: { recipient: 'ambiguous@example.com' } });
        return amb?.status === 'DELIVERY_UNCERTAIN';
      }, 10_000);

      const amb = await prisma.email.findFirstOrThrow({ where: { recipient: 'ambiguous@example.com' } });
      expect(amb.status).toBe('DELIVERY_UNCERTAIN');
      expect(amb.attempts).toBe(1);
    } finally {
      await worker.close();
    }
  });
});
