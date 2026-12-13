import { sendMail } from '../mailer.js';
import type { EmailJobPayload } from '../services/notifications.js';

export async function processSendEmailJob(payload: EmailJobPayload): Promise<void> {
  await sendMail(payload);
}
