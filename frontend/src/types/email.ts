export type EmailStatus =
  | 'SCHEDULED'
  | 'PROCESSING'
  | 'SENT'
  | 'FAILED'
  | 'RETRYING'
  | 'RATE_LIMITED'
  | 'DELIVERY_UNCERTAIN';

export interface User {
  id: string;
  googleId: string;
  name: string;
  email: string;
  avatarUrl: string | null;
}

export interface Sender {
  id: string;
  name: string;
  email: string;
  isActive: boolean;
  createdAt: string;
}

export interface EmailSummary {
  id: string;
  campaignId: string;
  senderId: string;
  recipient: string;
  subject: string;
  originalScheduledAt: string;
  scheduledAt: string;
  sentAt: string | null;
  status: EmailStatus;
  attempts: number;
  maxAttempts: number;
  errorMessage: string | null;
  messageId: string | null;
  previewUrl: string | null;
  createdAt: string;
  updatedAt: string;
  sender: {
    id: string;
    name: string;
    email: string;
  };
}

export interface EmailDetail extends EmailSummary {
  body: string;
  campaign: {
    id: string;
    startTime: string;
    delayBetweenEmails: number;
    hourlyLimit: number;
    totalRecipients: number;
  };
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedEmailsResponse {
  items: EmailSummary[];
  pagination: Pagination;
}

export interface DashboardStats {
  totalScheduled: number;
  totalSent: number;
  totalFailed: number;
  totalUncertain: number;
  totalEmails: number;
  byStatus: Record<EmailStatus, number>;
}

export interface ScheduleCampaignPayload {
  senderId: string;
  subject: string;
  body: string;
  recipients: string[];
  startTime: string;
  delayBetweenEmails: number;
  hourlyLimit: number;
}

export interface ScheduleCampaignResponse {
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

export interface ApiEnvelope<T> {
  success: boolean;
  data: T;
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId?: string;
}
