// Outgoing mail. The mail server comes from the settings alone, so nothing an
// account enters can point the server at a mail host.

import { createTransport } from 'nodemailer';
import type { MailSettings } from './env';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

/** Sends one message. Rejects when the mail server does not take it. */
export type SendMail = (message: MailMessage) => Promise<void>;

/** The part of a nodemailer transport the mailer uses. A test passes its own. */
export interface MailTransport {
  sendMail(message: MailMessage & { from: string }): Promise<unknown>;
}

function smtpTransport(settings: MailSettings): MailTransport {
  return createTransport({
    host: settings.SMTP_HOST,
    port: settings.SMTP_PORT,
    // Port 465 speaks TLS from the first byte. Every other port starts in
    // plain text and upgrades when the server offers STARTTLS.
    secure: settings.SMTP_PORT === 465,
    auth: { user: settings.SMTP_USER, pass: settings.SMTP_PASSWORD },
  });
}

/**
 * Returns the function that sends mail through the SMTP server in the
 * settings, from the MAIL_FROM address. Nothing connects until the first send.
 */
export function createMailer(settings: MailSettings, transport: MailTransport = smtpTransport(settings)): SendMail {
  return async ({ to, subject, text }) => {
    await transport.sendMail({ from: settings.MAIL_FROM, to, subject, text });
  };
}
