export function buildOpenApiSpec(serverUrl?: string) {
  const servers = serverUrl
    ? [{ url: serverUrl.replace(/\/+$/, ''), description: 'Configured API server' }]
    : [{ url: '/', description: 'Current API server' }];

  return {
    openapi: '3.0.3',
    info: {
      title: 'ReachInbox Email Scheduler API',
      version: '1.0.0',
      description:
        'Production-oriented distributed email job scheduler backed by PostgreSQL, BullMQ, Redis, Nodemailer (Ethereal SMTP), and Google OAuth 2.0.',
    },
    servers,
  tags: [
    { name: 'System', description: 'Health and readiness probes' },
    { name: 'Auth', description: 'Google OAuth 2.0 and session management' },
    { name: 'Senders', description: 'Authorized sender accounts' },
    { name: 'Emails', description: 'Campaign scheduling and email tracking' },
  ],
  paths: {
    '/api/health': {
      get: {
        tags: ['System'],
        summary: 'Liveness probe',
        responses: { '200': { description: 'API process is alive' } },
      },
    },
    '/api/ready': {
      get: {
        tags: ['System'],
        summary: 'Readiness probe (checks PostgreSQL and Redis)',
        responses: {
          '200': { description: 'Ready to accept traffic' },
          '503': { description: 'One or more dependencies unavailable' },
        },
      },
    },
    '/api/auth/google': {
      get: {
        tags: ['Auth'],
        summary: 'Initiate Google OAuth 2.0 authorization-code flow with PKCE',
        responses: { '302': { description: 'Redirects to Google consent screen' } },
      },
    },
    '/api/auth/google/callback': {
      get: {
        tags: ['Auth'],
        summary: 'Google OAuth 2.0 callback handler',
        responses: { '302': { description: 'Redirects to frontend dashboard or login error' } },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Get authenticated user profile and CSRF token',
        responses: {
          '200': { description: 'Authenticated user and CSRF token' },
          '401': { description: 'Not authenticated' },
        },
      },
    },
    '/api/auth/logout': {
      post: {
        tags: ['Auth'],
        summary: 'Destroy session and clear cookie (requires X-CSRF-Token)',
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/api/senders': {
      get: {
        tags: ['Senders'],
        summary: 'List authorized active sender accounts',
        responses: { '200': { description: 'Array of senders' } },
      },
    },
    '/api/emails/schedule': {
      post: {
        tags: ['Emails'],
        summary: 'Schedule an email campaign via PostgreSQL outbox + BullMQ',
        parameters: [
          {
            name: 'X-CSRF-Token',
            in: 'header',
            required: true,
            schema: { type: 'string' },
          },
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: [
                  'senderId',
                  'subject',
                  'body',
                  'recipients',
                  'startTime',
                  'delayBetweenEmails',
                  'hourlyLimit',
                ],
                properties: {
                  senderId: { type: 'string', format: 'uuid' },
                  subject: { type: 'string' },
                  body: { type: 'string' },
                  recipients: { type: 'array', items: { type: 'string', format: 'email' } },
                  startTime: { type: 'string', format: 'date-time' },
                  delayBetweenEmails: { type: 'integer', minimum: 0 },
                  hourlyLimit: { type: 'integer', minimum: 1 },
                },
              },
            },
          },
        },
        responses: {
          '202': { description: 'Campaign accepted and persisted for scheduling' },
          '200': { description: 'Idempotent replay of previously accepted campaign' },
          '400': { description: 'Validation error' },
          '409': { description: 'Conflicting Idempotency-Key payload' },
        },
      },
    },
    '/api/emails/scheduled': {
      get: {
        tags: ['Emails'],
        summary: 'List scheduled/pending/rate-limited/retrying emails',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sortBy', in: 'query', schema: { type: 'string' } },
          { name: 'sortOrder', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Paginated scheduled emails' } },
      },
    },
    '/api/emails/sent': {
      get: {
        tags: ['Emails'],
        summary: 'List sent, failed, and delivery-uncertain emails',
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', default: 20 } },
          { name: 'search', in: 'query', schema: { type: 'string' } },
          { name: 'sortBy', in: 'query', schema: { type: 'string' } },
          { name: 'sortOrder', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
          { name: 'status', in: 'query', schema: { type: 'string' } },
        ],
        responses: { '200': { description: 'Paginated sent emails' } },
      },
    },
    '/api/emails/{id}': {
      get: {
        tags: ['Emails'],
        summary: 'Get a single email record owned by the authenticated user',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Email details' },
          '404': { description: 'Email not found' },
        },
      },
    },
    '/api/campaigns/{id}': {
      get: {
        tags: ['Emails'],
        summary: 'Get campaign details and aggregated status counts',
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: {
          '200': { description: 'Campaign details and counts' },
          '404': { description: 'Campaign not found' },
        },
      },
    },
    '/api/dashboard/stats': {
      get: {
        tags: ['Emails'],
        summary: 'Get dashboard summary counts for the authenticated user',
        responses: { '200': { description: 'Counts grouped by status' } },
      },
    },
  },
};
}

export const openApiSpec = buildOpenApiSpec();
