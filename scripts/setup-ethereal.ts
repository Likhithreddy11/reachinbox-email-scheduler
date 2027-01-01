import nodemailer from 'nodemailer';

/**
 * Generates two persistent Ethereal Email test accounts once.
 * Copy the printed ETHEREAL_SENDER_1_* and ETHEREAL_SENDER_2_* values into backend/.env.
 * Do NOT run this automatically on every server restart.
 */
async function main() {
  console.log('Creating two Ethereal Email SMTP accounts...');

  const [account1, account2] = await Promise.all([
    nodemailer.createTestAccount(),
    nodemailer.createTestAccount(),
  ]);

  console.log('\nAdd these lines to backend/.env (keep them persistent across restarts):\n');
  console.log(`ETHEREAL_SENDER_1_NAME="ReachInbox Sender 1"`);
  console.log(`ETHEREAL_SENDER_1_EMAIL="${account1.user}"`);
  console.log(`ETHEREAL_SENDER_1_HOST="${account1.smtp.host}"`);
  console.log(`ETHEREAL_SENDER_1_PORT=${account1.smtp.port}`);
  console.log(`ETHEREAL_SENDER_1_SECURE=${account1.smtp.secure}`);
  console.log(`ETHEREAL_SENDER_1_USER="${account1.user}"`);
  console.log(`ETHEREAL_SENDER_1_PASS="${account1.pass}"`);
  console.log('');
  console.log(`ETHEREAL_SENDER_2_NAME="ReachInbox Sender 2"`);
  console.log(`ETHEREAL_SENDER_2_EMAIL="${account2.user}"`);
  console.log(`ETHEREAL_SENDER_2_HOST="${account2.smtp.host}"`);
  console.log(`ETHEREAL_SENDER_2_PORT=${account2.smtp.port}`);
  console.log(`ETHEREAL_SENDER_2_SECURE=${account2.smtp.secure}`);
  console.log(`ETHEREAL_SENDER_2_USER="${account2.user}"`);
  console.log(`ETHEREAL_SENDER_2_PASS="${account2.pass}"`);
  console.log('\nWebmail previews: https://ethereal.email/login');
}

main().catch((err) => {
  console.error('Failed to create Ethereal accounts:', err);
  process.exit(1);
});
