import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { DelayedError, Job, Worker } from 'bullmq';
import Redis from 'ioredis';
import { getEnv } from '../config/env';
import { logger } from '../config/logger';
import { DistributedRateLimiter } from '../rateLimiter/hourlyLimiter';
import {
  buildStableMessageId,
  classifySmtpError,
  NodemailerSmtpAdapter,
  SmtpTransportAdapter,
} from '../services/smtpService';
import { sanitizeErrorMessage } from '../utils/errors';
import { EMAIL_QUEUE_NAME, EmailJobData } from './queue';

export interface EmailProcessorDeps {
  prisma: PrismaClient;
  rateLimiter: DistributedRateLimiter;
  smtpAdapter: SmtpTransportAdapter;
  globalHourlyLimit?: number;
  senderHourlyLimit?: number;
  minGlobalGapMs?: number;
  rateLimitPrefix?: string;
  onMetric?: (event: {
    emailId: string;
    outcome: 'SENT' | 'RATE_LIMITED' | 'RETRYING' | 'FAILED' | 'DELIVERY_UNCERTAIN' | 'SKIPPED';
    timestampMs: number;
    sendStartMs?: number;
    sendEndMs?: number;
  }) => void;
}

export function createEmailJobProcessor(deps: EmailProcessorDeps) {
  const { prisma, rateLimiter, smtpAdapter } = deps;

  return async function processEmailJob(job: Job<EmailJobData>, token?: string): Promise<void> {
    const emailId = job.data.emailId;
    const processingToken = crypto.randomUUID();
    const log = logger.child({ jobId: job.id, emailId, attempt: job.attemptsMade + 1 });

    // 1. Exclusive atomic claim — prevents concurrent workers from processing the same email
    const claimedRows = await prisma.$queryRaw<Array<{ id: string }>>`
      UPDATE emails
      SET status = 'PROCESSING',
          processing_token = ${processingToken}::uuid,
          processing_started_at = NOW(),
          updated_at = NOW()
      WHERE id = ${emailId}::uuid
        AND status IN ('SCHEDULED', 'RETRYING', 'RATE_LIMITED')
      RETURNING id
    `;

    if (claimedRows.length === 0) {
      const current = await prisma.email.findUnique({
        where: { id: emailId },
        select: { status: true },
      });
      log.info({ currentStatus: current?.status ?? 'MISSING' }, 'Skipping non-claimable email job');
      deps.onMetric?.({ emailId, outcome: 'SKIPPED', timestampMs: Date.now() });
      return;
    }

    // 2. Load email, campaign, and sender metadata
    const email = await prisma.email.findUnique({
      where: { id: emailId },
      include: {
        campaign: {
          select: {
            id: true,
            delayBetweenEmails: true,
            hourlyLimit: true,
          },
        },
        sender: {
          select: {
            id: true,
            name: true,
            email: true,
            credentialRef: true,
            smtpHost: true,
            smtpPort: true,
            smtpSecure: true,
            smtpUser: true,
            smtpPassEncrypted: true,
            isActive: true,
          },
        },
      },
    });

    if (!email) {
      return;
    }

    if (!email.sender.isActive) {
      await prisma.email.updateMany({
        where: { id: emailId, processingToken },
        data: {
          status: 'FAILED',
          processingToken: null,
          errorMessage: 'Selected sender account is inactive.',
        },
      });
      deps.onMetric?.({ emailId, outcome: 'FAILED', timestampMs: Date.now() });
      return;
    }

    // 3. Acquire atomic distributed rate-limit permit BEFORE starting SMTP send attempt
    let permit;
    try {
      permit = await rateLimiter.acquirePermit({
        senderId: email.sender.id,
        campaignId: email.campaign.id,
        campaignHourlyLimit: email.campaign.hourlyLimit,
        campaignDelayMs: email.campaign.delayBetweenEmails,
        globalHourlyLimit: deps.globalHourlyLimit,
        senderHourlyLimit: deps.senderHourlyLimit,
        minGlobalGapMs: deps.minGlobalGapMs,
        prefix: deps.rateLimitPrefix,
      });
    } catch (err) {
      // Redis error before SMTP was touched -> release claim safely back to RETRYING
      await prisma.email.updateMany({
        where: { id: emailId, processingToken },
        data: {
          status: 'RETRYING',
          processingToken: null,
          processingStartedAt: null,
          errorMessage: sanitizeErrorMessage(err),
        },
      });
      throw err;
    }

    if (!permit.allowed) {
      // Add small deterministic jitter on hourly rollovers to prevent thundering herd
      const jitterMs =
        permit.reason === 'MIN_DELAY'
          ? 25 + Math.floor(Math.random() * 50)
          : 200 + Math.floor(Math.random() * 1500);
      const nextEligibleMs = Math.max(permit.timestampMs + jitterMs, Date.now() + 250);

      await prisma.email.updateMany({
        where: { id: emailId, processingToken },
        data: {
          status: 'RATE_LIMITED',
          scheduledAt: new Date(nextEligibleMs),
          processingToken: null,
          processingStartedAt: null,
          errorMessage: `Deferred due to ${permit.reason}`,
        },
      });

      log.info(
        { reason: permit.reason, nextEligibleAt: new Date(nextEligibleMs).toISOString(), counts: permit.counts },
        'Rate limit reached; deferring job without consuming retry attempts',
      );
      deps.onMetric?.({ emailId, outcome: 'RATE_LIMITED', timestampMs: Date.now() });

      // Move job back to delayed state with worker token and throw DelayedError (BullMQ v5 contract)
      if (token) {
        await job.moveToDelayed(nextEligibleMs, token);
      } else {
        await job.moveToDelayed(nextEligibleMs);
      }
      throw new DelayedError();
    }

    // 4. Persist durable send-attempt state and stable Message-ID BEFORE calling SMTP
    const messageId = email.messageId ?? buildStableMessageId(email.id);
    const sendStartMs = Date.now();

    const preSendUpdate = await prisma.email.updateMany({
      where: { id: emailId, processingToken },
      data: {
        attempts: { increment: 1 },
        messageId,
        sendAttemptStartedAt: new Date(sendStartMs),
        errorMessage: null,
      },
    });

    if (preSendUpdate.count === 0) {
      log.warn('Lost processing ownership before SMTP send; aborting');
      deps.onMetric?.({ emailId, outcome: 'SKIPPED', timestampMs: Date.now() });
      return;
    }

    const updatedAttemptNumber = email.attempts + 1;

    // 5. Execute real SMTP send
    try {
      const result = await smtpAdapter.send({
        sender: email.sender,
        to: email.recipient,
        subject: email.subject,
        body: email.body,
        messageId,
      });

      const sendEndMs = Date.now();

      await prisma.email.updateMany({
        where: { id: emailId, processingToken },
        data: {
          status: 'SENT',
          sentAt: new Date(sendEndMs),
          messageId: result.messageId,
          previewUrl: result.previewUrl,
          processingToken: null,
          errorMessage: null,
        },
      });

      log.info({ messageId: result.messageId, previewUrl: result.previewUrl }, 'Email sent successfully');
      deps.onMetric?.({
        emailId,
        outcome: 'SENT',
        timestampMs: sendEndMs,
        sendStartMs,
        sendEndMs,
      });
    } catch (err) {
      const classification = classifySmtpError(err);
      const safeMessage = sanitizeErrorMessage(err);

      if (classification === 'AMBIGUOUS_DELIVERY') {
        await prisma.email.updateMany({
          where: { id: emailId, processingToken },
          data: {
            status: 'DELIVERY_UNCERTAIN',
            processingToken: null,
            errorMessage: `Ambiguous SMTP outcome (manual check required before resend): ${safeMessage}`,
          },
        });
        log.error({ err: safeMessage, classification }, 'Ambiguous SMTP delivery; halting auto-retry');
        deps.onMetric?.({
          emailId,
          outcome: 'DELIVERY_UNCERTAIN',
          timestampMs: Date.now(),
          sendStartMs,
        });
        return;
      }

      if (classification === 'PERMANENT') {
        await prisma.email.updateMany({
          where: { id: emailId, processingToken },
          data: {
            status: 'FAILED',
            processingToken: null,
            errorMessage: safeMessage,
          },
        });
        log.warn({ err: safeMessage, classification }, 'Permanent SMTP failure; marking FAILED');
        deps.onMetric?.({ emailId, outcome: 'FAILED', timestampMs: Date.now(), sendStartMs });
        return;
      }

      // TRANSIENT_PRE_DELIVERY: safe to retry if attempts remain
      const canRetry = updatedAttemptNumber < email.maxAttempts;
      await prisma.email.updateMany({
        where: { id: emailId, processingToken },
        data: {
          status: canRetry ? 'RETRYING' : 'FAILED',
          processingToken: null,
          processingStartedAt: null,
          sendAttemptStartedAt: null, // Confirmed pre-delivery failure
          errorMessage: safeMessage,
        },
      });

      if (canRetry) {
        log.warn(
          { err: safeMessage, attempts: updatedAttemptNumber, maxAttempts: email.maxAttempts },
          'Transient pre-delivery SMTP error; retrying via BullMQ backoff',
        );
        deps.onMetric?.({ emailId, outcome: 'RETRYING', timestampMs: Date.now(), sendStartMs });
        throw err;
      } else {
        log.error(
          { err: safeMessage, attempts: updatedAttemptNumber },
          'Exhausted retry attempts on transient SMTP error; marking FAILED',
        );
        deps.onMetric?.({ emailId, outcome: 'FAILED', timestampMs: Date.now(), sendStartMs });
      }
    }
  };
}

export function createEmailWorker(options: {
  connection: Redis;
  prisma: PrismaClient;
  rateLimiter: DistributedRateLimiter;
  smtpAdapter?: SmtpTransportAdapter;
  concurrency?: number;
  prefix?: string;
  queueName?: string;
  globalHourlyLimit?: number;
  senderHourlyLimit?: number;
  minGlobalGapMs?: number;
  rateLimitPrefix?: string;
  onMetric?: EmailProcessorDeps['onMetric'];
}): Worker<EmailJobData> {
  const env = getEnv();
  const smtpAdapter = options.smtpAdapter ?? new NodemailerSmtpAdapter();
  const processor = createEmailJobProcessor({
    prisma: options.prisma,
    rateLimiter: options.rateLimiter,
    smtpAdapter,
    globalHourlyLimit: options.globalHourlyLimit,
    senderHourlyLimit: options.senderHourlyLimit,
    minGlobalGapMs: options.minGlobalGapMs,
    rateLimitPrefix: options.rateLimitPrefix,
    onMetric: options.onMetric,
  });

  const worker = new Worker<EmailJobData>(options.queueName ?? EMAIL_QUEUE_NAME, processor, {
    connection: options.connection,
    prefix: options.prefix ?? env.BULLMQ_PREFIX,
    concurrency: options.concurrency ?? env.WORKER_CONCURRENCY,
    stalledInterval: 30_000,
    maxStalledCount: 2,
    lockDuration: 60_000,
  });

  worker.on('stalled', (jobId) => {
    logger.warn({ jobId }, 'BullMQ job detected as stalled');
  });

  worker.on('failed', (job, err) => {
    logger.error(
      { jobId: job?.id, emailId: job?.data?.emailId, err: sanitizeErrorMessage(err) },
      'BullMQ job failed',
    );
  });

  worker.on('error', (err) => {
    logger.error({ err: sanitizeErrorMessage(err) }, 'BullMQ worker error');
  });

  return worker;
}
