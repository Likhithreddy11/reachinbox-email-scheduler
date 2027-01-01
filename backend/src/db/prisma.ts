import { PrismaClient } from '@prisma/client';
import { logger } from '../config/logger';

let prismaInstance: PrismaClient | null = null;

export function getPrisma(): PrismaClient {
  if (!prismaInstance) {
    prismaInstance = new PrismaClient({
      log: [
        { level: 'warn', emit: 'event' },
        { level: 'error', emit: 'event' },
      ],
    });

    prismaInstance.$on('warn' as never, (e: { message?: string }) => {
      logger.warn({ prisma: true }, e.message ?? 'Prisma warning');
    });

    prismaInstance.$on('error' as never, (e: { message?: string }) => {
      logger.error({ prisma: true }, e.message ?? 'Prisma error');
    });
  }

  return prismaInstance;
}

export async function disconnectPrisma(): Promise<void> {
  if (prismaInstance) {
    await prismaInstance.$disconnect();
    prismaInstance = null;
  }
}

export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    const prisma = getPrisma();
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (err) {
    logger.error({ err }, 'Database health check failed');
    return false;
  }
}
