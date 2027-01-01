import { getEnv, getConfiguredEtherealSenders } from '../config/env';
import { logger } from '../config/logger';
import { getPrisma, disconnectPrisma } from './prisma';

async function main() {
  const env = getEnv();
  const prisma = getPrisma();
  const configured = getConfiguredEtherealSenders(env);

  if (configured.length === 0) {
    logger.warn(
      'No Ethereal senders configured in env. Run `npm run ethereal:setup` first to generate sender credentials.',
    );
    return;
  }

  const users = await prisma.user.findMany({ select: { id: true, email: true } });
  if (users.length === 0) {
    logger.info(
      'No users exist yet. Senders will automatically be linked when a user signs in with Google OAuth.',
    );
    return;
  }

  for (const user of users) {
    for (const sender of configured) {
      await prisma.sender.upsert({
        where: { userId_email: { userId: user.id, email: sender.email.toLowerCase() } },
        update: {
          name: sender.name,
          credentialRef: sender.credentialRef,
          smtpHost: sender.host,
          smtpPort: sender.port,
          smtpSecure: sender.secure,
          isActive: true,
        },
        create: {
          userId: user.id,
          name: sender.name,
          email: sender.email.toLowerCase(),
          credentialRef: sender.credentialRef,
          smtpHost: sender.host,
          smtpPort: sender.port,
          smtpSecure: sender.secure,
          isActive: true,
        },
      });
    }
    logger.info({ userId: user.id, count: configured.length }, 'Synced configured Ethereal senders');
  }
}

main()
  .catch((err) => {
    logger.error({ err }, 'Seed failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
  });
