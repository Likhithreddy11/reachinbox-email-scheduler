import type {
  ApiEnvelope,
  DashboardStats,
  EmailDetail,
  EmailStatus,
  PaginatedEmailsResponse,
  ScheduleCampaignPayload,
  ScheduleCampaignResponse,
  Sender,
  User,
} from '../types/email';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export function getGoogleLoginUrl(): string {
  return `${API_BASE}/api/auth/google`;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const headers = new Headers(init?.headers);

  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    method,
    headers,
    credentials: 'include',
  });

  let json: ApiEnvelope<T> | null = null;
  try {
    json = (await response.json()) as ApiEnvelope<T>;
  } catch {
    json = null;
  }

  if (!response.ok || !json?.success) {
    throw new ApiError(
      response.status,
      json?.error?.code ?? 'REQUEST_FAILED',
      json?.error?.message ?? `Request failed with status ${response.status}`,
      json?.error?.details,
    );
  }

  return json.data;
}

export interface ListEmailsParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: EmailStatus;
  sortBy?: 'scheduledAt' | 'sentAt' | 'createdAt' | 'recipient' | 'status';
  sortOrder?: 'asc' | 'desc';
}

function buildQuery(params: ListEmailsParams): string {
  const qs = new URLSearchParams();
  if (params.page) qs.set('page', String(params.page));
  if (params.limit) qs.set('limit', String(params.limit));
  if (params.search?.trim()) qs.set('search', params.search.trim());
  if (params.status) qs.set('status', params.status);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.sortOrder) qs.set('sortOrder', params.sortOrder);
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export const api = {
  async getMe(): Promise<{ user: User; csrfToken: string }> {
    const data = await request<{ user: User; csrfToken: string }>('/api/auth/me');
    setCsrfToken(data.csrfToken);
    return data;
  },

  async logout(): Promise<void> {
    await request<{ loggedOut: boolean }>('/api/auth/logout', { method: 'POST' });
    setCsrfToken(null);
  },

  async getSenders(): Promise<Sender[]> {
    const data = await request<{ senders: Sender[] }>('/api/senders');
    return data.senders;
  },

  async scheduleCampaign(
    payload: ScheduleCampaignPayload,
    idempotencyKey?: string,
  ): Promise<ScheduleCampaignResponse> {
    return request<ScheduleCampaignResponse>('/api/emails/schedule', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payload),
    });
  },

  async getScheduledEmails(params: ListEmailsParams = {}): Promise<PaginatedEmailsResponse> {
    return request<PaginatedEmailsResponse>(`/api/emails/scheduled${buildQuery(params)}`);
  },

  async getSentEmails(params: ListEmailsParams = {}): Promise<PaginatedEmailsResponse> {
    return request<PaginatedEmailsResponse>(`/api/emails/sent${buildQuery(params)}`);
  },

  async getEmailById(id: string): Promise<EmailDetail> {
    const data = await request<{ email: EmailDetail }>(`/api/emails/${encodeURIComponent(id)}`);
    return data.email;
  },

  async getDashboardStats(): Promise<DashboardStats> {
    const data = await request<{ stats: DashboardStats }>('/api/dashboard/stats');
    return data.stats;
  },
};
