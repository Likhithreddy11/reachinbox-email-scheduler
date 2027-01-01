import { z } from 'zod';

export const uuidParamSchema = z.object({
  id: z.string().uuid('Must be a valid UUID'),
});

export const scheduleEmailSchema = z.object({
  senderId: z.string().uuid('senderId must be a valid UUID'),
  subject: z.string().trim().min(1, 'Subject is required').max(255, 'Subject max 255 characters'),
  body: z.string().trim().min(1, 'Body is required').max(50000, 'Body max 50,000 characters'),
  recipients: z
    .array(z.string().trim().min(1))
    .min(1, 'At least one recipient is required')
    .max(10000, 'Cannot exceed 10,000 recipients per request'),
  startTime: z
    .string()
    .datetime({ offset: true, message: 'startTime must be a valid ISO-8601 timestamp' }),
  delayBetweenEmails: z.coerce
    .number()
    .int('delayBetweenEmails must be an integer (ms)')
    .min(0, 'delayBetweenEmails cannot be negative')
    .max(3600000, 'delayBetweenEmails cannot exceed 1 hour'),
  hourlyLimit: z.coerce
    .number()
    .int('hourlyLimit must be an integer')
    .min(1, 'hourlyLimit must be at least 1')
    .max(100000, 'hourlyLimit is too large'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const listEmailsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(200).optional(),
  sortBy: z.enum(['scheduledAt', 'sentAt', 'createdAt', 'recipient', 'status']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
  status: z
    .enum([
      'SCHEDULED',
      'PROCESSING',
      'SENT',
      'FAILED',
      'RETRYING',
      'RATE_LIMITED',
      'DELIVERY_UNCERTAIN',
    ])
    .optional(),
});

export type ScheduleEmailInput = z.infer<typeof scheduleEmailSchema>;
export type ListEmailsQuery = z.infer<typeof listEmailsQuerySchema>;
