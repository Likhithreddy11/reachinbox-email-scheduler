import crypto from 'crypto';
import { EmailStatus, Prisma, PrismaClient } from '@prisma/client';
import { getEnv } from '../config/env';
import { OutboxDispatcher } from '../queue/outboxDispatcher';
import { buildStableMessageId } from './smtpService';
import { sha256CanonicalJson } from '../utils/crypto';
import { AppError } from '../utils/errors';
import { normalizeAndDeduplicateRecipients } from '../utils/recipients';
import { ListEmailsQuery, ScheduleEmailInput } from '../validators/email.validators';

export const SCHEDULED_TAB_STATUSES: EmailStatus[] = [
  'SCHEDULED',
  'PROCESSING',
  'RETRYING',
  'RATE_LIMITED',
];

export const SENT_TAB_STATUSES: EmailStatus[] = ['SENT', 'FAILED', 'DELIVERY_UNCERTAIN'];

export interface ScheduleCampaignResult {
  campaignId: string;
  senderId: string;
  scheduledCount: number;
  duplicateCount: number;
  invalidCount: number;
  invalidRecipients: string[];
  startTime: string;
  estimatedEndTime: string;
  effectiveDelayMs: number;
  effectiveHourlyLimit: number;
  idempotentReplay: boolean;
}

export class EmailService {
  private readonly prisma: PrismaClient;
  private readonly outboxDispatcher: OutboxDispatcher;

  constructor(prisma: PrismaClient, outboxDispatcher: OutboxDispatcher) {
    this.prisma = prisma;
    this.outboxDispatcher = outboxDispatcher;
  }

  public async listSenders(userId: string) {
    return this.prisma.sender.findMany({
      where: { userId, isActive: true },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        email: true,
        isActive: true,
        createdAt: true,
      },
    });
  }

  public async scheduleCampaign(
    userId: string,
    input: ScheduleEmailInput,
    headerIdempotencyKey?: string,
  ): Promise<ScheduleCampaignResult> {
    const env = getEnv();
    const idempotencyKey = (headerIdempotencyKey ?? input.idempotencyKey)?.trim() || undefined;

    // 1. Validate sender belongs to the authenticated user and is active
    const sender = await this.prisma.sender.findFirst({
      where: { id: input.senderId, userId, isActive: true },
      select: { id: true, email: true },
    });
    if (!sender) {
      throw new AppError(404, 'SENDER_NOT_FOUND', 'Authorized active sender not found.');
    }

    // 2. Normalize and deduplicate recipient addresses
    const { valid, duplicates, invalid } = normalizeAndDeduplicateRecipients(input.recipients);
    if (valid.length === 0) {
      throw new AppError(400, 'NO_VALID_RECIPIENTS', 'No valid recipient email addresses found.', {
        invalidCount: invalid.length,
        invalidRecipients: invalid.slice(0, 20),
      });
    }

    if (valid.length > env.MAX_RECIPIENTS_PER_CAMPAIGN) {
      throw new AppError(
        400,
        'TOO_MANY_RECIPIENTS',
        `Campaign exceeds server maximum of ${env.MAX_RECIPIENTS_PER_CAMPAIGN} recipients.`,
      );
    }

    // 3. Enforce configured server limits
    const startTimeDate = new Date(input.startTime);
    if (Number.isNaN(startTimeDate.getTime())) {
      throw new AppError(400, 'INVALID_START_TIME', 'startTime is not a valid date.');
    }

    const effectiveDelayMs = Math.max(input.delayBetweenEmails, env.MIN_EMAIL_DELAY_MS);
    const effectiveHourlyLimit = Math.min(
      input.hourlyLimit,
      env.MAX_EMAILS_PER_HOUR_PER_SENDER,
      env.MAX_EMAILS_PER_HOUR,
    );

    const requestHash = sha256CanonicalJson({
      senderId: input.senderId,
      subject: input.subject,
      body: input.body,
      recipients: valid,
      startTime: startTimeDate.toISOString(),
      delayBetweenEmails: input.delayBetweenEmails,
      hourlyLimit: input.hourlyLimit,
    });

    // 4. Check existing idempotency key before creating records
    if (idempotencyKey) {
      const existing = await this.prisma.idempotencyRequest.findUnique({
        where: { userId_idempotencyKey: { userId, idempotencyKey } },
        include: { campaign: true },
      });

      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This Idempotency-Key was already used with a different request payload.',
          );
        }
        const count = existing.campaign.totalRecipients;
        const estimatedEndMs =
          existing.campaign.startTime.getTime() +
          Math.max(0, count - 1) * existing.campaign.delayBetweenEmails;

        return {
          campaignId: existing.campaignId,
          senderId: existing.campaign.senderId,
          scheduledCount: count,
          duplicateCount: duplicates.length,
          invalidCount: invalid.length,
          invalidRecipients: invalid.slice(0, 20),
          startTime: existing.campaign.startTime.toISOString(),
          estimatedEndTime: new Date(estimatedEndMs).toISOString(),
          effectiveDelayMs: existing.campaign.delayBetweenEmails,
          effectiveHourlyLimit: existing.campaign.hourlyLimit,
          idempotentReplay: true,
        };
      }
    }

    // 5. Transactionally create Campaign, Email rows, OutboxEvent rows, and IdempotencyRequest
    const campaignId = crypto.randomUUID();
    const baseTimeMs = Math.max(startTimeDate.getTime(), Date.now());
    const emailRows: Prisma.EmailCreateManyInput[] = [];
    const outboxRows: Prisma.OutboxEventCreateManyInput[] = [];

    for (let i = 0; i < valid.length; i += 1) {
      const recipient = valid[i]!;
      const emailId = crypto.randomUUID();
      const scheduledAt = new Date(baseTimeMs + i * effectiveDelayMs);

      emailRows.push({
        id: emailId,
        userId,
        campaignId,
        senderId: sender.id,
        recipient,
        subject: input.subject,
        body: input.body,
        originalScheduledAt: scheduledAt,
        scheduledAt,
        status: 'SCHEDULED',
        attempts: 0,
        maxAttempts: env.MAX_RETRY_ATTEMPTS,
        messageId: buildStableMessageId(emailId),
      });

      outboxRows.push({
        id: crypto.randomUUID(),
        emailId,
        status: 'PENDING',
        attempts: 0,
        nextAttemptAt: new Date(),
      });
    }

    try {
      await this.prisma.$transaction(
        async (tx) => {
          await tx.campaign.create({
            data: {
              id: campaignId,
              userId,
              senderId: sender.id,
              subject: input.subject,
              body: input.body,
              startTime: new Date(baseTimeMs),
              delayBetweenEmails: effectiveDelayMs,
              hourlyLimit: effectiveHourlyLimit,
              totalRecipients: valid.length,
            },
          });

          if (idempotencyKey) {
            await tx.idempotencyRequest.create({
              data: {
                userId,
                idempotencyKey,
                requestHash,
                campaignId,
              },
            });
          }

          // Bounded chunk bulk inserts for 1000+ recipients
          const CHUNK_SIZE = 500;
          for (let i = 0; i < emailRows.length; i += CHUNK_SIZE) {
            await tx.email.createMany({ data: emailRows.slice(i, i + CHUNK_SIZE) });
            await tx.outboxEvent.createMany({ data: outboxRows.slice(i, i + CHUNK_SIZE) });
          }
        },
        { timeout: 30_000 },
      );
    } catch (err) {
      // Handle race condition where two identical idempotent requests arrive concurrently
      if (
        idempotencyKey &&
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.prisma.idempotencyRequest.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey } },
          include: { campaign: true },
        });
        if (raced) {
          if (raced.requestHash !== requestHash) {
            throw new AppError(
              409,
              'IDEMPOTENCY_KEY_CONFLICT',
              'This Idempotency-Key was already used with a different request payload.',
            );
          }
          const count = raced.campaign.totalRecipients;
          return {
            campaignId: raced.campaignId,
            senderId: raced.campaign.senderId,
            scheduledCount: count,
            duplicateCount: duplicates.length,
            invalidCount: invalid.length,
            invalidRecipients: invalid.slice(0, 20),
            startTime: raced.campaign.startTime.toISOString(),
            estimatedEndTime: new Date(
              raced.campaign.startTime.getTime() +
                Math.max(0, count - 1) * raced.campaign.delayBetweenEmails,
            ).toISOString(),
            effectiveDelayMs: raced.campaign.delayBetweenEmails,
            effectiveHourlyLimit: raced.campaign.hourlyLimit,
            idempotentReplay: true,
          };
        }
      }
      throw err;
    }

    // 6. Wake transactional outbox dispatcher asynchronously (does not block API on Redis/SMTP)
    this.outboxDispatcher.nudge();

    const estimatedEndMs = baseTimeMs + Math.max(0, valid.length - 1) * effectiveDelayMs;

    return {
      campaignId,
      senderId: sender.id,
      scheduledCount: valid.length,
      duplicateCount: duplicates.length,
      invalidCount: invalid.length,
      invalidRecipients: invalid.slice(0, 20),
      startTime: new Date(baseTimeMs).toISOString(),
      estimatedEndTime: new Date(estimatedEndMs).toISOString(),
      effectiveDelayMs,
      effectiveHourlyLimit,
      idempotentReplay: false,
    };
  }

  public async listEmails(
    userId: string,
    bucket: 'scheduled' | 'sent',
    query: ListEmailsQuery,
  ) {
    const allowedStatuses = bucket === 'scheduled' ? SCHEDULED_TAB_STATUSES : SENT_TAB_STATUSES;
    const statusFilter: Prisma.EmailWhereInput['status'] =
      query.status && allowedStatuses.includes(query.status)
        ? query.status
        : { in: allowedStatuses };

    const where: Prisma.EmailWhereInput = {
      userId,
      status: statusFilter,
      ...(query.search
        ? {
            OR: [
              { recipient: { contains: query.search, mode: 'insensitive' } },
              { subject: { contains: query.search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const defaultSortBy = bucket === 'scheduled' ? 'scheduledAt' : 'sentAt';
    const defaultSortOrder = bucket === 'scheduled' ? 'asc' : 'desc';
    const sortBy = query.sortBy ?? defaultSortBy;
    const sortOrder = query.sortOrder ?? defaultSortOrder;

    const orderBy: Prisma.EmailOrderByWithRelationInput[] =
      sortBy === 'sentAt'
        ? [{ sentAt: { sort: sortOrder, nulls: 'last' } }, { updatedAt: 'desc' }]
        : [{ [sortBy]: sortOrder }, { id: 'asc' }];

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      this.prisma.email.findMany({
        where,
        orderBy,
        skip,
        take: query.limit,
        select: {
          id: true,
          campaignId: true,
          senderId: true,
          recipient: true,
          subject: true,
          originalScheduledAt: true,
          scheduledAt: true,
          sentAt: true,
          status: true,
          attempts: true,
          maxAttempts: true,
          errorMessage: true,
          messageId: true,
          previewUrl: true,
          createdAt: true,
          updatedAt: true,
          sender: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
      }),
      this.prisma.email.count({ where }),
    ]);

    return {
      items,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
      },
    };
  }

  public async getEmailById(userId: string, emailId: string) {
    const email = await this.prisma.email.findFirst({
      where: { id: emailId, userId },
      include: {
        sender: {
          select: { id: true, name: true, email: true },
        },
        campaign: {
          select: {
            id: true,
            startTime: true,
            delayBetweenEmails: true,
            hourlyLimit: true,
            totalRecipients: true,
          },
        },
      },
    });
    if (!email) {
      throw new AppError(404, 'EMAIL_NOT_FOUND', 'Email record not found.');
    }
    return email;
  }

  public async getCampaignById(userId: string, campaignId: string) {
    const campaign = await this.prisma.campaign.findFirst({
      where: { id: campaignId, userId },
      include: {
        sender: {
          select: { id: true, name: true, email: true },
        },
      },
    });
    if (!campaign) {
      throw new AppError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign not found.');
    }

    const grouped = await this.prisma.email.groupBy({
      by: ['status'],
      where: { userId, campaignId },
      _count: { status: true },
    });

    const statusCounts: Record<string, number> = {
      SCHEDULED: 0,
      PROCESSING: 0,
      SENT: 0,
      FAILED: 0,
      RETRYING: 0,
      RATE_LIMITED: 0,
      DELIVERY_UNCERTAIN: 0,
    };

    for (const row of grouped) {
      statusCounts[row.status] = row._count.status;
    }

    return {
      ...campaign,
      statusCounts,
    };
  }

  public async getDashboardStats(userId: string) {
    const grouped = await this.prisma.email.groupBy({
      by: ['status'],
      where: { userId },
      _count: { status: true },
    });

    const counts: Record<EmailStatus, number> = {
      SCHEDULED: 0,
      PROCESSING: 0,
      SENT: 0,
      FAILED: 0,
      RETRYING: 0,
      RATE_LIMITED: 0,
      DELIVERY_UNCERTAIN: 0,
    };

    for (const row of grouped) {
      counts[row.status] = row._count.status;
    }

    const totalScheduled =
      counts.SCHEDULED + counts.PROCESSING + counts.RETRYING + counts.RATE_LIMITED;
    const totalSent = counts.SENT;
    const totalFailed = counts.FAILED;
    const totalUncertain = counts.DELIVERY_UNCERTAIN;

    return {
      totalScheduled,
      totalSent,
      totalFailed,
      totalUncertain,
      totalEmails: totalScheduled + totalSent + totalFailed + totalUncertain,
      byStatus: counts,
    };
  }
}
