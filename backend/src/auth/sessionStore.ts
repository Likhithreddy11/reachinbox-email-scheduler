import session, { SessionData } from 'express-session';
import { Prisma, PrismaClient } from '@prisma/client';
import { logger } from '../config/logger';

/**
 * PostgreSQL-backed Express session store.
 * Persists sessions across API restarts, tracks userId for revocation/audit,
 * and stores session-scoped CSRF tokens.
 */
export class PostgresSessionStore extends session.Store {
  private readonly prisma: PrismaClient;
  private readonly defaultTtlMs: number;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(prisma: PrismaClient, defaultTtlMs = 7 * 24 * 60 * 60 * 1000) {
    super();
    this.prisma = prisma;
    this.defaultTtlMs = defaultTtlMs;
  }

  public startCleanup(intervalMs = 60 * 60 * 1000): void {
    if (this.cleanupTimer) return;
    this.cleanupTimer = setInterval(() => {
      void this.pruneExpired();
    }, intervalMs);
    this.cleanupTimer.unref?.();
  }

  public stopCleanup(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  public async pruneExpired(): Promise<void> {
    try {
      await this.prisma.session.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });
    } catch (err) {
      logger.warn({ err }, 'Failed to prune expired sessions');
    }
  }

  private resolveExpiry(sess: SessionData): Date {
    const cookieExpires = sess.cookie?.expires;
    if (cookieExpires) {
      return new Date(cookieExpires);
    }
    const maxAge = sess.cookie?.maxAge ?? this.defaultTtlMs;
    return new Date(Date.now() + maxAge);
  }

  public override get(
    sid: string,
    callback: (err?: unknown, session?: SessionData | null) => void,
  ): void {
    this.prisma.session
      .findUnique({ where: { sid } })
      .then((row) => {
        if (!row) return callback(null, null);
        if (row.expiresAt.getTime() <= Date.now()) {
          void this.prisma.session.delete({ where: { sid } }).catch(() => {});
          return callback(null, null);
        }
        return callback(null, row.data as unknown as SessionData);
      })
      .catch((err) => callback(err));
  }

  public override set(
    sid: string,
    sess: SessionData,
    callback?: (err?: unknown) => void,
  ): void {
    const expiresAt = this.resolveExpiry(sess);
    const jsonData = sess as unknown as Prisma.InputJsonValue;
    const userId = sess.userId ?? null;
    const csrfToken = sess.csrfToken ?? null;

    this.prisma.session
      .upsert({
        where: { sid },
        update: {
          userId,
          csrfToken,
          data: jsonData,
          expiresAt,
        },
        create: {
          sid,
          userId,
          csrfToken,
          data: jsonData,
          expiresAt,
        },
      })
      .then(() => callback?.())
      .catch((err) => callback?.(err));
  }

  public override destroy(sid: string, callback?: (err?: unknown) => void): void {
    this.prisma.session
      .deleteMany({ where: { sid } })
      .then(() => callback?.())
      .catch((err) => callback?.(err));
  }

  public override touch(
    sid: string,
    sess: SessionData,
    callback?: (err?: unknown) => void,
  ): void {
    const expiresAt = this.resolveExpiry(sess);
    this.prisma.session
      .updateMany({
        where: { sid },
        data: { expiresAt },
      })
      .then(() => callback?.())
      .catch((err) => callback?.(err));
  }
}
