import crypto from 'node:crypto';
import { getConfig } from '../config.js';

const ALGO = 'aes-256-gcm';
const IV_BYTES = 12;

function getEncryptionKey(): Buffer {
  const cfg = getConfig();
  return Buffer.from(cfg.IBAN_ENCRYPTION_KEY, 'hex');
}

export function normalizeIban(raw: string): string {
  return raw.replace(/\s+/g, '').toUpperCase();
}

export function isValidIbanFormat(iban: string): boolean {
  const clean = normalizeIban(iban);
  return /^[A-Z]{2}[0-9]{2}[A-Z0-9]{10,30}$/.test(clean);
}

export function encryptIban(plainIban: string): string {
  const normalized = normalizeIban(plainIban);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGO, getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(normalized, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

export function decryptIban(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted IBAN payload format');
  }
  const [ivHex, tagHex, dataHex] = parts as [string, string, string];
  const iv = Buffer.from(ivHex, 'hex');
  const authTag = Buffer.from(tagHex, 'hex');
  const encrypted = Buffer.from(dataHex, 'hex');

  const decipher = crypto.createDecipheriv(ALGO, getEncryptionKey(), iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function signWebhookPayload(secret: string, body: string, timestamp: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${body}`, 'utf8')
    .digest('hex');
}
