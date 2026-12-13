import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Activity, CheckCircle2, Copy, Plus, Trash2, Webhook, XCircle } from 'lucide-react';
import { apiFetch, ApiError } from '../api/client';
import type { WebhookDeliveryRow, WebhookRow } from '../api/types';
import { formatDateTime } from '../components/StatusBadge';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';

const ALL_EVENTS = [
  'application.status_changed',
  'application.awarded',
  'application.disbursed',
] as const;

export function WebhooksPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [webhooks, setWebhooks] = useState<WebhookRow[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryRow[]>([]);
  const [selectedWebhookId, setSelectedWebhookId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<string[]>([...ALL_EVENTS]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ webhooks: WebhookRow[] }>('/api/webhooks');
      setWebhooks(res.webhooks);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load webhooks');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreatedSecret(null);
    try {
      const res = await apiFetch<{ webhook: WebhookRow; secret: string }>('/api/webhooks', {
        method: 'POST',
        json: { url, events, enabled: true },
      });
      setCreatedSecret(res.secret);
      setUrl('');
      pushToast('Webhook endpoint registered.', 'success');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to register webhook');
    }
  };

  const handleToggle = async (w: WebhookRow) => {
    try {
      await apiFetch(`/api/webhooks/${w.id}`, {
        method: 'PATCH',
        json: { enabled: !w.enabled },
      });
      pushToast(`Webhook ${w.enabled ? 'disabled' : 'enabled'}.`, 'info');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Toggle failed');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiFetch(`/api/webhooks/${id}`, { method: 'DELETE' });
      if (selectedWebhookId === id) {
        setSelectedWebhookId(null);
        setDeliveries([]);
      }
      pushToast('Webhook deleted.', 'info');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Delete failed');
    }
  };

  const loadDeliveries = async (id: string) => {
    setSelectedWebhookId(id);
    try {
      const res = await apiFetch<{ deliveries: WebhookDeliveryRow[] }>(
        `/api/webhooks/${id}/deliveries`
      );
      setDeliveries(res.deliveries);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load deliveries');
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>Webhooks</h1>
          <p className="page-subtitle">
            Receive HMAC-SHA256 signed event payloads with automatic exponential backoff retries.
          </p>
        </div>
      </div>

      {error && <div className="banner banner-error">{error}</div>}
      {createdSecret && (
        <div className="banner banner-success">
          <div style={{ flex: 1 }}>
            <strong>Webhook signing secret (HMAC-SHA256):</strong>
            <div className="mono" style={{ marginTop: '0.2rem', userSelect: 'all' }}>
              {createdSecret}
            </div>
          </div>
          <button
            type="button"
            className="primary small"
            onClick={() => {
              void navigator.clipboard?.writeText(createdSecret);
              pushToast('Signing secret copied!', 'success');
            }}
          >
            <Copy size={13} /> Copy Secret
          </button>
        </div>
      )}

      <div className="card">
        <h2 className="section-title"><Plus size={16} /> Register Webhook</h2>
        <form onSubmit={(e) => void handleCreate(e)} style={{ display: 'grid', gap: '0.75rem' }}>
          <label className="field">
            Endpoint URL
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.org/heron-webhook"
              required
            />
          </label>
          <div className="row">
            {ALL_EVENTS.map((ev) => (
              <label key={ev} className="row" style={{ gap: '0.35rem' }}>
                <input
                  type="checkbox"
                  checked={events.includes(ev)}
                  onChange={(e) => {
                    setEvents((prev) =>
                      e.target.checked ? [...prev, ev] : prev.filter((x) => x !== ev)
                    );
                  }}
                />
                <span className="mono">{ev}</span>
              </label>
            ))}
          </div>
          <div>
            <button type="submit" className="primary" disabled={events.length === 0}>
              <Webhook size={14} /> Register Webhook
            </button>
          </div>
        </form>
      </div>

      <div className="card">
        {loading ? (
          <div className="empty-state">Loading webhooks...</div>
        ) : webhooks.length === 0 ? (
          <div className="empty-state">No webhooks registered.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>URL</th>
                  <th>Events</th>
                  <th>Secret</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {webhooks.map((w) => (
                  <tr key={w.id}>
                    <td className="mono">{w.url}</td>
                    <td className="mono">{w.events.join(', ')}</td>
                    <td className="mono">{w.secret_preview}</td>
                    <td>
                      <button
                        type="button"
                        className={`small ${w.enabled ? 'primary' : ''}`}
                        onClick={() => void handleToggle(w)}
                      >
                        {w.enabled ? <CheckCircle2 size={12} /> : <XCircle size={12} />}
                        {w.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </td>
                    <td>
                      <div className="row">
                        <button
                          type="button"
                          className="small"
                          onClick={() => void loadDeliveries(w.id)}
                        >
                          <Activity size={12} /> Deliveries
                        </button>
                        <button
                          type="button"
                          className="small danger"
                          onClick={() => void handleDelete(w.id)}
                        >
                          <Trash2 size={12} /> Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedWebhookId && (
        <div className="card">
          <h2>Delivery Log ({selectedWebhookId.slice(0, 8)}...)</h2>
          {deliveries.length === 0 ? (
            <div className="muted">No deliveries recorded yet.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Event</th>
                    <th>Status</th>
                    <th>Attempts</th>
                    <th>HTTP Status</th>
                    <th>Error</th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d) => (
                    <tr key={d.id}>
                      <td className="num">{formatDateTime(d.last_attempt_at ?? d.created_at, user?.timezone)}</td>
                      <td className="mono">{d.event}</td>
                      <td>
                        <span
                          className={`badge ${
                            d.status === 'delivered'
                              ? 'badge-success'
                              : d.status === 'failed'
                              ? 'badge-danger'
                              : 'badge-neutral'
                          }`}
                        >
                          {d.status}
                        </span>
                      </td>
                      <td>{d.attempts}</td>
                      <td>{d.response_status ?? '—'}</td>
                      <td className="mono">{d.error_message ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
