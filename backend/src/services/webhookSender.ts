import type { RowDataPacket } from 'mysql2/promise';
import { type DbExecutor, TenantDb } from '../db.js';
import { newId } from '../utils/id.js';
import { signWebhookPayload } from './crypto.js';

export type WebhookSenderFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string }
) => Promise<{ ok: boolean; status: number; text: () => Promise<string> }>;

export async function deliverWebhookEvent(params: {
  db: DbExecutor;
  orgId: string;
  event: string;
  data: Record<string, unknown>;
  deliveryIdsByWebhook?: Record<string, string>;
  fetchFn?: WebhookSenderFetch;
}): Promise<void> {
  const tenantDb = new TenantDb(params.db, params.orgId);
  const webhooks = await tenantDb.findMany<RowDataPacket>('webhooks', { enabled: 1 });
  const fetchFn: WebhookSenderFetch =
    params.fetchFn ??
    ((url, init) =>
      fetch(url, {
        ...init,
        signal: AbortSignal.timeout(10_000),
      }));

  const failures: string[] = [];

  for (const wh of webhooks) {
    const events: string[] =
      typeof wh.events_json === 'string'
        ? JSON.parse(wh.events_json)
        : Array.isArray(wh.events_json)
        ? wh.events_json
        : [];
    if (!events.includes(params.event)) continue;

    const webhookId = String(wh.id);
    let deliveryId = params.deliveryIdsByWebhook?.[webhookId];
    let existingDelivery: RowDataPacket | null = null;

    if (deliveryId) {
      existingDelivery = await tenantDb.findOne<RowDataPacket>('webhook_deliveries', {
        id: deliveryId,
      });
      if (existingDelivery?.status === 'delivered') {
        continue;
      }
    } else {
      deliveryId = newId();
      if (params.deliveryIdsByWebhook) {
        params.deliveryIdsByWebhook[webhookId] = deliveryId;
      }
      await tenantDb.insert('webhook_deliveries', {
        id: deliveryId,
        webhook_id: webhookId,
        event: params.event,
        payload_json: JSON.stringify(params.data),
        status: 'pending',
        attempts: 0,
        response_status: null,
        response_body: null,
        error_message: null,
        last_attempt_at: null,
      });
    }

    const body = JSON.stringify({
      id: deliveryId,
      event: params.event,
      org_id: params.orgId,
      created_at: new Date().toISOString(),
      data: params.data,
    });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = signWebhookPayload(String(wh.secret), body, timestamp);
    const prevAttempts = Number(existingDelivery?.attempts ?? 0);

    try {
      const resp = await fetchFn(String(wh.url), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Heron-Event': params.event,
          'X-Heron-Delivery': deliveryId,
          'X-Heron-Signature': `t=${timestamp},v1=${signature}`,
        },
        body,
      });
      const respText = (await resp.text().catch(() => '')).slice(0, 1000);

      await tenantDb.updateById('webhook_deliveries', deliveryId, {
        status: resp.ok ? 'delivered' : 'failed',
        attempts: prevAttempts + 1,
        response_status: resp.status,
        response_body: respText,
        error_message: resp.ok ? null : `HTTP ${resp.status}`,
        last_attempt_at: new Date(),
      });

      if (!resp.ok) {
        failures.push(`Webhook ${webhookId} returned HTTP ${resp.status}`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      await tenantDb.updateById('webhook_deliveries', deliveryId, {
        status: 'failed',
        attempts: prevAttempts + 1,
        error_message: msg.slice(0, 1000),
        last_attempt_at: new Date(),
      });
      failures.push(`Webhook ${webhookId} failed: ${msg}`);
    }
  }

  if (failures.length > 0) {
    throw new Error(failures.join('; '));
  }
}
