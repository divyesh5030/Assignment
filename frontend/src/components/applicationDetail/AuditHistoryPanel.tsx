import { History } from 'lucide-react';
import type { AuditLogRow } from '../../api/types';
import { formatDateTime } from '../../utils/format';

/**
 * Renders chronological application audit log events.
 */
export function AuditHistoryPanel({
  history,
  timezone,
}: {
  history: AuditLogRow[];
  timezone?: string;
}) {
  return (
    <div className="card">
      <h2 className="section-title">
        <History size={17} /> Audit History
      </h2>
      {history.length === 0 ? (
        <div className="muted">No audit history yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Action</th>
                <th>Actor</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td className="num">{formatDateTime(h.created_at, timezone)}</td>
                  <td className="mono">{h.action}</td>
                  <td>
                    {h.actor_name ?? (h.api_key_id ? `API Key ${h.api_key_id.slice(0, 8)}` : 'System')}
                  </td>
                  <td className="mono" style={{ maxWidth: 260, wordBreak: 'break-word' }}>
                    {h.after_json
                      ? typeof h.after_json === 'string'
                        ? h.after_json
                        : JSON.stringify(h.after_json)
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
