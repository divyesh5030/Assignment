import nodemailer, { type Transporter } from 'nodemailer';
import { getConfig } from './config.js';

let transporter: Transporter | null = null;

export function getMailer(): Transporter {
  if (!transporter) {
    const cfg = getConfig();
    transporter = nodemailer.createTransport({
      host: cfg.SMTP_HOST,
      port: cfg.SMTP_PORT,
      secure: false,
      ignoreTLS: true,
    });
  }
  return transporter;
}

export async function sendMail(params: {
  to: string | string[];
  subject: string;
  text: string;
  html?: string;
}): Promise<void> {
  const cfg = getConfig();
  const recipients = Array.isArray(params.to) ? params.to.join(', ') : params.to;
  if (!recipients) return;
  await getMailer().sendMail({
    from: cfg.SMTP_FROM,
    to: recipients,
    subject: params.subject,
    text: params.text,
    html: params.html,
  });
}
