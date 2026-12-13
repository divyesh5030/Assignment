import crypto from 'node:crypto';

/**
 * Generates a time-ordered UUIDv7 string so InnoDB clustered CHAR(36) primary
 * keys append sequentially even during 200k-row bulk inserts.
 */
export function newId(timestampMs: number = Date.now()): string {
  const bytes = crypto.randomBytes(16);
  const ts = BigInt(Math.max(0, Math.floor(timestampMs)));

  bytes[0] = Number((ts >> 40n) & 0xffn);
  bytes[1] = Number((ts >> 32n) & 0xffn);
  bytes[2] = Number((ts >> 24n) & 0xffn);
  bytes[3] = Number((ts >> 16n) & 0xffn);
  bytes[4] = Number((ts >> 8n) & 0xffn);
  bytes[5] = Number(ts & 0xffn);

  // Version 7 (0111)
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  // Variant 10xx
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
