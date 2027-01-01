import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { logger } from '../config/logger';
import { OutboxDispatcher } from './outboxDispatcher';
import { EmailJobData, enqueueEmailJobsBulk } from './queue';

export interface ReconciliationSummary {
  recoveredUncertain: number;
  recoveredPreSend: number;
  dispatchedOutbox: number;
  reenqueuedMissingJobs: number;
}

/**
 * Startup reconciliation:
 *  1. Recovers stale PROCESSING rows:
 *     - If send_attempt_started_at IS NOT NULL -> DELIVERY_UNCERTAIN (never auto-resend!)
 *     - If send_attempt_started_at IS NULL -> RETRYING (safe: SMTP was never invoked)
 *  2. Drains pending transactional outbox records.
 *  3. Checks eligible SCHEDULED / RETRYING / RATE_LIMITED emails for genuinely missing
 *     BullMQ jobs and re-enqueues only those. Never touches SENT, FAILED, or DELIVERY_UNCERTAIN.
 */
export async function reconcileStartup(params: {
  prisma: PrismaClient;
  queue: Queue<EmailJobData>;
  outboxDispatcher: OutboxDispatcher;
  stalledLeaseMs?: number;
  batchSize?: number;
}): Promise<ReconciliationSummary> {
  const { prisma, queue, outboxDispatcher } = params;
  const stalledLeaseMs = params.stalledLeaseMs ?? 120_000;
  const batchSize = params.batchSize ?? 200;
  const staleCutoff = new Date(Date.now() - stalledLeaseMs);

  // 1a. Mark stale mid-send emails as DELIVERY_UNCERTAIN (ambiguous SMTP outcome)
  const uncertainResult = await prisma.email.updateMany({
    where: {
      status: 'PROCESSING',
      processingStartedAt: { lt: staleCutoff },
      sendAttemptStartedAt: { not: null },
    },
    data: {
      status: 'DELIVERY_UNCERTAIN',
      processingToken: null,
      errorMessage:
        'Worker stopped or lease expired after SMTP send attempt began. Marked DELIVERY_UNCERTAIN to prevent duplicate delivery; manual reconciliation required.',
    },
  });

  // 1b. Reset stale pre-send emails safely to RETRYING
  const preSendResult = await prisma.email.updateMany({
    where: {
      status: 'PROCESSING',
      processingStartedAt: { lt: staleCutoff },
      sendAttemptStartedAt: null,
    },
    data: {
      status: 'RETRYING',
      processingToken: null,
      processingStartedAt: null,
    },
  });

  // 2. Drain any pending outbox rows (PostgreSQL committed, Redis missed)
  let dispatchedOutbox = 0;
  while (true) {
    const count = await outboxDispatcher.drainOnce();
    dispatchedOutbox += count;
    if (count === 0) break;
  }

  // 3. Re-enqueue only genuinely missing BullMQ jobs for eligible statuses
  let reenqueuedMissingJobs = 0;
  let cursorId: string | undefined;

  while (true) {
    const candidates = await prisma.email.findMany({
      where: {
        status: { in: ['SCHEDULED', 'RETRYING', 'RATE_LIMITED'] },
      },
      select: {
        id: true,
        scheduledAt: true,
        maxAttempts: true,
      },
      orderBy: { id: 'asc' },
      take: batchSize,
      ...(cursorId ? { skip: 1, cursor: { id: cursorId } } : {}),
    });

    if (candidates.length === 0) break;
    cursorId = candidates[candidates.length - 1]!.id;

    const missing = [];
    for (const candidate of candidates) {
      const existingJob = await queue.getJob(candidate.id);
      if (!existingJob) {
        missing.push({
          emailId: candidate.id,
          scheduledAt: candidate.scheduledAt,
          maxAttempts: candidate.maxAttempts,
        });
      }
    }

    if (missing.length > 0) {
      await enqueueEmailJobsBulk(queue, missing);
      reenqueuedMissingJobs += missing.length;
    }

    if (candidates.length < batchSize) break;
  }

  const summary: ReconciliationSummary = {
    recoveredUncertain: uncertainResult.count,
    recoveredPreSend: preSendResult.count,
    dispatchedOutbox,
    reenqueuedMissingJobs,
  };

  logger.info(summary, 'Startup reconciliation completed');
  return summary;
}
