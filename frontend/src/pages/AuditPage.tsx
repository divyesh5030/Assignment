import { useCallback, useEffect, useState } from 'react';
import { Filter, KeyRound, ScrollText, User } from 'lucide-react';
import { apiFetch, getErrorMessage } from '../api/client';
import type { AuditLogRow } from '../api/types';
import { ErrorBanner } from '../components/ui/Banner';
import { PageHeader } from '../components/ui/PageHeader';
import { useAuth } from '../hooks/useAuth';
import { formatDateTime } from '../utils/format';

export function AuditPage() {
  const { user } = useAuth();
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [entityType, setEntityType] = useState('');
  const [action, setAction] = useState('');
  const [apiKeyId, setApiKeyId] = useState('');
  const [cursor, setCursor] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (entityType) params.set('entity_type', entityType);
      if (action.trim()) params.set('action', action.trim());
      if (apiKeyId.trim()) params.set('api_key_id', apiKeyId.trim());
      if (cursor) params.set('cursor', cursor);

      const res = await apiFetch<{
        audit_logs: AuditLogRow[];
        next_cursor: string | null;
        has_more: boolean;
      }>(`/api/audit?${params.toString()}`);

      setLogs(res.audit_logs);
      setNextCursor(res.next_cursor);
      setHasMore(res.has_more);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to load audit log'));
    } finally {
      setLoading(false);
    }
  }, [entityType, action, apiKeyId, cursor]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div>
      <PageHeader title="Audit Log" />

      <div className="card">
        <h2 className="section-title"><Filter size={16} /> Filters</h2>
        <div className="form-grid">
          <label className="field">
            Entity Type
            <select
              value={entityType}
              onChange={(e) => {
                setEntityType(e.target.value);
                setCursor(null);
              }}
            >
              <option value="">All entities</option>
              <option value="application">application</option>
              <option value="applicant">applicant</option>
              <option value="review">review</option>
              <option value="conflict_of_interest">conflict_of_interest</option>
              <option value="review_rule">review_rule</option>
              <option value="api_key">api_key</option>
              <option value="webhook">webhook</option>
              <option value="funding_round">funding_round</option>
              <option value="org_settings">org_settings</option>
            </select>
          </label>
          <label className="field">
            Action
            <input
              placeholder="e.g. applicant.iban_viewed"
              value={action}
              onChange={(e) => {
                setAction(e.target.value);
                setCursor(null);
              }}
            />
          </label>
          <label className="field">
            API Key ID
            <input
              placeholder="Filter by key UUID"
              value={apiKeyId}
              onChange={(e) => {
                setApiKeyId(e.target.value);
                setCursor(null);
              }}
            />
          </label>
        </div>
      </div>

      <ErrorBanner error={error} />

      <div className="card">
        <h2 className="section-title"><ScrollText size={17} /> Events</h2>
        {loading ? (
          <div className="empty-state">Loading audit history...</div>
        ) : logs.length === 0 ? (
          <div className="empty-state">No audit records match your filters.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Actor / API Key</th>
                  <th>Entity</th>
                  <th>Action</th>
                  <th>Before</th>
                  <th>After</th>
                </tr>
              </thead>
              <tbody>
                {logs.map((l) => (
                  <tr key={l.id}>
                    <td>{formatDateTime(l.created_at, user?.timezone)}</td>
                    <td>
                      {l.actor_name ? (
                        <div className="row" style={{ gap: '0.4rem' }}>
                          <User size={14} className="muted" />
                          <div>
                            <strong>{l.actor_name}</strong>
                            <div className="muted" style={{ fontSize: '0.75rem' }}>
                              {l.actor_email}
                            </div>
                          </div>
                        </div>
                      ) : l.api_key_id ? (
                        <span className="badge badge-info">
                          <KeyRound size={11} /> API Key: {l.api_key_name ?? l.api_key_id.slice(0, 8)}
                        </span>
                      ) : (
                        'System'
                      )}
                    </td>
                    <td className="mono">
                      {l.entity_type}
                      <div className="muted">{l.entity_id.slice(0, 12)}...</div>
                    </td>
                    <td className="mono">{l.action}</td>
                    <td className="mono" style={{ maxWidth: 220, wordBreak: 'break-word' }}>
                      {l.before_json
                        ? typeof l.before_json === 'string'
                          ? l.before_json
                          : JSON.stringify(l.before_json)
                        : '—'}
                    </td>
                    <td className="mono" style={{ maxWidth: 220, wordBreak: 'break-word' }}>
                      {l.after_json
                        ? typeof l.after_json === 'string'
                          ? l.after_json
                          : JSON.stringify(l.after_json)
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="row" style={{ justifyContent: 'space-between', marginTop: '1rem' }}>
          <button type="button" disabled={!cursor} onClick={() => setCursor(null)}>
            First Page
          </button>
          <button
            type="button"
            disabled={!hasMore || !nextCursor}
            onClick={() => setCursor(nextCursor)}
          >
            Older Events &rarr;
          </button>
        </div>
      </div>
    </div>
  );
}
