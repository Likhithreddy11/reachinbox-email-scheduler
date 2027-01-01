import nodemailer, { Transporter } from 'nodemailer';
import { getEnv, getConfiguredEtherealSenders } from '../config/env';
import { decryptSecret } from '../utils/crypto';
import { sanitizeErrorMessage } from '../utils/errors';

export type SmtpFailureClassification =
  | 'TRANSIENT_PRE_DELIVERY'
  | 'PERMANENT'
  | 'AMBIGUOUS_DELIVERY';

export interface SendMailInput {
  sender: {
    id: string;
    name: string;
    email: string;
    credentialRef: string | null;
    smtpHost: string | null;
    smtpPort: number | null;
    smtpSecure: boolean;
    smtpUser: string | null;
    smtpPassEncrypted: string | null;
  };
  to: string;
  subject: string;
  body: string;
  messageId: string;
}

export interface SendMailResult {
  messageId: string;
  previewUrl: string | null;
  response: string;
}

export interface SmtpTransportAdapter {
  send(input: SendMailInput): Promise<SendMailResult>;
  close?(): Promise<void>;
}

/**
 * Classifies SMTP failures conservatively:
 *  - PERMANENT: explicit 5xx rejection (invalid recipient, auth failure, policy reject).
 *  - TRANSIENT_PRE_DELIVERY: connection/DNS/greeting/RCPT 4xx errors where email payload
 *    was definitely NOT accepted for delivery.
 *  - AMBIGUOUS_DELIVERY: socket drops, timeouts, or EOF during/after DATA command where the
 *    server may already have accepted and queued the email.
 */
export function classifySmtpError(err: unknown): SmtpFailureClassification {
  const e = err as {
    code?: string;
    responseCode?: number;
    command?: string;
    message?: string;
  };

  const code = String(e?.code ?? '').toUpperCase();
  const responseCode = typeof e?.responseCode === 'number' ? e.responseCode : undefined;
  const command = String(e?.command ?? '').toUpperCase();
  const message = String(e?.message ?? '').toLowerCase();

  // Explicit 5xx SMTP rejections are permanent (do not retry)
  if (responseCode !== undefined && responseCode >= 500 && responseCode < 600) {
    return 'PERMANENT';
  }

  // Auth failures are permanent configuration errors
  if (code === 'EAUTH' || message.includes('invalid login') || message.includes('auth')) {
    return 'PERMANENT';
  }

  // Explicit 4xx temporary SMTP errors are safe to retry if before final DATA acceptance
  if (responseCode !== undefined && responseCode >= 400 && responseCode < 500) {
    return 'TRANSIENT_PRE_DELIVERY';
  }

  // Failures that happen during or after DATA submission are ambiguous!
  if (
    command === 'DATA' ||
    command === 'DATA_END' ||
    message.includes('after data') ||
    message.includes('while sending data') ||
    message.includes('delivery uncertain') ||
    (message.includes('timeout') && (command === 'DATA' || message.includes('waiting for response')))
  ) {
    return 'AMBIGUOUS_DELIVERY';
  }

  // Connection establishment failures happen strictly before any message payload is sent
  const preDeliveryCodes = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH']);
  if (preDeliveryCodes.has(code)) {
    return 'TRANSIENT_PRE_DELIVERY';
  }

  // Socket drops/resets/timeouts with an unknown command stage could occur post-DATA
  if (
    code === 'ECONNECTION' ||
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'ESOCKET' ||
    message.includes('connection closed') ||
    message.includes('socket hang up') ||
    message.includes('unexpected close')
  ) {
    if (command === 'CONN' || command === 'EHLO' || command === 'HELO' || command === 'STARTTLS' || command === 'MAIL FROM' || command === 'RCPT TO') {
      return 'TRANSIENT_PRE_DELIVERY';
    }
    return 'AMBIGUOUS_DELIVERY';
  }

  // Default to ambiguous when uncertain to protect against duplicate sends
  return 'AMBIGUOUS_DELIVERY';
}

export class NodemailerSmtpAdapter implements SmtpTransportAdapter {
  private readonly transporters = new Map<string, Transporter>();

  private resolveCredentials(sender: SendMailInput['sender']) {
    const env = getEnv();

    if (env.SMTP_TRANSPORT_MODE === 'json-test') {
      return { isJsonTest: true as const };
    }

    if (sender.credentialRef) {
      const configured = getConfiguredEtherealSenders(env).find(
        (c) => c.credentialRef === sender.credentialRef,
      );
      if (configured) {
        return {
          isJsonTest: false as const,
          host: configured.host,
          port: configured.port,
          secure: configured.secure,
          user: configured.user,
          pass: configured.pass,
        };
      }
    }

    if (sender.smtpHost && sender.smtpPort && sender.smtpUser && sender.smtpPassEncrypted) {
      return {
        isJsonTest: false as const,
        host: sender.smtpHost,
        port: sender.smtpPort,
        secure: sender.smtpSecure,
        user: sender.smtpUser,
        pass: decryptSecret(sender.smtpPassEncrypted, env.ENCRYPTION_KEY),
      };
    }

    throw Object.assign(
      new Error(`SMTP credentials are not configured for sender ${sender.email}`),
      { code: 'EAUTH', responseCode: 535 },
    );
  }

  private getTransporter(sender: SendMailInput['sender']): Transporter {
    const cached = this.transporters.get(sender.id);
    if (cached) return cached;

    const env = getEnv();
    const creds = this.resolveCredentials(sender);

    let transporter: Transporter;
    if (creds.isJsonTest) {
      transporter = nodemailer.createTransport({ jsonTransport: true });
    } else {
      transporter = nodemailer.createTransport({
        host: creds.host,
        port: creds.port,
        secure: creds.secure,
        pool: true,
        maxConnections: 5,
        maxMessages: 100,
        connectionTimeout: env.SMTP_SEND_TIMEOUT_MS,
        greetingTimeout: env.SMTP_SEND_TIMEOUT_MS,
        socketTimeout: env.SMTP_SEND_TIMEOUT_MS,
        auth: {
          user: creds.user,
          pass: creds.pass,
        },
      });
    }

    this.transporters.set(sender.id, transporter);
    return transporter;
  }

  public async send(input: SendMailInput): Promise<SendMailResult> {
    const transporter = this.getTransporter(input.sender);
    const info = await transporter.sendMail({
      from: `"${input.sender.name.replace(/"/g, '')}" <${input.sender.email}>`,
      to: input.to,
      subject: input.subject,
      text: input.body,
      messageId: input.messageId,
      headers: {
        'X-ReachInbox-Message-Id': input.messageId,
      },
    });

    const preview = nodemailer.getTestMessageUrl(info);
    return {
      messageId: info.messageId || input.messageId,
      previewUrl: typeof preview === 'string' ? preview : null,
      response: sanitizeErrorMessage(typeof info.response === 'string' ? info.response : 'OK'),
    };
  }

  public async close(): Promise<void> {
    for (const transporter of this.transporters.values()) {
      transporter.close();
    }
    this.transporters.clear();
  }
}

export function buildStableMessageId(emailId: string): string {
  return `<${emailId}@reachinbox.local>`;
}
