import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return val.toLowerCase() === 'true' || val === '1';
  });

const optionalBooleanString = z
  .union([z.boolean(), z.string(), z.undefined()])
  .transform((val) => {
    if (val === undefined || val === '') return undefined;
    if (typeof val === 'boolean') return val;
    return val.toLowerCase() === 'true' || val === '1';
  });

const optionalUrl = z
  .string()
  .optional()
  .transform((val) => (val && val.trim() ? val.trim() : undefined))
  .pipe(z.string().url().optional());

function isLoopbackHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  } catch {
    return /\b(localhost|127\.0\.0\.1)\b/i.test(rawUrl);
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  API_PUBLIC_URL: optionalUrl,
  FRONTEND_URL: z.string().url().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  TEST_DATABASE_URL: z.string().optional(),

  REDIS_URL: z
    .string()
    .min(1, 'REDIS_URL is required')
    .refine(
      (val) => val.startsWith('redis://') || val.startsWith('rediss://'),
      'REDIS_URL must start with redis:// or rediss://',
    ),
  TEST_REDIS_URL: z.string().optional(),
  BULLMQ_PREFIX: z.string().min(1).default('reachinbox'),
  RATE_LIMIT_PREFIX: z.string().min(1).default('rl'),

  SESSION_SECRET: z.string().min(32, 'SESSION_SECRET must be at least 32 characters'),
  SESSION_COOKIE_NAME: z.string().min(1).default('reachinbox.sid'),
  SESSION_COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  SESSION_COOKIE_SECURE: optionalBooleanString,
  SESSION_TTL_MS: z.coerce.number().int().positive().default(7 * 24 * 60 * 60 * 1000),
  ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_KEY must be a 64-character hex string (32 bytes)'),

  GOOGLE_CLIENT_ID: z.string().min(1, 'GOOGLE_CLIENT_ID is required'),
  GOOGLE_CLIENT_SECRET: z.string().min(1, 'GOOGLE_CLIENT_SECRET is required'),
  GOOGLE_CALLBACK_URL: z.string().url('GOOGLE_CALLBACK_URL must be a valid URL'),

  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
  MIN_EMAIL_DELAY_MS: z.coerce.number().int().min(0).max(3600000).default(2000),
  MAX_EMAILS_PER_HOUR: z.coerce.number().int().min(1).max(100000).default(200),
  MAX_EMAILS_PER_HOUR_PER_SENDER: z.coerce.number().int().min(1).max(100000).default(100),
  MAX_RECIPIENTS_PER_CAMPAIGN: z.coerce.number().int().min(1).max(50000).default(10000),
  MAX_RETRY_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  SMTP_SEND_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(30000),
  STALLED_PROCESSING_LEASE_MS: z.coerce.number().int().min(10000).default(120000),
  OUTBOX_BATCH_SIZE: z.coerce.number().int().min(1).max(1000).default(100),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(5000),

  SMTP_TRANSPORT_MODE: z.enum(['ethereal', 'json-test']).default('ethereal'),

  ETHEREAL_SENDER_1_NAME: z.string().default('ReachInbox Sender 1'),
  ETHEREAL_SENDER_1_EMAIL: z.string().default(''),
  ETHEREAL_SENDER_1_HOST: z.string().default('smtp.ethereal.email'),
  ETHEREAL_SENDER_1_PORT: z.coerce.number().int().default(587),
  ETHEREAL_SENDER_1_SECURE: booleanString.default(false),
  ETHEREAL_SENDER_1_USER: z.string().default(''),
  ETHEREAL_SENDER_1_PASS: z.string().default(''),

  ETHEREAL_SENDER_2_NAME: z.string().default('ReachInbox Sender 2'),
  ETHEREAL_SENDER_2_EMAIL: z.string().default(''),
  ETHEREAL_SENDER_2_HOST: z.string().default('smtp.ethereal.email'),
  ETHEREAL_SENDER_2_PORT: z.coerce.number().int().default(587),
  ETHEREAL_SENDER_2_SECURE: booleanString.default(false),
  ETHEREAL_SENDER_2_USER: z.string().default(''),
  ETHEREAL_SENDER_2_PASS: z.string().default(''),
});

export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }

  // Enforce safety: never allow json-test transport in production
  if (parsed.data.NODE_ENV === 'production' && parsed.data.SMTP_TRANSPORT_MODE === 'json-test') {
    throw new Error('SMTP_TRANSPORT_MODE=json-test is prohibited in production.');
  }

  // Enforce cookie safety: SameSite=None requires Secure=true
  const cookieSecure = parsed.data.SESSION_COOKIE_SECURE ?? parsed.data.NODE_ENV === 'production';
  if (parsed.data.SESSION_COOKIE_SAME_SITE === 'none' && !cookieSecure) {
    throw new Error('SESSION_COOKIE_SAME_SITE=none requires SESSION_COOKIE_SECURE=true.');
  }

  // Enforce production URL hygiene: reject localhost/loopback on public browser-facing URLs
  // (Internal DATABASE_URL/REDIS_URL may legitimately bind 127.0.0.1 when co-located behind a reverse proxy.)
  if (parsed.data.NODE_ENV === 'production') {
    const prodUrlChecks: Array<[string, string]> = [
      ['FRONTEND_URL', parsed.data.FRONTEND_URL],
      ['GOOGLE_CALLBACK_URL', parsed.data.GOOGLE_CALLBACK_URL],
    ];
    if (parsed.data.API_PUBLIC_URL) {
      prodUrlChecks.push(['API_PUBLIC_URL', parsed.data.API_PUBLIC_URL]);
    }
    for (const [name, value] of prodUrlChecks) {
      if (isLoopbackHost(value)) {
        throw new Error(`${name} must not point to localhost/loopback in production.`);
      }
    }
    const origins = parsed.data.CORS_ORIGIN.split(',')
      .map((o) => o.trim())
      .filter(Boolean);
    for (const origin of origins) {
      if (isLoopbackHost(origin)) {
        throw new Error('CORS_ORIGIN must not include localhost/loopback in production.');
      }
    }
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}

export function getFrontendBaseUrl(env: Env = getEnv()): string {
  return env.FRONTEND_URL.replace(/\/+$/, '');
}

export function getAllowedOrigins(env: Env = getEnv()): string[] {
  return env.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function getSessionCookieOptions(env: Env = getEnv()) {
  const secure = env.SESSION_COOKIE_SECURE ?? env.NODE_ENV === 'production';
  return {
    httpOnly: true,
    sameSite: env.SESSION_COOKIE_SAME_SITE,
    secure,
    maxAge: env.SESSION_TTL_MS,
    path: '/',
  } as const;
}

export interface ConfiguredEtherealSender {
  credentialRef: 'ETHEREAL_SENDER_1' | 'ETHEREAL_SENDER_2';
  name: string;
  email: string;
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}

export function getConfiguredEtherealSenders(env: Env = getEnv()): ConfiguredEtherealSender[] {
  const candidates: ConfiguredEtherealSender[] = [
    {
      credentialRef: 'ETHEREAL_SENDER_1',
      name: env.ETHEREAL_SENDER_1_NAME,
      email: env.ETHEREAL_SENDER_1_EMAIL || env.ETHEREAL_SENDER_1_USER,
      host: env.ETHEREAL_SENDER_1_HOST,
      port: env.ETHEREAL_SENDER_1_PORT,
      secure: env.ETHEREAL_SENDER_1_SECURE,
      user: env.ETHEREAL_SENDER_1_USER,
      pass: env.ETHEREAL_SENDER_1_PASS,
    },
    {
      credentialRef: 'ETHEREAL_SENDER_2',
      name: env.ETHEREAL_SENDER_2_NAME,
      email: env.ETHEREAL_SENDER_2_EMAIL || env.ETHEREAL_SENDER_2_USER,
      host: env.ETHEREAL_SENDER_2_HOST,
      port: env.ETHEREAL_SENDER_2_PORT,
      secure: env.ETHEREAL_SENDER_2_SECURE,
      user: env.ETHEREAL_SENDER_2_USER,
      pass: env.ETHEREAL_SENDER_2_PASS,
    },
  ];

  return candidates.filter((s) => Boolean(s.email && s.user && s.pass));
}
