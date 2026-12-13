import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Ban, ExternalLink, KeyRound, Plus } from 'lucide-react';
import { apiFetch, getErrorMessage } from '../api/client';
import type { ApiKeyRow } from '../api/types';
import { useToast } from '../components/Toast';
import { DataState, ErrorBanner, SecretAlertBanner } from '../components/ui/Banner';
import { PageHeader } from '../components/ui/PageHeader';
import { useAuth } from '../hooks/useAuth';
import { formatDateTime } from '../utils/format';

export function ApiKeysPage() {
  const { user } = useAuth();
  const { pushToast } = useToast();
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [scope, setScope] = useState<'read' | 'write'>('read');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ api_keys: ApiKeyRow[] }>('/api/api-keys');
      setKeys(res.api_keys);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load API keys'));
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
      const res = await apiFetch<{ api_key: ApiKeyRow; secret_key: string }>('/api/api-keys', {
        method: 'POST',
        json: { name, scope },
      });
      setCreatedSecret(res.secret_key);
      setName('');
      pushToast('API key generated.', 'success');
      await load();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to create API key'));
    }
  };

  const handleRevoke = async (id: string) => {
    setError(null);
    try {
      await apiFetch(`/api/api-keys/${id}/revoke`, { method: 'POST' });
      pushToast('API key revoked.', 'info');
      await load();
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to revoke key'));
    }
  };

  return (
    <div>
      <PageHeader
        title="Public API Keys"
        subtitle="Manage scoped API keys for `/api/v1/*` (60 requests/min per key)."
        actions={
          <a href="/api/docs" target="_blank" rel="noreferrer" className="btn">
            <ExternalLink size={15} /> OpenAPI / Swagger Docs
          </a>
        }
      />

      <ErrorBanner error={error} />
      <SecretAlertBanner
        heading="Copy your new API key now (shown once only):"
        secret={createdSecret}
        copyLabel="Copy Key"
        copyToast="API key copied!"
      />

      <div className="card">
        <h2 className="section-title">
          <Plus size={16} /> Create API Key
        </h2>
        <form onSubmit={(e) => void handleCreate(e)} className="form-grid">
          <label className="field">
            Key Name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Finance ERP Sync"
              required
            />
          </label>
          <label className="field">
            Scope
            <select value={scope} onChange={(e) => setScope(e.target.value as 'read' | 'write')}>
              <option value="read">read (GET only)</option>
              <option value="write">write (read + submit PDF &amp; payment)</option>
            </select>
          </label>
          <button type="submit" className="primary">
            <KeyRound size={14} /> Generate Key
          </button>
        </form>
      </div>

      <div className="card">
        <DataState
          loading={loading}
          empty={!loading && keys.length === 0}
          loadingText="Loading API keys..."
          emptyText="No API keys created yet."
        />
        {!loading && keys.length > 0 && (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Scope</th>
                  <th>Last Used</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td style={{ fontWeight: 600 }}>{k.name}</td>
                    <td className="mono">{k.key_prefix}...</td>
                    <td>
                      <span className={`badge ${k.scope === 'write' ? 'badge-warning' : 'badge-info'}`}>
                        {k.scope}
                      </span>
                    </td>
                    <td className="num">{formatDateTime(k.last_used_at, user?.timezone)}</td>
                    <td>
                      <span className={`badge ${k.revoked_at ? 'badge-danger' : 'badge-success'}`}>
                        {k.revoked_at ? 'Revoked' : 'Active'}
                      </span>
                    </td>
                    <td>
                      {!k.revoked_at && (
                        <button
                          type="button"
                          className="small danger"
                          onClick={() => void handleRevoke(k.id)}
                        >
                          <Ban size={12} /> Revoke
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
