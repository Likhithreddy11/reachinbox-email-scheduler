import pino from 'pino';
import { getEnv } from './env';

function resolveLogLevel(): string {
  try {
    return getEnv().LOG_LEVEL;
  } catch {
    return process.env.LOG_LEVEL ?? 'info';
  }
}

function isDev(): boolean {
  return process.env.NODE_ENV === 'development';
}

export const logger = pino({
  level: resolveLogLevel(),
  base: { service: 'reachinbox-scheduler' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.smtpPass',
      '*.smtpPassEncrypted',
      '*.pass',
      '*.clientSecret',
      '*.GOOGLE_CLIENT_SECRET',
      '*.SESSION_SECRET',
      '*.ENCRYPTION_KEY',
      '*.csrfToken',
      '*.code',
      '*.body',
      '*.recipients',
    ],
    censor: '[REDACTED]',
  },
  transport: isDev()
    ? {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      }
    : undefined,
});
