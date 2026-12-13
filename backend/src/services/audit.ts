import type { TenantDb } from '../db.js';
import { newId } from '../utils/id.js';

export interface AuditEntryInput {
  actorUserId?: string | null;
  apiKeyId?: string | null;
  entityType: string;
  entityId: string;
  action: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

const REDACTED_KEYS = new Set(['iban', 'iban_encrypted', 'plainiban', 'password', 'password_hash', 'secret']);

function sanitizeAuditObject(
  obj: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!obj) return null;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (REDACTED_KEYS.has(k.toLowerCase())) {
      clean[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
      clean[k] = sanitizeAuditObject(v as Record<string, unknown>);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export async function recordAudit(
  tenantDb: TenantDb,
  entry: AuditEntryInput
): Promise<string> {
  const id = newId();
  const safeBefore = sanitizeAuditObject(entry.before);
  const safeAfter = sanitizeAuditObject(entry.after);

  await tenantDb.insert('audit_logs', {
    id,
    actor_user_id: entry.actorUserId ?? null,
    api_key_id: entry.apiKeyId ?? null,
    entity_type: entry.entityType,
    entity_id: entry.entityId,
    action: entry.action,
    before_json: safeBefore ? JSON.stringify(safeBefore) : null,
    after_json: safeAfter ? JSON.stringify(safeAfter) : null,
  });

  return id;
}
