import { describe, expect, it } from 'vitest';
import {
  encryptSecret,
  decryptSecret,
  sha256CanonicalJson,
  timingSafeEqualStrings,
} from '../../src/utils/crypto';
import { normalizeAndDeduplicateRecipients, isValidEmail } from '../../src/utils/recipients';
import { classifySmtpError, buildStableMessageId } from '../../src/services/smtpService';
import { formatUtcHourWindow } from '../../src/rateLimiter/hourlyLimiter';
import { sanitizeErrorMessage } from '../../src/utils/errors';
import { getEnv, resetEnvCache, getFrontendBaseUrl, getSessionCookieOptions } from '../../src/config/env';

describe('crypto utilities', () => {
  const key = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

  it('encrypts and decrypts secrets round-trip with AES-256-GCM', () => {
    const original = 'ethereal-secret-password-123';
    const ciphertext = encryptSecret(original, key);
    expect(ciphertext).not.toContain(original);
    expect(decryptSecret(ciphertext, key)).toBe(original);
  });

  it('produces identical hashes regardless of object key order', () => {
    const h1 = sha256CanonicalJson({ b: 2, a: { d: 4, c: 3 } });
    const h2 = sha256CanonicalJson({ a: { c: 3, d: 4 }, b: 2 });
    expect(h1).toBe(h2);
  });

  it('detects payload differences in canonical hash', () => {
    const h1 = sha256CanonicalJson({ subject: 'Hello', count: 1 });
    const h2 = sha256CanonicalJson({ subject: 'Hello', count: 2 });
    expect(h1).not.toBe(h2);
  });

  it('performs timing-safe string equality', () => {
    expect(timingSafeEqualStrings('token-abc', 'token-abc')).toBe(true);
    expect(timingSafeEqualStrings('token-abc', 'token-xyz')).toBe(false);
    expect(timingSafeEqualStrings('short', 'much-longer')).toBe(false);
  });
});

describe('recipient normalization and deduplication', () => {
  it('validates well-formed and malformed email addresses', () => {
    expect(isValidEmail('alice@example.com')).toBe(true);
    expect(isValidEmail('bob+tag@sub.example.org')).toBe(true);
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail('bad@.example.com')).toBe(false);
    expect(isValidEmail('bad@example..com')).toBe(false);
    expect(isValidEmail('')).toBe(false);
  });

  it('normalizes casing, trims quotes, deduplicates, and separates invalid rows', () => {
    const res = normalizeAndDeduplicateRecipients([
      ' Alice@Example.com ',
      '"alice@example.com"',
      'bob@example.org',
      'invalid-row',
      '   ',
      'BOB@example.org',
      'carol@example.net',
    ]);

    expect(res.valid).toEqual(['alice@example.com', 'bob@example.org', 'carol@example.net']);
    expect(res.duplicates).toEqual(['alice@example.com', 'bob@example.org']);
    expect(res.invalid).toEqual(['invalid-row']);
  });
});

describe('SMTP failure classification', () => {
  it('classifies 5xx and auth errors as PERMANENT', () => {
    expect(classifySmtpError({ responseCode: 550, message: 'User unknown' })).toBe('PERMANENT');
    expect(classifySmtpError({ code: 'EAUTH', message: 'Invalid login' })).toBe('PERMANENT');
  });

  it('classifies pre-delivery connection/4xx errors as TRANSIENT_PRE_DELIVERY', () => {
    expect(classifySmtpError({ code: 'ECONNREFUSED', command: 'CONN' })).toBe(
      'TRANSIENT_PRE_DELIVERY',
    );
    expect(classifySmtpError({ responseCode: 451, command: 'RCPT TO' })).toBe(
      'TRANSIENT_PRE_DELIVERY',
    );
    expect(classifySmtpError({ code: 'EAI_AGAIN' })).toBe('TRANSIENT_PRE_DELIVERY');
  });

  it('classifies mid-DATA drops and unknown socket failures as AMBIGUOUS_DELIVERY', () => {
    expect(classifySmtpError({ command: 'DATA', code: 'ECONNRESET' })).toBe('AMBIGUOUS_DELIVERY');
    expect(classifySmtpError({ message: 'socket hang up' })).toBe('AMBIGUOUS_DELIVERY');
    expect(classifySmtpError({ message: 'Unexpected EOF after DATA' })).toBe('AMBIGUOUS_DELIVERY');
  });

  it('builds deterministic stable Message-ID', () => {
    const id = '11111111-2222-3333-4444-555555555555';
    expect(buildStableMessageId(id)).toBe(`<${id}@reachinbox.local>`);
  });
});

describe('rate limiter helpers and error sanitization', () => {
  it('formats UTC hour bucket deterministically', () => {
    const ts = Date.UTC(2027, 0, 15, 9, 42, 10);
    expect(formatUtcHourWindow(ts)).toBe('2027011509');
  });

  it('redacts sensitive connection strings and tokens from error messages', () => {
    const sanitized = sanitizeErrorMessage(
      new Error('Failed connecting postgresql://user:secret@host/db Bearer abc.def.ghi'),
    );
    expect(sanitized).not.toContain('secret');
    expect(sanitized).not.toContain('abc.def.ghi');
    expect(sanitized).toContain('[REDACTED]');
  });
});

describe('production environment validation', () => {
  const baseProdEnv = {
    NODE_ENV: 'production',
    PORT: '10000',
    API_PUBLIC_URL: 'https://reachinbox-api.onrender.com',
    FRONTEND_URL: 'https://reachinbox-frontend.onrender.com/',
    CORS_ORIGIN: 'https://reachinbox-frontend.onrender.com/',
    DATABASE_URL: 'postgresql://user:pass@db.internal:5432/reachinbox',
    REDIS_URL: 'rediss://default:pass@redis.internal:6379',
    SESSION_SECRET: 'a-very-strong-production-secret-at-least-32-chars',
    ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    GOOGLE_CLIENT_ID: 'prod-client-id.apps.googleusercontent.com',
    GOOGLE_CLIENT_SECRET: 'prod-client-secret',
    GOOGLE_CALLBACK_URL: 'https://reachinbox-api.onrender.com/api/auth/google/callback',
    SMTP_TRANSPORT_MODE: 'ethereal',
    SESSION_COOKIE_SAME_SITE: 'none',
    SESSION_COOKIE_SECURE: 'true',
  };

  function withEnv(overrides: Record<string, string | undefined>, fn: () => void) {
    const snapshot = { ...process.env };
    try {
      for (const key of Object.keys(baseProdEnv)) {
        delete process.env[key];
      }
      Object.assign(process.env, baseProdEnv, overrides);
      for (const [k, v] of Object.entries(overrides)) {
        if (v === undefined) delete process.env[k];
      }
      resetEnvCache();
      fn();
    } finally {
      process.env = snapshot;
      resetEnvCache();
    }
  }

  it('accepts valid production configuration and strips trailing slashes', () => {
    withEnv({}, () => {
      const env = getEnv();
      expect(getFrontendBaseUrl(env)).toBe('https://reachinbox-frontend.onrender.com');
      expect(getSessionCookieOptions(env)).toMatchObject({
        httpOnly: true,
        sameSite: 'none',
        secure: true,
        path: '/',
      });
    });
  });

  it('rejects localhost URLs in production', () => {
    withEnv({ FRONTEND_URL: 'http://localhost:5173' }, () => {
      expect(() => getEnv()).toThrow(/FRONTEND_URL/);
    });
    withEnv({ GOOGLE_CALLBACK_URL: 'http://localhost:4000/api/auth/google/callback' }, () => {
      expect(() => getEnv()).toThrow(/GOOGLE_CALLBACK_URL/);
    });
    withEnv({ CORS_ORIGIN: 'http://127.0.0.1:5173' }, () => {
      expect(() => getEnv()).toThrow(/CORS_ORIGIN/);
    });
  });

  it('rejects json-test transport in production', () => {
    withEnv({ SMTP_TRANSPORT_MODE: 'json-test' }, () => {
      expect(() => getEnv()).toThrow(/json-test/);
    });
  });

  it('rejects SameSite=None when Secure=false', () => {
    withEnv({ SESSION_COOKIE_SAME_SITE: 'none', SESSION_COOKIE_SECURE: 'false' }, () => {
      expect(() => getEnv()).toThrow(/SESSION_COOKIE_SAME_SITE/);
    });
  });
});
