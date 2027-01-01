import crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { Queue } from 'bullmq';
import { logger } from '../config/logger';
import { sanitizeErrorMessage } from '../utils/errors';
import { EmailJobData, enqueueEmailJobsBulk } from './queue';

interface ClaimedOutboxRow {
  outbox_id: string;
  email_id: string;
  attempts: number;
  scheduled_at: Date;
  max_attempts: number;
  email_status: string;
}

export interface OutboxDispatcherOptions {
  prisma: PrismaClient;
  queue: Queue<EmailJobData>;
  batchSize?: number;
  pollIntervalMs?: number;
  lockLeaseMs?: number;
  maxAttempts?: number;
  instanceId?: string;
}

const DISPATCHABLE_EMAIL_STATUSES = new Set(['SCHEDULED', 'RETRYING', 'RATE_LIMITED']);

/**
 * Durable transactional outbox dispatcher.
 *
 * Bridges the PostgreSQL commit -> Redis BullMQ enqueue failure window using:
 *  - Event-driven wake-ups (nudge()) right after API commit
 *  - PostgreSQL FOR UPDATE SKIP LOCKED claiming for safe concurrent dispatchers
 *  - Deterministic BullMQ jobIds (email.id) so repeated dispatch is idempotent
 *  - A bounded single-shot setTimeout recovery loop with backoff (NOT cron, NOT primary timer)
 */
export class OutboxDispatcher {
  private readonly prisma: PrismaClient;
  private readonly queue: Queue<EmailJobData>;
  private readonly batchSize: number;
  private readonly pollIntervalMs: number;
  private readonly lockLeaseMs: number;
  private readonly maxAttempts: number;
  private readonly instanceId: string;

  private running = false;
  private draining = false;
  private nudgePending = false;
  private timer: NodeJS.Timeout | null = null;
  private consecutiveEmptyOrErrors = 0;

  constructor(options: OutboxDispatcherOptions) {
    this.prisma = options.prisma;
    this.queue = options.queue;
    this.batchSize = options.batchSize ?? 100;
    this.pollIntervalMs = options.pollIntervalMs ?? 5000;
    this.lockLeaseMs = options.lockLeaseMs ?? 60_000;
    this.maxAttempts = options.maxAttempts ?? 12;
    this.instanceId = options.instanceId ?? `dispatcher-${crypto.randomUUID().slice(0, 8)}`;
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.scheduleNextTick(0);
    logger.info({ instanceId: this.instanceId }, 'Outbox dispatcher started');
  }

  public async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    // Wait briefly if a drain cycle is actively executing
    let guard = 0;
    while (this.draining && guard < 50) {
      await new Promise((r) => setTimeout(r, 50));
      guard += 1;
    }
    logger.info({ instanceId: this.instanceId }, 'Outbox dispatcher stopped');
  }

  public nudge(): void {
    if (!this.running) {
      // Allow direct best-effort drain even when background loop is disabled (e.g. tests)
      void this.drainOnce().catch((err) => {
        logger.warn({ err: sanitizeErrorMessage(err) }, 'Direct outbox nudge failed');
      });
      return;
    }
    if (this.draining) {
      this.nudgePending = true;
      return;
    }
    this.consecutiveEmptyOrErrors = 0;
    this.scheduleNextTick(0);
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.timer = setTimeout(() => {
      void this.tick();
    }, delayMs);
    this.timer.unref?.();
  }

  private async tick(): Promise<void> {
    if (!this.running || this.draining) return;
    try {
      const processed = await this.drainOnce();
      if (processed >= this.batchSize || this.nudgePending) {
        this.nudgePending = false;
        this.consecutiveEmptyOrErrors = 0;
        this.scheduleNextTick(50);
      } else {
        this.consecutiveEmptyOrErrors = Math.min(this.consecutiveEmptyOrErrors + 1, 6);
        const backoffDelay = Math.min(
          this.pollIntervalMs * Math.pow(1.2, this.consecutiveEmptyOrErrors),
          30_000,
        );
        this.scheduleNextTick(backoffDelay);
      }
    } catch (err) {
      this.consecutiveEmptyOrErrors = Math.min(this.consecutiveEmptyOrErrors + 1, 6);
      const backoffDelay = Math.min(
        this.pollIntervalMs * Math.pow(1.5, this.consecutiveEmptyOrErrors),
        30_000,
      );
      logger.error(
        { instanceId: this.instanceId, err: sanitizeErrorMessage(err), backoffDelay },
        'Outbox dispatcher cycle failed; backing off',
      );
      this.scheduleNextTick(backoffDelay);
    }
  }

  /**
   * Claims and dispatches one bounded batch of pending outbox events.
   * Safe to invoke concurrently from multiple processes via FOR UPDATE SKIP LOCKED.
   */
  public async drainOnce(): Promise<number> {
    if (this.draining) return 0;
    this.draining = true;

    try {
      const staleThreshold = new Date(Date.now() - this.lockLeaseMs);

      const claimed = await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<ClaimedOutboxRow[]>`
          WITH candidates AS (
            SELECT oe.id
            FROM outbox_events oe
            WHERE (
              oe.status = 'PENDING' AND oe.next_attempt_at <= NOW()
            ) OR (
              oe.status = 'PROCESSING' AND oe.locked_at < ${staleThreshold}
            )
            ORDER BY oe.next_attempt_at ASC, oe.created_at ASC
            LIMIT ${this.batchSize}
            FOR UPDATE OF oe SKIP LOCKED
          )
          UPDATE outbox_events oe
          SET status = 'PROCESSING',
              locked_at = NOW(),
              locked_by = ${this.instanceId},
              attempts = oe.attempts + 1
          FROM candidates c
          JOIN outbox_events oe2 ON oe2.id = c.id
          JOIN emails e ON e.id = oe2.email_id
          WHERE oe.id = c.id
          RETURNING
            oe.id AS outbox_id,
            oe.email_id AS email_id,
            oe.attempts AS attempts,
            e.scheduled_at AS scheduled_at,
            e.max_attempts AS max_attempts,
            e.status::text AS email_status
        `;
        return rows;
      });

      if (claimed.length === 0) {
        return 0;
      }

      const eligible: ClaimedOutboxRow[] = [];
      const skippedIds: string[] = [];

      for (const row of claimed) {
        if (DISPATCHABLE_EMAIL_STATUSES.has(row.email_status)) {
          eligible.push(row);
        } else {
          skippedIds.push(row.outbox_id);
        }
      }

      if (skippedIds.length > 0) {
        await this.prisma.outboxEvent.updateMany({
          where: { id: { in: skippedIds } },
          data: {
            status: 'DISPATCHED',
            processedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
          },
        });
      }

      if (eligible.length > 0) {
        try {
          await enqueueEmailJobsBulk(
            this.queue,
            eligible.map((row) => ({
              emailId: row.email_id,
              scheduledAt: new Date(row.scheduled_at),
              maxAttempts: row.max_attempts,
            })),
          );

          await this.prisma.outboxEvent.updateMany({
            where: { id: { in: eligible.map((r) => r.outbox_id) } },
            data: {
              status: 'DISPATCHED',
              processedAt: new Date(),
              lockedAt: null,
              lockedBy: null,
              lastError: null,
            },
          });
        } catch (err) {
          const msg = sanitizeErrorMessage(err);
          logger.warn(
            { instanceId: this.instanceId, count: eligible.length, err: msg },
            'Bulk enqueue failed; scheduling outbox retry with backoff',
          );

          // Fall back to per-item backoff updates
          for (const row of eligible) {
            const backoffMs = Math.min(1000 * Math.pow(2, Math.min(row.attempts, 8)), 60_000);
            const terminal = row.attempts >= this.maxAttempts;
            await this.prisma.outboxEvent.update({
              where: { id: row.outbox_id },
              data: {
                status: terminal ? 'FAILED' : 'PENDING',
                nextAttemptAt: new Date(Date.now() + backoffMs),
                lockedAt: null,
                lockedBy: null,
                lastError: msg,
              },
            });
          }
          throw err;
        }
      }

      return claimed.length;
    } finally {
      this.draining = false;
    }
  }
}
