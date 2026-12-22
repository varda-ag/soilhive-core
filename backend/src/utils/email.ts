import { createTransport } from 'nodemailer';
import { getAppAddress } from './app-url';
import { log } from './logger';

export interface EmailMessage {
  /** One address, never a list. */
  to: string;
  subject: string;
  html: string;
  attachments: EmailAttachment[];
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
  /** What the HTML shows it by, as `cid:<this>`. */
  cid: string;
}

// Shorter than nodemailer's own 2 minutes: a mail server that can't be reached would hold a worker for that long
const CONNECTION_TIMEOUT_MS = 30_000;
// How long SMTP gives a server to confirm an email it has been sent (RFC 5321, section 4.5.3.2.6). With less, a slow
// server has already taken the email when we give up, and each retry sends the same one again
const SOCKET_TIMEOUT_MS = 10 * 60_000;

/** Whether this deployment can send email. It needs APP_BASE_URL too: every email links to the app. */
export const canSendEmail = (): boolean => Boolean(process.env.SMTP_HOST && getAppAddress());

// Without an address in it, nodemailer sends with an empty sender, which looks like a bounce
const hasFromAddress = (): boolean => Boolean(process.env.SMTP_FROM?.includes('@'));

/** Once, at startup: SMTP_HOST is set, so emails are expected to go out, but another setting stops them or breaks their links. */
export const warnIfEmailSetupIncomplete = (): void => {
  if (!process.env.SMTP_HOST) return;
  if (!canSendEmail()) {
    log.warn('SMTP_HOST is set, but APP_BASE_URL is unset, or it or APP_BASE_PATH is unusable: no Notification Email is sent');
  }
  if (URL.parse(process.env.APP_BASE_URL ?? '')?.pathname.replace('/', '')) {
    log.warn('The path in APP_BASE_URL is ignored: set APP_BASE_PATH for an app served under a path');
  }
  if (!hasFromAddress()) {
    log.warn('SMTP_HOST is set, but SMTP_FROM holds no email address: every Notification Email fails');
  }
};

/**
 * Sends one email over SMTP, and returns once the mail server has taken it. Check canSendEmail first.
 * Port 465 uses TLS from the start, any other port moves to it before the sign-in. A server that can't is refused,
 * unless SMTP_REQUIRE_TLS is `false`: any other value keeps the check, so a typo never sends the password in plain text.
 */
export const sendEmail = async ({ to, ...message }: EmailMessage): Promise<void> => {
  const { SMTP_HOST, SMTP_PORT, SMTP_REQUIRE_TLS, SMTP_USER, SMTP_PASSWORD, SMTP_FROM } = process.env;
  if (!SMTP_HOST) {
    // nodemailer would try localhost
    throw new Error('SMTP_HOST is not set');
  }
  if (!hasFromAddress()) {
    throw new Error('SMTP_FROM holds no email address');
  }
  const transport = createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    requireTLS: SMTP_REQUIRE_TLS !== 'false',
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: CONNECTION_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    ...(SMTP_USER && { auth: { user: SMTP_USER, pass: SMTP_PASSWORD ?? '' } }),
  });
  // An address object, since nodemailer reads a string as a list of addresses
  await transport.sendMail({ ...message, from: SMTP_FROM!, to: { name: '', address: to } });
};

/** Whether the mail server refused for good: any 5xx answer, wrong credentials (535) included. */
export const isPermanentRejection = (error: unknown): boolean => {
  const code = (error as { responseCode?: unknown } | undefined)?.responseCode;
  return typeof code === 'number' && code >= 500 && code < 600;
};
